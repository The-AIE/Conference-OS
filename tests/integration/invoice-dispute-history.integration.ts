/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ZodError } from "zod";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/webhooks/stripe/route";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type * as Logger from "@/lib/logger";
import type * as TicketCache from "@/lib/public-ticket-remaining-cache";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, withPostgresClient, waitForPostgresCondition } from "../helpers/postgres-harness";
const seam = vi.hoisted(() => ({ db: null as unknown, provider: null as unknown, log: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return seam.db; } }));
vi.mock("@/lib/stripe", () => ({ get stripe() { if (!seam.provider) throw new Error("Provider forbidden"); return seam.provider; } }));
vi.mock("@/lib/public-ticket-remaining-cache", async original => ({ ...await original<typeof TicketCache>(),
  invalidatePublicTicketRemainingCounts: () => { seam.invalidate(); } }));
vi.mock("@/lib/logger", async original => ({ ...await original<typeof Logger>(),
  createLogger: () => ({ info: seam.log, warn: seam.log, error: seam.log }) }));
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";
import { handleInvoiceCaptureSettlement } from "@/lib/payments/invoice-capture-settlement";
import { createInvoiceDisputeStore } from "@/lib/payments/dispute-state";
import { createInvoiceRefundStore } from "@/lib/payments/invoice-refund-store";
import { recordCapture, type InvoiceCapture } from "@/lib/payments/invoice-capture-evidence";
import { createMemoryIdempotencyStore } from "@/lib/idempotency";
import { transferUnavailableReason } from "@/lib/ticket-transfer";
import { registrationGrantsWorkshopAccess } from "@/lib/workshop-access";
import { reconcileCheckInScan } from "@/lib/checkin-reconciliation";

const inside = new AsyncLocalStorage<boolean>();
describeWithPostgres("durable invoice disputes (#665 recut 2)", getDb => {
  beforeEach(() => { vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); seam.log.mockClear(); });
  afterEach(() => { vi.unstubAllEnvs(); seam.provider = null; });
  async function fixture(status: "CONFIRMED" | "CANCELLED" | "CHECKED_IN" | "GROUP_RESERVED" = "CONFIRMED", quantity = 2) {
    const db = getDb().client;
    const event = await db.event.create({ data: { slug: randomUUID(), name: "Dispute proof", startDate: new Date(), endDate: new Date(),
      ticketTypes: { create: { name: "General", price: 1000, quantity } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: { eventId: event.id, requestKey: randomUUID(), amountCents: quantity * 1000,
      paymentStatus: "PAID", dueAt: new Date(), purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "test@example.com",
      billingCompany: "Test", billingContactName: "Test", billingEmail: "test@example.com", billingAddress: "Test",
      invoice: { create: { number: randomUUID(), amountCents: quantity * 1000, dueAt: new Date(), status: "PAID" } },
      registrations: { create: Array.from({ length: quantity }, () => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: "Test", lastName: "Buyer", email: "test@example.com", status, paidAmountCents: 1000 })) },
    }, include: { invoice: true, registrations: true } });
    const capture: InvoiceCapture = { invoiceId: `in_${order.id}`, paymentId: `pi_${order.id}`, chargeId: `ch_${order.id}`,
      ticketInvoiceId: order.invoice!.id, orderId: order.id, eventId: event.id, amountCents: quantity * 1000, currency: "usd", capturedAt: 1700000000 };
    await db.ticketOrder.update({ where: { id: order.id }, data: { stripeInvoiceId: capture.invoiceId } });
    await db.registration.updateMany({ where: { ticketOrderId: order.id }, data: { stripePaymentId: capture.paymentId } });
    await db.$transaction(tx => recordCapture(tx, capture));
    const group = await db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
      ticketOrderId: order.id, purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "test@example.com",
      quantity, unitPriceCents: 1000, amountCents: capture.amountCents, paymentMethod: "STRIPE", paymentStatus: "PAID", status: "ACTIVE",
      stripePaymentId: capture.paymentId, claimExpiresAt: new Date("2099-01-01"),
      seats: { create: order.registrations.map(row => ({ registrationId: row.id })) } } });
    const a = { id: `dp_A${order.id}`, amount: capture.amountCents, currency: "usd", status: "needs_response", charge: capture.chargeId, payment_intent: capture.paymentId };
    const b = { ...a, id: `dp_B${order.id}` };
    const charge = { id: capture.chargeId, payment_intent: capture.paymentId, invoice: capture.invoiceId, amount: capture.amountCents,
      amount_captured: capture.amountCents, currency: "usd", paid: true, captured: true, amount_refunded: 0, refunded: false, disputed: true };
    const invoicePayments = { data: [{ id: `inpay_${order.id}`, object: "invoice_payment", invoice: capture.invoiceId,
      payment: { type: "payment_intent", payment_intent: capture.paymentId }, status: "paid", amount_paid: capture.amountCents, currency: "usd" }], has_more: false };
    const reader = { listInvoicePayments: vi.fn(async (paymentId: string) => {
      expect(inside.getStore()).not.toBe(true);
      return { ...structuredClone(invoicePayments), data: invoicePayments.data.map(row => ({ ...row,
        amount_paid: charge.amount_captured, payment: { ...row.payment, payment_intent: paymentId } })) };
    }), retrieveDispute: vi.fn(async (id: string) => {
      expect(inside.getStore()).not.toBe(true); return structuredClone(id === a.id ? a : b);
    }), retrieveCharge: vi.fn(async () => { expect(inside.getStore()).not.toBe(true); return structuredClone(charge); }), retrieveRefund: vi.fn() };
    let fault = false, conflicts = 0;
    const calls: string[] = [], rootCalls: string[] = [];
    const ownershipQueries: { model: string; args: unknown[] }[] = [];
    const client = new Proxy(db, { get(target, key, receiver) {
      if (key !== "$transaction") {
        if (inside.getStore()) throw new Error("Root read in transaction");
        const delegate = Reflect.get(target, key, receiver);
        if (!["auditLog", "registration", "ticketOrder", "groupOrder"].includes(String(key))) return delegate;
        return new Proxy(delegate, { get(inner, method, context) {
          const fn = Reflect.get(inner, method, context);
          if (typeof fn !== "function") return fn;
          return (...args: unknown[]) => { rootCalls.push(`${String(key)}.${String(method)}`);
            if (method === "findFirst") ownershipQueries.push({ model: String(key), args });
            return fn.apply(inner, args); };
        } });
      }
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        expect(options).toMatchObject({ isolationLevel: "Serializable", timeout: 10000 });
        return target.$transaction(tx => inside.run(true, async () => {
          const result = await work(new Proxy(tx, { get(inner, model, context) {
            const delegate = Reflect.get(inner, model, context);
            if (["$queryRaw", "$executeRaw"].includes(String(model))) return (...args: unknown[]) => {
              calls.push(String(model));
              if (model === "$executeRaw") expect(args).toEqual([expect.arrayContaining([expect.stringContaining("pg_advisory_xact_lock")]), capture.invoiceId]);
              return delegate.apply(inner, args);
            };
            if (!["auditLog", "registration", "ticketInvoice", "ticketOrder", "groupSeat", "groupOrder"].includes(String(model))) return delegate;
            return new Proxy(delegate, { get(d, method, r) {
              const fn = Reflect.get(d, method, r);
              if (typeof fn !== "function") return fn;
              return (...args: unknown[]) => { calls.push(`${String(model)}.${String(method)}`);
                if (method === "findFirst") ownershipQueries.push({ model: String(model), args });
                if (fault && model === "auditLog" && ["create", "upsert", "createMany"].includes(String(method))) throw new Error("Private provider detail");
                return fn.apply(d, args); };
            } });
          } }));
          if (conflicts-- > 0) throw Object.assign(new Error("serialization"), { code: "P2034" });
          return result;
        }), options);
      };
    } }) as PrismaClient;
    seam.db = client;
    const idempotencyStore = createMemoryIdempotencyStore();
    const deliver = (dispute = a, suffix = dispute.status) => handlePaymentLifecycleEvent({
      event: { id: `evt_${dispute.id}${suffix}`, type: dispute.status === "needs_response" ? "charge.dispute.created" : "charge.dispute.closed",
        data: { object: { id: dispute.id } } }, stripe: reader, idempotencyStore,
    });
    const seats = () => db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: "asc" } });
    const history = () => db.auditLog.findMany({ where: { entityId: capture.ticketInvoiceId, action: { in: ["invoice.dispute_opened", "invoice.dispute_closed"] } }, orderBy: { id: "asc" } });
    const groups = () => db.groupOrder.findUniqueOrThrow({ where: { id: group.id }, include: { seats: true } });
    return { db, client, order, event, capture, a, b, charge, invoicePayments, reader, deliver, seats, history, groups, calls, rootCalls, ownershipQueries,
      fault: (v: boolean) => { fault = v; }, conflicts: (n: number) => { conflicts = n; } };
  }
  async function businessSnapshot(f: Awaited<ReturnType<typeof fixture>>) {
    return { seats: await f.seats(), groups: await f.groups(), allSeats: await f.db.registration.findMany({ orderBy: { id: "asc" } }), allGroups: await f.db.groupOrder.findMany({ orderBy: { id: "asc" }, include: { seats: true } }), audits: await f.db.auditLog.findMany({ orderBy: { id: "asc" } }),
      orders: await f.db.ticketOrder.findMany(), invoices: await f.db.ticketInvoice.findMany(), tickets: await f.db.ticketType.findMany() };
  }
  async function serviceAndWebhook(f: Awaited<ReturnType<typeof fixture>>, event: { id: string; type: string; data: { object: { id: string } } }, valid: boolean) {
    const before = await businessSnapshot(f), publish = vi.fn(); seam.log.mockClear();
    const pending = handlePaymentLifecycleEvent({ event, stripe: f.reader, onTransitionsCommitted: publish });
    if (valid) expect(await pending).toMatchObject({ handled: true, replayed: true, audits: 0 });
    else await expect(pending).rejects.toMatchObject({ category: "ownership_evidence" });
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
    seam.provider = { webhooks: { constructEvent: () => event }, disputes: { retrieve: f.reader.retrieveDispute }, charges: { retrieve: f.reader.retrieveCharge }, invoicePayments: { list: () => f.reader.listInvoicePayments(f.capture.paymentId) } };
    seam.invalidate.mockClear();
    const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
    expect(response.status).toBe(valid ? 200 : 500);
    // Replay commits no transition, so the route must not expire public ticket counts.
    expect(seam.invalidate).not.toHaveBeenCalled();
    if (!valid) expect(seam.log).toHaveBeenCalledWith("Failed to apply Stripe payment lifecycle event", undefined,
      { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence", eventType: event.type });
    expect(JSON.stringify([seam.log.mock.calls, await response.json()])).not.toMatch(/private-canary|pi_|dp_|ch_|evt_|in_/);
    expect(await businessSnapshot(f)).toEqual(before); expect(publish).not.toHaveBeenCalled();
  }
  it.each(["needs_response", "lost", "won"])("preserves Charge-only PaymentIntent for legacy %s", async status => {
    const f = await fixture("GROUP_RESERVED");
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    if (status === "won") await f.deliver();
    Reflect.deleteProperty(f.a, "payment_intent"); f.a.status = status;
    const publish = vi.fn();
    const result = await handlePaymentLifecycleEvent({ event: { id: `evt_chargeonly${f.order.id}`, type: status === "needs_response" ? "charge.dispute.created" : "charge.dispute.closed",
      data: { object: { id: f.a.id } } }, stripe: f.reader, onTransitionsCommitted: publish });
    const target = status === "won" ? "GROUP_RESERVED" : status === "lost" ? "CANCELLED" : "DISPUTED";
    expect(result.transitions).toHaveLength(2); expect((await f.seats()).every(row => row.status === target)).toBe(true);
    expect((await f.groups()).seats.every(row => (row.revokedAt === null) === (status === "won"))).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1); expect(await f.history()).toEqual([]);
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
  });
  it.each(["mismatch", "malformed charge", "malformed dispute"])("rejects legacy PaymentIntent %s without effects", async mode => {
    const f = await fixture(); await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver(); f.a.status = "won";
    if (mode === "mismatch") f.a.payment_intent = "pi_foreign";
    if (mode === "malformed charge") { Reflect.deleteProperty(f.a, "payment_intent"); f.charge.payment_intent = "private-canary"; }
    if (mode === "malformed dispute") f.a.payment_intent = "private-canary";
    await serviceAndWebhook(f, { id: `evt_pinegative${f.order.id}`, type: "charge.dispute.closed", data: { object: { id: f.a.id } } }, false);
  });
  it.each(["legacy", "unknown"])("validates every supplied invoice before %s effects or acknowledgement", async route => {
    const f = await fixture("GROUP_RESERVED"); await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver(); f.a.status = "won";
    if (route === "unknown") await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: null } });
    const other = await fixture();
    for (const invoice of ["private-canary", { id: "private-canary" }, "in_foreign", other.capture.invoiceId]) {
      Reflect.set(f.charge, "invoice", invoice);
      await serviceAndWebhook(f, { id: `evt_invoicenegative${f.order.id}`, type: "charge.dispute.closed", data: { object: { id: f.a.id } } }, false);
      expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
    }
  });
  // An over-bound receipt-less sample whose invoice agrees is not a disagreement: it records an
  // unknown-ownership review instead of failing (see the dedicated over-bound review test).
  it.each(["legacy", "capture", "replay", "unknown", "lost", "group-only", "over-bound", "null linked invoice", "malformed linked invoice", "orphan registration", "orphan group"])("rejects cross-order invoice disagreement for %s without effects", async mode => {
    const f = await fixture("GROUP_RESERVED", mode.startsWith("over-bound") ? 501 : 2);
    if (!["capture", "replay"].includes(mode)) await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    if (!mode.startsWith("over-bound")) await f.deliver();
    f.a.status = mode === "lost" ? "lost" : "won";
    if (mode === "replay") await f.deliver();
    const other = await fixture();
    if (!mode.startsWith("over-bound")) await f.db.groupOrder.update({ where: { id: (await other.groups()).id }, data: { stripePaymentId: f.capture.paymentId } });
    if (mode === "over-bound") {
      await f.db.registration.updateMany({ where: { ticketOrderId: other.order.id }, data: { stripePaymentId: f.capture.paymentId } });
      expect(await f.db.registration.count({ where: { stripePaymentId: f.capture.paymentId } })).toBe(503);
      const formerSample = await f.db.registration.findMany({ where: { stripePaymentId: f.capture.paymentId }, select: { ticketOrderId: true }, take: 501 });
      expect(formerSample).toHaveLength(501); expect(formerSample.every(row => row.ticketOrderId === f.order.id)).toBe(true);
    }
    if (["unknown", "group-only"].includes(mode)) await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: null } });
    if (mode === "null linked invoice") await f.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: null } });
    if (mode === "malformed linked invoice") await f.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: "malformed" } });
    if (mode === "orphan registration" || mode === "orphan group") {
      await f.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: f.capture.invoiceId } });
      if (mode === "orphan registration") await f.db.registration.updateMany({ where: { ticketOrderId: other.order.id }, data: { stripePaymentId: f.capture.paymentId, ticketOrderId: null } });
      else await f.db.groupOrder.update({ where: { id: (await other.groups()).id }, data: { ticketOrderId: null } });
    }
    const otherBefore = await businessSnapshot(other);
    // fixture() changes the shared real-client seam; deliveries must use f's instrumented client.
    seam.db = f.client;
    await serviceAndWebhook(f, { id: `evt_${f.a.id}${f.a.status}`, type: "charge.dispute.closed", data: { object: { id: f.a.id } } }, false);
    expect(await businessSnapshot(other)).toEqual(otherBefore);
  });
  it.each(["matching", "null", "missing"])("restores legacy seats with an agreeing directly linked group and %s invoice", async mode => {
    const f = await fixture("GROUP_RESERVED");
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver(); f.a.status = "won";
    const other = await fixture();
    await f.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: f.capture.invoiceId } });
    await f.db.groupOrder.update({ where: { id: (await other.groups()).id }, data: { stripePaymentId: f.capture.paymentId } });
    seam.db = f.client;
    if (mode === "null") Reflect.set(f.charge, "invoice", null);
    if (mode === "missing") Reflect.deleteProperty(f.charge, "invoice");
    const otherSeats = await other.seats(), publish = vi.fn();
    const result = await handlePaymentLifecycleEvent({ event: { id: `evt_agree${f.order.id}`, type: "charge.dispute.closed", data: { object: { id: f.a.id } } }, stripe: f.reader, onTransitionsCommitted: publish });
    expect(result.transitions).toHaveLength(2); expect((await f.seats()).every(row => row.status === "GROUP_RESERVED")).toBe(true);
    expect(await other.seats()).toEqual(otherSeats); expect(publish).toHaveBeenCalledTimes(1);
  });
  it.each(["matching", "null", "missing"])("preserves legacy and unknown invoice %s controls", async mode => {
    const f = await fixture("GROUP_RESERVED"); await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver(); f.a.status = "won";
    if (mode === "null") Reflect.set(f.charge, "invoice", null);
    if (mode === "missing") Reflect.deleteProperty(f.charge, "invoice");
    expect((await f.deliver()).transitions).toHaveLength(2);
    expect((await f.seats()).every(row => row.status === "GROUP_RESERVED")).toBe(true);
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: null } });
    expect(await f.deliver(f.a, "unknown")).toMatchObject({ handled: true, audits: 1, transitions: [] });
  });
  it.each(["malformed", "foreign", "matching", "null", "missing"])("validates exact replay invoice %s in service and webhook", async mode => {
    const f = await fixture(); await f.deliver();
    if (mode === "malformed") f.charge.invoice = "private-canary";
    if (mode === "foreign") f.charge.invoice = "in_foreign";
    if (mode === "null") Reflect.set(f.charge, "invoice", null);
    if (mode === "missing") Reflect.deleteProperty(f.charge, "invoice");
    await serviceAndWebhook(f, { id: `evt_${f.a.id}${f.a.status}`, type: "charge.dispute.created", data: { object: { id: f.a.id } } }, !["malformed", "foreign"].includes(mode));
  });
  it.each(["charge-only", "dispute-only", "both", "mismatch", "expanded charge", "expanded dispute"])("refuses invalid PaymentIntent evidence %s in service and route", async mode => {
    const f = await fixture(), publish = vi.fn();
    if (mode === "charge-only") { f.charge.payment_intent = "private-canary"; Reflect.deleteProperty(f.a, "payment_intent"); }
    if (mode === "dispute-only") { f.a.payment_intent = "private-canary"; Reflect.set(f.charge, "payment_intent", null); }
    if (mode === "both") f.a.payment_intent = f.charge.payment_intent = "private-canary";
    if (mode === "mismatch") f.a.payment_intent = "pi_foreign";
    if (mode === "expanded charge") { Reflect.set(f.charge, "payment_intent", { id: "private-canary" }); Reflect.deleteProperty(f.a, "payment_intent"); }
    if (mode === "expanded dispute") { Reflect.set(f.a, "payment_intent", { id: "private-canary" }); Reflect.set(f.charge, "payment_intent", null); }
    const before = { seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany(),
      invoice: await f.db.ticketInvoice.findUnique({ where: { id: f.capture.ticketInvoiceId } }),
      order: await f.db.ticketOrder.findUnique({ where: { id: f.order.id } }) };
    const event = { id: `evt_identity${f.order.id}`, type: "charge.dispute.created", data: { object: { id: f.a.id } } };
    await expect(handlePaymentLifecycleEvent({ event, stripe: f.reader, onTransitionsCommitted: publish })).rejects.toMatchObject({ category: "ownership_evidence" });
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
    seam.provider = { webhooks: { constructEvent: () => event }, disputes: { retrieve: f.reader.retrieveDispute }, charges: { retrieve: f.reader.retrieveCharge } };
    seam.invalidate.mockClear();
    const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
    expect(response.status).toBe(500);
    expect(seam.invalidate).not.toHaveBeenCalled();
    expect(seam.log).toHaveBeenCalledWith("Failed to apply Stripe payment lifecycle event", undefined,
      { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence", eventType: event.type });
    expect(JSON.stringify([seam.log.mock.calls, await response.json()])).not.toMatch(/private-canary|pi_|dp_|ch_|evt_/);
    expect(publish).not.toHaveBeenCalled(); expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
    expect({ seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany(),
      invoice: await f.db.ticketInvoice.findUnique({ where: { id: f.capture.ticketInvoiceId } }),
      order: await f.db.ticketOrder.findUnique({ where: { id: f.order.id } }) }).toEqual(before);
  });
  it("classifies a malformed stored sibling capture as ownership evidence and rolls back", async () => {
    const f = await fixture(), publish = vi.fn();
    const sibling = { ...f.capture, paymentId: "pi_sibling", chargeId: "ch_sibling", capturedAt: "private-canary" };
    await f.db.auditLog.create({ data: { id: "stripe-invoice-capture:pi_sibling", action: "invoice.capture", actorType: "SYSTEM", actorId: "stripe",
      entityType: "StripeCapture", entityId: sibling.paymentId, diff: sibling } });
    const before = { seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany() };
    await expect(handlePaymentLifecycleEvent({ event: { id: `evt_sibling${f.order.id}`, type: "charge.dispute.created",
      data: { object: { id: f.a.id } } }, stripe: f.reader, onTransitionsCommitted: publish })).rejects.toMatchObject({ category: "ownership_evidence" });
    expect(seam.log.mock.calls).toEqual([["Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence" }]]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/private-canary|pi_|dp_|ch_|evt_/);
    expect(f.calls).toContain("$executeRaw"); expect(f.calls).toContain("auditLog.findMany");
    expect(publish).not.toHaveBeenCalled();
    expect({ seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany() }).toEqual(before);
    expect(await f.history()).toEqual([]);
    await expect(createInvoiceRefundStore(f.client).findCapture({ paymentId: sibling.paymentId,
      chargeId: sibling.chargeId, refundId: "re_sibling" })).rejects.toBeInstanceOf(ZodError);
  });
  it.each(["funded", "null charge", "missing charge", "fully refunded", "partially refunded", "malformed refund", "missing refund",
    "uncaptured", "unpaid", "partial capture", "zero amount", "unsafe amount", "wrong currency", "refunded flag"])("checks legacy won funding before restoration for %s", async mode => {
    const f = await fixture("GROUP_RESERVED");
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver();
    const before = { seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany() };
    expect(before.seats.every(row => row.status === "DISPUTED")).toBe(true);
    f.a.status = "won"; seam.log.mockClear();
    if (mode === "null charge") Reflect.set(f.a, "charge", null);
    if (mode === "missing charge") Reflect.deleteProperty(f.a, "charge");
    if (mode === "fully refunded") { f.charge.amount_refunded = f.charge.amount; f.charge.refunded = true; }
    if (mode === "partially refunded") f.charge.amount_refunded = 1;
    if (mode === "malformed refund") Reflect.set(f.charge, "amount_refunded", "private-canary");
    if (mode === "missing refund") Reflect.deleteProperty(f.charge, "amount_refunded");
    if (mode === "uncaptured") f.charge.captured = false;
    if (mode === "unpaid") f.charge.paid = false;
    if (mode === "partial capture") f.charge.amount_captured--;
    if (mode === "zero amount") f.charge.amount = f.charge.amount_captured = 0;
    if (mode === "unsafe amount") f.charge.amount = f.charge.amount_captured = Number.MAX_SAFE_INTEGER + 1;
    if (mode === "wrong currency") f.charge.currency = "eur";
    if (mode === "refunded flag") f.charge.refunded = true;
    const publish = vi.fn(), event = { id: `evt_funding${f.order.id}`, type: "charge.dispute.closed", data: { object: { id: f.a.id } } };
    const deliver = () => handlePaymentLifecycleEvent({ event, stripe: f.reader, idempotencyStore: createMemoryIdempotencyStore(), onTransitionsCommitted: publish });
    if (mode === "funded") {
      expect((await deliver()).transitions).toHaveLength(2);
      expect((await f.seats()).every(row => row.status === "GROUP_RESERVED")).toBe(true);
      expect((await f.groups()).seats.every(row => row.revokedAt === null)).toBe(true);
      const closed = await f.db.auditLog.findMany({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } });
      expect(closed).toHaveLength(2); expect(closed.every(row => (row.diff as Prisma.JsonObject).outcome === "won")).toBe(true);
      expect(publish).toHaveBeenCalledTimes(1);
    } else if (["fully refunded", "partially refunded", "wrong currency", "refunded flag"].includes(mode)) {
      expect(await deliver()).toMatchObject({ handled: true, transitions: [], audits: 1 });
      const reviews = await f.db.auditLog.findMany({ where: { id: `invoice-dispute-restoration:${f.a.id}` } });
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ entityType: "StripeDispute", entityId: f.a.id,
        diff: { reason: "restoration_evidence", disposition: "manual_review", disputeId: f.a.id } });
      expect(await deliver()).toMatchObject({ replayed: true, audits: 0 });
      await serviceAndWebhook(f, event, true);
      expect(await f.db.auditLog.findMany({ where: { id: reviews[0].id } })).toEqual(reviews);
      expect(await f.seats()).toEqual(before.seats); expect(await f.groups()).toEqual(before.groups);
      expect(publish).not.toHaveBeenCalled();
    } else {
      await expect(deliver()).rejects.toMatchObject({ category: "ownership_evidence" });
      expect(seam.log.mock.calls).toEqual([["Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence" }]]);
      vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
      seam.provider = { webhooks: { constructEvent: () => event }, disputes: { retrieve: f.reader.retrieveDispute }, charges: { retrieve: f.reader.retrieveCharge } };
      seam.invalidate.mockClear();
      const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
      expect(response.status).toBe(500);
      expect(seam.invalidate).not.toHaveBeenCalled();
      expect(JSON.stringify([seam.log.mock.calls, await response.json()])).not.toMatch(/private-canary|pi_|dp_|ch_|evt_/);
      expect({ seats: await f.seats(), groups: await f.groups(), audits: await f.db.auditLog.findMany() }).toEqual(before);
      expect(publish).not.toHaveBeenCalled();
    }
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled(); expect(await f.history()).toEqual([]);
  });
  it.each(["charge.dispute.created", "charge.dispute.closed"])("checks warning-closed legacy funding for delivered %s", async type => {
    const f = await fixture();
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.deliver(); f.a.status = "warning_closed"; f.charge.amount_refunded = 1;
    const event = { id: `evt_warning${f.order.id}`, type, data: { object: { id: f.a.id } } };
    const idempotencyStore = createMemoryIdempotencyStore();
    expect(await handlePaymentLifecycleEvent({ event, stripe: f.reader, idempotencyStore })).toMatchObject({ handled: true, audits: 1, transitions: [] });
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
    expect(await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } })).toBe(0);
    f.charge.amount_refunded = 0;
    expect((await handlePaymentLifecycleEvent({ event, stripe: f.reader, idempotencyStore })).transitions).toHaveLength(2);
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
  });
  it.each([0, 1, 2])("audits every actual group cancellation with %s changed seats", async changed => {
    const f = await fixture("CANCELLED");
    await f.db.registration.updateMany({ where: { id: { in: f.order.registrations.slice(0, changed).map(row => row.id) } }, data: { status: "CONFIRMED" } });
    f.a.status = "lost";
    const before = await f.db.auditLog.count();
    const result = await f.deliver();
    expect((await f.groups()).status).toBe("CANCELLED");
    const rows = await f.db.auditLog.findMany({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } });
    expect(rows.filter(row => (row.diff as Prisma.JsonObject).groupOrderCancelled)).toHaveLength(1);
    expect(result.audits).toBe(await f.db.auditLog.count() - before);
    expect(result.transitions).toHaveLength(changed);
    expect(await f.deliver()).toMatchObject({ replayed: true, audits: 0 });
    const after = await f.db.auditLog.count();
    expect((await f.deliver(f.a, "another")).audits).toBe(1);
    expect(await f.db.auditLog.count() - after).toBe(1);
  });
  it.each([false, true])("does not inherit another dispute loss for group effects reverse=%s", async reverse => {
    const f = await fixture("CANCELLED"); f.a.status = "lost";
    if (reverse) await f.deliver(f.b);
    await f.deliver(f.a);
    // A separate dispute cannot claim a prior loss as its own cancellation authority.
    await f.db.groupOrder.update({ where: { id: (await f.groups()).id }, data: { status: "ACTIVE" } });
    await f.db.groupSeat.updateMany({ where: { groupOrderId: (await f.groups()).id }, data: { revokedAt: null } });
    const group = await f.groups();
    const result = await f.deliver(f.b, "later");
    expect(await f.groups()).toEqual(group);
    expect((await f.groups()).status).toBe("ACTIVE");
    expect(await f.db.auditLog.count({ where: { action: "registration.dispute_closed", diff: { path: ["stripeDisputeId"], equals: f.b.id } } })).toBe(0);
    expect(result.transitions).toEqual([]);
    expect(await f.deliver(f.b, "later")).toMatchObject({ replayed: true, audits: 0 });
  });
  it.each(["amount", "currency", "inventory"])("acknowledges committed delivery before mutable %s funding checks", async mode => {
    const f = await fixture(); await f.deliver(); const history = await f.history();
    if (mode === "amount") await f.db.ticketInvoice.update({ where: { id: f.capture.ticketInvoiceId }, data: { amountCents: 1 } });
    if (mode === "currency") await f.db.ticketInvoice.update({ where: { id: f.capture.ticketInvoiceId }, data: { currency: "eur" } });
    if (mode === "inventory") await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    expect(await f.deliver()).toEqual({ handled: true, replayed: true, transitions: [], audits: 0 });
    expect(await f.history()).toEqual(history);
  });
  it("deduplicates unknown created closed and replay observations against the real dispute", async () => {
    const f = await fixture(), before = await f.seats();
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: null } });
    expect((await f.deliver()).audits).toBe(1); f.a.status = "lost";
    expect((await f.deliver()).audits).toBe(0); expect((await f.deliver()).audits).toBe(0);
    const rows = await f.db.auditLog.findMany({ where: { action: "invoice.dispute_review", entityId: f.a.id } });
    expect(rows).toHaveLength(1); expect(rows[0].entityType).toBe("StripeDispute");
    expect(rows[0].diff).toMatchObject({ disputeId: f.a.id, reason: "dispute_ownership_unknown", disposition: "manual_review" });
    expect((await f.seats()).map(row => row.status)).toEqual(before.map(row => row.status));
    await f.db.$transaction(tx => recordCapture(tx, f.capture));
    expect((await f.deliver()).transitions).toHaveLength(2);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect(await f.db.auditLog.findMany({ where: { id: rows[0].id } })).toEqual(rows);
  });
  it.each(["missing charge", "null payment", "missing capability"])("routes %s without capture-only validation or partial writes", async mode => {
    const f = await fixture(), before = await f.seats();
    if (mode === "missing capability") Reflect.deleteProperty(f.reader, "listInvoicePayments");
    else {
      Reflect.set(f.a, "payment_intent", null);
      if (mode === "missing charge") Reflect.deleteProperty(f.a, "charge");
      else { Reflect.set(f.charge, "payment_intent", null); Reflect.deleteProperty(f.charge, "invoice"); }
    }
    if (mode === "missing capability") {
      await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
      expect(seam.log).toHaveBeenCalledWith("Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence" });
    } else expect(await f.deliver()).toMatchObject({ handled: true, transitions: [] });
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
  });
  it.each(["missing charge", "null payment", "legacy", "capture", "unknown"])("acknowledges %s through the public webhook with exact durable effects", async mode => {
    const f = await fixture(); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
    if (mode === "missing charge") { Reflect.deleteProperty(f.a, "charge"); Reflect.deleteProperty(f.a, "payment_intent"); }
    if (mode === "null payment") { Reflect.set(f.a, "payment_intent", null); Reflect.set(f.charge, "payment_intent", null); Reflect.deleteProperty(f.charge, "invoice"); }
    if (["legacy", "unknown"].includes(mode)) await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    if (mode === "unknown") await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: null } });
    seam.provider = { webhooks: { constructEvent: () => ({ id: `evt_route${f.order.id}`, type: "charge.dispute.created", data: { object: { id: f.a.id } } }) },
      disputes: { retrieve: f.reader.retrieveDispute }, charges: { retrieve: f.reader.retrieveCharge }, invoicePayments: { list: () => f.reader.listInvoicePayments(f.capture.paymentId) } };
    for (let replay = 0; replay < 2; replay++) {
      const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
      expect(response.status).toBe(200); expect(await response.json()).toEqual({ received: true });
    }
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(["capture", "legacy"].includes(mode) ? "DISPUTED" : "CONFIRMED"));
    expect(await f.history()).toHaveLength(mode === "capture" ? 1 : 0);
    expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.a.id } })).toBe(["missing charge", "null payment", "unknown"].includes(mode) ? 1 : 0);
  });
  it("retries unknown to capture races before partial work and fetches one exact snapshot next delivery", async () => {
    const f = await fixture(), before = await f.seats();
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    let inserted = false;
    seam.db = new Proxy(f.client, { get(target, key, receiver) {
      if (key !== "auditLog") return Reflect.get(target, key, receiver);
      return { findUnique: async (args: Parameters<typeof f.db.auditLog.findUnique>[0]) => {
        const row = await f.db.auditLog.findUnique(args);
        if (!inserted && args.where.id === `stripe-invoice-capture:${f.capture.paymentId}`) {
          inserted = true; await f.db.$transaction(tx => recordCapture(tx, f.capture));
        }
        return row;
      } };
    } });
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
    expect((await f.deliver()).transitions).toHaveLength(2);
    expect(f.reader.listInvoicePayments).toHaveBeenCalledTimes(1);
  });
  it("refuses changed local capture evidence between provider pre-read and funding lock", async () => {
    const f = await fixture(), before = await f.seats();
    f.reader.listInvoicePayments.mockImplementationOnce(async () => {
      await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` }, data: { entityId: "pi_foreign" } });
      return structuredClone(f.invoicePayments);
    });
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
    expect(f.calls).toContain("$executeRaw");
  });
  it.each(["event", "action", "dispute", "charge", "payment", "partial"])("refuses %s near-key replay without bypassing ownership", async mode => {
    const f = await fixture(); await f.deliver();
    const row = (await f.history())[0];
    if (mode === "partial") await f.db.auditLog.update({ where: { id: row.id }, data: { diff: { disputeId: f.a.id } } });
    if (mode === "action") await f.db.auditLog.update({ where: { id: row.id }, data: { action: "invoice.dispute_closed" } });
    if (mode === "dispute") await f.db.auditLog.update({ where: { id: row.id }, data: { diff: { ...(row.diff as Prisma.JsonObject), disputeId: "dp_foreign" } } });
    if (mode === "charge") f.a.charge = f.charge.id = "ch_foreign";
    if (mode === "payment") f.a.payment_intent = f.charge.payment_intent = "pi_foreign";
    if (mode === "event") await f.db.ticketInvoice.update({ where: { id: f.capture.ticketInvoiceId }, data: { currency: "eur" } });
    const before = await f.seats();
    await expect(f.deliver(f.a, mode === "event" ? "different" : f.a.status)).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.seats()).toEqual(before); expect(await f.history()).toHaveLength(1);
  });
  it.each(["needs_response", "won", "prevented"])("counts actual durable rows for %s history state review and seat paths", async status => {
    const f = await fixture("CONFIRMED", 3); f.a.status = status;
    for (const suffix of ["first", "second", "second"]) {
      const before = await f.db.auditLog.count();
      const result = await f.deliver(f.a, suffix);
      expect(result.audits).toBe(await f.db.auditLog.count() - before);
    }
  });
  it("applies one aggregate target only to eligible mixed predecessors", async () => {
    const f = await fixture("CONFIRMED", 6);
    const statuses = ["CONFIRMED", "GROUP_RESERVED", "CANCELLED", "PENDING", "CHECKED_IN", "DISPUTED"] as const;
    for (let i = 0; i < statuses.length; i++) await f.db.registration.update({ where: { id: f.order.registrations[i].id }, data: { status: statuses[i] } });
    const opened = await f.deliver();
    expect(opened.transitions.map(row => row.from).sort()).toEqual(["CHECKED_IN", "CONFIRMED", "GROUP_RESERVED"]);
    expect(opened.transitions.every(row => row.to === "DISPUTED")).toBe(true);
    f.a.status = "lost"; const lost = await f.deliver();
    expect(lost.transitions).toHaveLength(4); expect(lost.transitions.every(row => row.to === "CANCELLED")).toBe(true);
    expect((await f.seats()).filter(row => row.status === "PENDING")).toHaveLength(1);
    expect((await f.groups()).status).toBe("ACTIVE");
  });
  it.each([false, true])("classifies a missing charge with a valid PaymentIntent legacy=%s", async legacy => {
    const f = await fixture(); Reflect.deleteProperty(f.a, "charge");
    if (legacy) await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    expect(await f.deliver()).toMatchObject({ handled: true });
    expect((await f.seats()).every(row => row.status === (legacy ? "DISPUTED" : "CONFIRMED"))).toBe(true);
    expect(await f.history()).toEqual([]); expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
    const reviews = await f.db.auditLog.findMany({ where: { entityId: f.a.id, action: "invoice.dispute_review" } });
    expect(reviews).toHaveLength(legacy ? 0 : 1);
    if (!legacy) expect(reviews[0].diff).toMatchObject({ disputeId: f.a.id, chargeId: null, paymentId: f.capture.paymentId });
    if (legacy) {
      const opened = seam.log.mock.calls.filter(call => call[0] === "Stripe dispute opened — registration frozen, not cancelled");
      expect(opened).toHaveLength(1);
      expect(opened[0][2]).toMatchObject({ code: "PAY_DISPUTE", registrationCount: 2 });
      expect(opened[0][2]).not.toHaveProperty("registrationIds");
      const logged = JSON.stringify(opened);
      for (const row of f.order.registrations) expect(logged).not.toContain(row.id);
    }
  });
  it("excludes null registration links at the actual group membership query", async () => {
    const f = await fixture();
    const detached = await f.db.groupSeat.create({ data: { groupOrderId: (await f.groups()).id, registrationId: null } });
    f.a.status = "lost"; expect((await f.deliver()).transitions).toHaveLength(2);
    const seats = await f.db.groupSeat.findMany({ where: { registrationId: { in: f.order.registrations.map(row => row.id) } } });
    expect(seats).toHaveLength(2); expect(seats.every(row => row.registrationId !== null)).toBe(true);
    expect(await f.db.groupSeat.findUnique({ where: { id: detached.id } })).toMatchObject({ registrationId: null, revokedAt: null });
  });
  async function denied(f: Awaited<ReturnType<typeof fixture>>) {
    for (const row of await f.seats()) {
      expect(transferUnavailableReason({ transfersEnabled: true, cutoffAt: new Date("2099-01-01"), status: row.status, checkInAt: null })).not.toBeNull();
      expect(registrationGrantsWorkshopAccess("test", row.status)).toBe(false);
      expect(await reconcileCheckInScan(f.event.id, { clientScanId: randomUUID(), scannedAt: new Date().toISOString(), qrCode: row.qrCode! }, new Date())).toMatchObject({ status: "conflict" });
    }
  }
  it.each([false, true])("validates canonical invoice payment ownership with Charge invoice omitted=%s", async omitted => {
    const f = await fixture();
    if (omitted) Reflect.deleteProperty(f.charge, "invoice");
    await f.deliver();
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    expect(await f.history()).toHaveLength(1);
    expect(f.reader.listInvoicePayments).toHaveBeenCalledWith(f.capture.paymentId);
  });
  it.each(["invoice", "payment", "amount", "currency", "status", "truncated", "missing", "duplicate"])("rejects canonical invoice payment %s mismatch", async mode => {
    const f = await fixture(), before = await f.seats();
    if (mode === "invoice") f.invoicePayments.data[0].invoice = "in_foreign";
    if (mode === "payment") f.reader.listInvoicePayments.mockImplementation(async () => ({ ...f.invoicePayments,
      data: [{ ...f.invoicePayments.data[0], payment: { type: "payment_intent", payment_intent: "pi_foreign" } }] }));
    if (mode === "amount") f.reader.listInvoicePayments.mockImplementation(async () => ({ ...f.invoicePayments,
      data: [{ ...f.invoicePayments.data[0], amount_paid: 1 }] }));
    if (mode === "currency") f.invoicePayments.data[0].currency = "eur";
    if (mode === "status") f.invoicePayments.data[0].status = "open";
    if (mode === "truncated") f.invoicePayments.has_more = true;
    if (mode === "missing") f.invoicePayments.data = [];
    if (mode === "duplicate") f.invoicePayments.data.push({ ...f.invoicePayments.data[0] });
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.history()).toEqual([]); expect(await f.seats()).toEqual(before);
  });
  it.each(["dp", "du"])("persists and replays %s dispute IDs through the real store", async prefix => {
    const f = await fixture(); f.a.id = `${prefix}_exact${f.order.id}`;
    await f.deliver(); const history = await f.history();
    expect(history).toHaveLength(1);
    expect(history[0].diff).toMatchObject({ disputeId: f.a.id });
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { disputeId: f.a.id, status: "needs_response" } });
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
    expect((await f.deliver()).replayed).toBe(true); expect(await f.history()).toEqual(history);
  });
  it.each(["du_", "du_bad/slash", "du_bad\\tail", "pi_foreign", `du_${"x".repeat(201)}`])("rejects malformed or foreign dispute identifier %s", async id => {
    const f = await fixture(), before = await f.seats(); f.a.id = id;
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(f.reader.retrieveDispute).not.toHaveBeenCalled();
    expect(await f.history()).toEqual([]); expect(await f.seats()).toEqual(before);
  });
  it.each(["appeal_needs_response", "appeal_under_review", "prevented"])("records %s as access-blocking canonical state with exact replay", async status => {
    const f = await fixture(); f.a.status = status;
    await f.deliver(); const history = await f.history();
    expect(history).toHaveLength(1); expect(history[0]).toMatchObject({ action: "invoice.dispute_closed", diff: { status } });
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status } });
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
    if (status === "prevented") expect(await f.db.auditLog.findFirstOrThrow({ where: {
      action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId,
    } })).toMatchObject({ diff: { disposition: "manual_review", registrationIds: (await f.seats()).map(row => row.id) } });
    await denied(f); expect((await f.deliver()).replayed).toBe(true); expect(await f.history()).toEqual(history);
  });
  it.each(["appeal_needs_response", "appeal_under_review", "prevented"])("records later canonical %s for review after an earlier won observation", async status => {
    const f = await fixture(); f.a.status = "won"; await f.deliver();
    f.a.status = status; await f.deliver();
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "won" } });
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect(await f.history()).toHaveLength(2);
    const review = await f.db.auditLog.findFirstOrThrow({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } });
    expect(review.diff).toMatchObject({ reason: "dispute_terminal_reopen", disposition: "manual_review" });
    const before = await f.seats(); expect((await f.deliver()).replayed).toBe(true);
    expect(await f.seats()).toEqual(before);
  });
  it("records a delayed created delivery as opened while canonical won never reopens inventory", async () => {
    const f = await fixture(); f.a.status = "won";
    const deliver = () => handlePaymentLifecycleEvent({ event: { id: `evt_delayed${f.order.id}`, type: "charge.dispute.created",
      data: { object: { id: f.a.id, status: "needs_response", charge: "ch_forged" } } }, stripe: f.reader });
    expect((await deliver()).transitions).toEqual([]);
    const history = await f.history(); expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ action: "invoice.dispute_opened", diff: { status: "won" } });
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "won" } });
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect((await deliver()).replayed).toBe(true); expect(await f.history()).toEqual(history);
  });
  it.each(["CONFIRMED", "CANCELLED", "GROUP_RESERVED"] as const)("persists missed-open lost closure for %s and denies access", async status => {
    const f = await fixture(status); f.a.status = "lost";
    await f.deliver(); const history = await f.history();
    expect(history).toHaveLength(1);
    expect(history[0].diff).toMatchObject({ ...f.capture, disputeId: f.a.id, status: "lost" });
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    await denied(f); await f.deliver(); expect(await f.history()).toEqual(history);
    expect((await f.groups()).status).toBe("CANCELLED");
  });
  it("rejects initial currency mismatch without trusting a lost close or writing history", async () => {
    const f = await fixture("GROUP_RESERVED", 3), before = { seats: await f.seats(), group: await f.groups() };
    f.a.status = "lost"; f.a.currency = "eur";
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.history()).toEqual([]);
    expect(await f.db.auditLog.count({ where: { entityId: f.capture.ticketInvoiceId } })).toBe(0);
    expect({ seats: await f.seats(), group: await f.groups() }).toEqual(before);
    expect(seam.log.mock.calls).toEqual([["Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category: "ownership_evidence" }]]);
  });
  it.each(["exact", "amount drift", "currency drift"])("commits later lost close with %s evidence under the shared lock and replays once", async mode => {
    const f = await fixture("GROUP_RESERVED", 3);
    const read = () => withPostgresClient(getDb(), async db => ({
      seats: await db.registration.findMany({ where: { ticketOrderId: f.order.id }, orderBy: { id: "asc" } }),
      group: await db.groupOrder.findUniqueOrThrow({ where: { ticketOrderId: f.order.id }, include: { seats: { orderBy: { id: "asc" } } } }),
      order: await db.ticketOrder.findUniqueOrThrow({ where: { id: f.order.id } }),
      invoice: await db.ticketInvoice.findUniqueOrThrow({ where: { id: f.capture.ticketInvoiceId } }),
      evidence: await db.auditLog.findMany({ where: { entityId: { in: [f.capture.ticketInvoiceId, ...f.order.registrations.map(row => row.id)] } }, orderBy: { id: "asc" } }),
    }));
    await f.deliver();
    const before = await read(), stateId = `invoice-dispute-state:${f.a.id}`;
    expect(before.seats.map(row => row.status)).toEqual(["DISPUTED", "DISPUTED", "DISPUTED"]);
    expect(before.group.status).toBe("ACTIVE"); expect(before.group.seats.every(row => row.revokedAt !== null)).toBe(true);
    const previous = before.evidence.find(row => row.id === stateId)!;
    expect(previous.diff).toEqual({ ...f.capture, disputeId: f.a.id, status: "needs_response", disputeAmountCents: f.a.amount, disputeCurrency: "usd" });
    f.a.status = "lost";
    if (mode === "amount drift") f.a.amount += 100;
    if (mode === "currency drift") f.a.currency = "eur";
    let locked!: () => void, release!: () => void;
    const acquired = new Promise<void>(resolve => { locked = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const blocker = f.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${f.capture.invoiceId}, 665))`;
      locked(); await held;
    }, { timeout: 10000 });
    await acquired; f.calls.length = 0;
    const pending = f.deliver();
    // Observe rejections immediately, including the pre-fix currency rejection.
    void pending.catch(() => undefined);
    try {
      await waitForPostgresCondition("lost close waits on the invoice funding lock", async () => {
        const [row] = await f.db.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        return row.count === 1;
      });
      expect(await read()).toEqual(before);
    } finally { release(); await blocker; await pending; }
    const result = await pending, after = await read();
    expect(result).toMatchObject({ handled: true, replayed: false, audits: mode === "exact" ? 4 : 2 });
    const historyId = `invoice-dispute-delivery:evt_${f.a.id}lost`;
    expect(after.evidence.filter(row => ["invoice.dispute_opened", "invoice.dispute_closed"].includes(row.action))).toHaveLength(2);
    expect(after.evidence.find(row => row.id === historyId)).toMatchObject({ action: "invoice.dispute_closed", entityType: "TicketInvoice",
      diff: { ...f.capture, disputeId: f.a.id, status: "lost", disputeAmountCents: f.a.amount, disputeCurrency: f.a.currency } });
    const reviews = after.evidence.filter(row => row.action === "invoice.dispute_review");
    const closed = after.evidence.filter(row => row.action === "registration.dispute_closed");
    expect(after.evidence.filter(row => row.action === "registration.dispute_opened")).toHaveLength(3);
    expect(after.order).toEqual(before.order); expect(after.invoice).toEqual(before.invoice);
    expect(f.calls.filter(call => call === "$executeRaw")).toHaveLength(1);
    expect(f.calls).not.toContain("$queryRaw"); expect(f.calls.length).toBeLessThanOrEqual(22);
    if (mode === "exact") {
      expect(result.transitions).toEqual(before.seats.map(row => ({ registrationId: row.id, from: "DISPUTED", to: "CANCELLED" })));
      expect(after.seats.map(row => row.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"]);
      expect(after.group).toEqual({ ...before.group, status: "CANCELLED", updatedAt: expect.any(Date) });
      expect(after.evidence.find(row => row.id === stateId)?.diff).toEqual({ ...previous.diff as Prisma.JsonObject, status: "lost" });
      expect(closed).toHaveLength(3); expect(reviews).toEqual([]);
      expect(closed.filter(row => (row.diff as Prisma.JsonObject).groupOrderCancelled === true)).toHaveLength(1);
      for (const row of closed) expect(row.diff).toMatchObject({ previousStatus: "DISPUTED", status: "CANCELLED", stripeDisputeId: f.a.id });
      expect(f.calls.filter(call => call === "registration.updateMany")).toHaveLength(1);
      expect(f.calls.filter(call => call === "groupOrder.updateMany")).toHaveLength(1);
    } else {
      expect(result.transitions).toEqual([]); expect(after.seats).toEqual(before.seats); expect(after.group).toEqual(before.group);
      expect(after.evidence.find(row => row.id === stateId)).toEqual(previous); expect(closed).toEqual([]);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ id: `invoice-dispute-review:${historyId}`, actorType: "SYSTEM", actorId: "stripe", entityType: "TicketInvoice" });
      expect(reviews[0].diff).toEqual({ disposition: "manual_review", reason: mode === "amount drift" ? "dispute_amount_drift" : "dispute_currency_drift", historyId });
      expect(JSON.stringify(reviews[0].diff).length).toBeLessThan(400);
      expect(f.calls).not.toContain("registration.findMany"); expect(f.calls).not.toContain("auditLog.upsert");
    }
    for (let n = 0; n < 2; n++) {
      f.calls.length = 0;
      expect(await f.deliver()).toEqual({ handled: true, replayed: true, transitions: [], audits: 0 });
      expect(await read()).toEqual(after); expect(f.calls.length).toBeLessThanOrEqual(5);
      expect(f.calls).not.toContain("registration.findMany");
    }
    expect(seam.log).not.toHaveBeenCalled();
  });
  it.each([false, true])("keeps overlapping opens and closes in either order (reverse=%s)", async reverse => {
    const f = await fixture("GROUP_RESERVED");
    const [first, second] = reverse ? [f.b, f.a] : [f.a, f.b];
    await f.deliver(first); await f.deliver(second);
    expect(await f.history()).toHaveLength(2);
    const revoked = (await f.groups()).seats.map(row => row.revokedAt);
    first.status = "won"; await f.deliver(first);
    expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } })).toBe(0);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    expect((await f.groups()).seats.map(row => row.revokedAt)).toEqual(revoked);
    await denied(f);
    second.status = "won"; const result = await f.deliver(second);
    expect(result.transitions).toEqual([]);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    expect((await f.groups()).seats.map(row => row.revokedAt)).toEqual(revoked);
    const history = await f.history(); expect(history).toHaveLength(4);
    expect((await f.deliver(first, "replay")).transitions).toEqual([]);
    expect(await f.history()).toHaveLength(5);
    await f.deliver(first, "replay"); expect(await f.history()).toHaveLength(5);
  });
  it.each([false, true])("never restores over a non-won sibling (lost first=%s)", async lostFirst => {
    const f = await fixture(); await f.deliver(f.a); await f.deliver(f.b);
    f.a.status = "won"; f.b.status = "lost";
    await f.deliver(lostFirst ? f.b : f.a); await f.deliver(lostFirst ? f.a : f.b);
    expect(await f.history()).toHaveLength(4);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true); await denied(f);
  });
  it("stores cancelled-seat opens and won closes without restoring cancelled or checked-in predecessors", async () => {
    for (const status of ["CANCELLED", "CHECKED_IN"] as const) {
      const f = await fixture(status); await f.deliver(); f.a.status = "won"; await f.deliver();
      expect(await f.history()).toHaveLength(2);
      expect((await f.seats()).every(row => row.status === (status === "CANCELLED" ? "CANCELLED" : "DISPUTED"))).toBe(true);
      await denied(f);
    }
  });
  it("rolls back history and seats on audit failure and serialization exhaustion, then replays", async () => {
    const f = await fixture(); f.fault(true);
    await expect(f.deliver()).rejects.toThrow(); expect(await f.history()).toEqual([]);
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    f.fault(false); f.conflicts(10); await expect(f.deliver()).rejects.toThrow();
    expect(await f.history()).toEqual([]);
    f.conflicts(0); await f.deliver(); expect(await f.history()).toHaveLength(1);
    expect(JSON.stringify(seam.log.mock.calls)).not.toContain("Private provider detail");
  });
  it("serializes concurrent overlapping events and exact replay without duplicate effects", async () => {
    const f = await fixture(); await Promise.all([f.deliver(), f.deliver(), f.deliver(f.b)]);
    expect(await f.history()).toHaveLength(2);
    f.a.status = f.b.status = "won";
    const results = await Promise.all([f.deliver(), f.deliver(f.b)]);
    expect(results.flatMap(row => row.transitions)).toEqual([]);
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
  });
  it.each(["invalid capture receipt", "foreign charge", "foreign payment", "foreign invoice", "foreign dispute", "unknown status"])("rejects %s without a successful history claim", async mode => {
    const f = await fixture(); const before = await f.seats();
    if (mode === "invalid capture receipt") await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` }, data: { action: "unowned" } });
    if (mode === "foreign charge") f.charge.id = "ch_other";
    if (mode === "foreign payment") f.a.payment_intent = "pi_other";
    if (mode === "foreign invoice") f.charge.invoice = "in_other";
    if (mode === "foreign dispute") f.reader.retrieveDispute.mockImplementation(async () => ({ ...f.a, id: "dp_other" }));
    if (mode === "unknown status") f.a.status = "private detail";
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/private detail|dp_|pi_|ch_|in_/);
  });
  it("lists exactly the blocked organizer-cancelled seat while its sibling is restored", async () => {
    const f = await fixture(); await f.deliver();
    const blockedId = f.order.registrations[0].id, siblingId = f.order.registrations[1].id;
    await f.db.registration.update({ where: { id: blockedId }, data: { status: "CANCELLED" } });
    await f.db.auditLog.create({ data: { actorType: "HUMAN", actorId: "test", action: "registration.cancel",
      entityType: "Registration", entityId: blockedId, diff: { status: "CANCELLED", previousStatus: "DISPUTED" } } });
    // Represent a separately authorized organizer resolution, not provider closure authority.
    await f.db.registration.update({ where: { id: siblingId }, data: { status: "CONFIRMED" } });
    await f.db.auditLog.create({ data: { actorType: "HUMAN", actorId: "test", action: "registration.update",
      entityType: "Registration", entityId: siblingId, diff: { status: "CONFIRMED", previousStatus: "DISPUTED" } } });
    f.a.status = "won"; expect((await f.deliver()).transitions).toEqual([]);
    expect((await f.seats()).find(row => row.id === blockedId)?.status).toBe("CANCELLED");
    expect((await f.seats()).find(row => row.id === siblingId)?.status).toBe("CONFIRMED");
    const review = await f.db.auditLog.findFirstOrThrow({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } });
    expect(review.diff).toEqual({ ticketInvoiceId: f.capture.ticketInvoiceId, orderId: f.order.id, eventId: f.event.id,
      disposition: "manual_review", reason: "dispute_restoration_blocked", registrationIds: [blockedId],
      historyId: `invoice-dispute-delivery:evt_${f.a.id}won` });
  });
  it.each(["organizer", "group", "refund", "tracked refund", "legacy dispute"])("never restores over later %s evidence", async mode => {
    const f = await fixture(); await f.deliver();
    if (mode === "organizer") {
      await f.db.auditLog.create({ data: { actorType: "HUMAN", actorId: "test", action: "registration.cancel", entityType: "Registration",
        entityId: f.order.registrations[0].id, diff: { status: "DISPUTED", previousStatus: "DISPUTED" } } });
    } else if (mode === "group") {
      await f.db.groupOrder.update({ where: { id: (await f.groups()).id }, data: { status: "CANCELLED" } });
    } else if (mode === "tracked refund") {
      await f.db.pendingRefund.create({ data: { stripeRefundId: `re_tracked${f.order.id}`, paymentIntentId: f.capture.paymentId,
        eventId: f.event.id, subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id } });
    } else if (mode === "legacy dispute") {
      const audit = await f.db.auditLog.findFirstOrThrow({ where: { action: "registration.dispute_opened", entityId: f.order.registrations[0].id } });
      const diff: Prisma.JsonObject = { ...audit.diff as Prisma.JsonObject, stripeDisputeId: "dp_legacy" };
      delete diff.captureId;
      await f.db.auditLog.update({ where: { id: audit.id }, data: { diff } });
    } else {
      await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_state", entityType: "TicketInvoice",
        entityId: f.capture.ticketInvoiceId, diff: { ...f.capture, refundId: "re_blocker", refundAmountCents: 1000, status: "failed", revision: 1, lastError: "refund_failed" } } });
    }
    f.a.status = "won"; await f.deliver();
    const first = (await f.seats()).find(row => row.id === f.order.registrations[0].id)!;
    expect(first.status).toBe("DISPUTED"); expect(await f.history()).toHaveLength(2);
    expect((await f.db.auditLog.findFirstOrThrow({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } })).diff)
      .toEqual({ ticketInvoiceId: f.capture.ticketInvoiceId, orderId: f.order.id, eventId: f.event.id,
        disposition: "manual_review", reason: "dispute_restoration_blocked", registrationIds: (await f.seats()).filter(row => row.status === "DISPUTED").map(row => row.id),
        historyId: `invoice-dispute-delivery:evt_${f.a.id}won` });
  });
  it("keeps a durable won close while another capture blocks, without reclaiming refund inventory", async () => {
    const f = await fixture();
    const otherCapture = { ...f.capture, paymentId: `pi_B${f.order.id}`, chargeId: `ch_B${f.order.id}`, amountCents: 1000 };
    f.capture.amountCents = f.charge.amount = f.charge.amount_captured = f.a.amount = f.b.amount = 1000;
    await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` }, data: { diff: f.capture } });
    await f.db.$transaction(tx => recordCapture(tx, otherCapture));
    f.b.payment_intent = otherCapture.paymentId; f.b.charge = otherCapture.chargeId;
    f.reader.retrieveCharge.mockImplementation(async () => ({ ...f.charge, id: f.b.charge, payment_intent: f.b.payment_intent }));
    await f.deliver(f.b);
    f.reader.retrieveCharge.mockImplementation(async () => ({ ...f.charge }));
    await f.deliver(f.a); f.a.status = "won"; await f.deliver(f.a);
    expect((await f.history()).some(row => (row.diff as Prisma.JsonObject).disputeId === f.a.id && (row.diff as Prisma.JsonObject).status === "won")).toBe(true);
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
    f.reader.retrieveCharge.mockImplementation(async () => ({ ...f.charge, id: f.b.charge, payment_intent: f.b.payment_intent }));
    const refund = { id: `re_blocker${f.order.id}`, amount: 1000, currency: "usd", status: "pending", charge: f.b.charge, payment_intent: f.b.payment_intent };
    f.reader.retrieveRefund.mockImplementation(async () => ({ ...refund }));
    const refundEvent = () => handlePaymentLifecycleEvent({ event: { id: `evt_${refund.id}${refund.status}`, type: "refund.updated", data: { object: refund } }, stripe: f.reader });
    await refundEvent();
    f.b.status = "won"; expect((await f.deliver(f.b)).transitions).toEqual([]);
    expect(await f.history()).toHaveLength(4);
    await denied(f);
    // #783: even a terminal failure cannot prove the refund source closed through commit.
    refund.status = "failed"; expect((await refundEvent()).transitions).toEqual([]);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-refund-state:${refund.id}` } })).toMatchObject({ diff: { status: "failed", revision: 2 } });
    expect((await f.deliver(f.b, "retry")).transitions).toEqual([]);
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
  });
  it.each(["selected-before", "selected-after", "selected-concurrent", "sibling-before", "sibling-after", "sibling-concurrent"])("never thaws an unrecorded successful refund with %s ordering", async mode => {
    const f = await fixture();
    f.capture.amountCents = f.charge.amount = f.charge.amount_captured = f.a.amount = 1000;
    const sibling = { ...f.capture, paymentId: `pi_sibling${f.order.id}`, chargeId: `ch_sibling${f.order.id}` };
    await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` }, data: { diff: f.capture } });
    await f.db.$transaction(tx => recordCapture(tx, sibling));
    const selected = mode.startsWith("selected") ? f.capture : sibling;
    f.reader.retrieveCharge.mockImplementation(async (...[id]: string[]) => {
      expect(inside.getStore()).not.toBe(true);
      return { ...f.charge, id, payment_intent: id === sibling.chargeId ? sibling.paymentId : f.capture.paymentId };
    });
    await f.deliver(); f.a.status = "won";
    // Both captures' pre-read snapshots can precede an undelivered successful refund.
    const refund = { id: `re_late${f.order.id}`, amount: 1000, currency: "usd", status: "succeeded",
      charge: selected.chargeId, payment_intent: selected.paymentId };
    f.reader.retrieveRefund.mockImplementation(async () => { expect(inside.getStore()).not.toBe(true); return { ...refund }; });
    const refundDelivery = () => handlePaymentLifecycleEvent({ event: { id: `evt_${refund.id}`, type: "refund.updated", data: { object: { id: refund.id } } }, stripe: f.reader });
    if (mode.endsWith("before")) await refundDelivery();
    const closes = mode.endsWith("concurrent") ? await Promise.all([f.deliver(), refundDelivery()]) : [await f.deliver()];
    expect(closes.flatMap(result => result.transitions)).toEqual([]);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    if (mode.endsWith("after")) await refundDelivery();
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-refund-state:${refund.id}` } })).toMatchObject({
      diff: { paymentId: selected.paymentId, status: "succeeded", refundAmountCents: 1000 } });
    const history = await f.history(); expect(history).toHaveLength(2);
    expect(history.some(row => (row.diff as Prisma.JsonObject).status === "won")).toBe(true);
    expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } })).toBe(1);
    expect((await f.deliver()).replayed).toBe(true); expect(await f.history()).toEqual(history);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]); await denied(f);
  });
  it("requires manual review even when clean snapshots and empty local ledgers cannot prove closure", async () => {
    const f = await fixture(); await f.deliver(); f.a.status = "won";
    expect((await f.deliver()).transitions).toEqual([]);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    const review = await f.db.auditLog.findFirstOrThrow({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } });
    expect(review.diff).toMatchObject({ disposition: "manual_review", reason: "dispute_restoration_blocked",
      registrationIds: (await f.seats()).map(row => row.id) });
    await f.deliver(); expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } })).toBe(1);
  });
  it.each(["GROUP_RESERVED", "CONFIRMED"] as const)("routes receipt-less legacy group %s through the service with exact effects", async status => {
    const f = await fixture(status);
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    f.reader.listInvoicePayments.mockRejectedValue(new Error("Invoice-only lookup unavailable"));
    expect(await createInvoiceDisputeStore(f.client).apply(f.a, f.charge, "evt_directlegacy", "charge.dispute.created", null)).toBeNull();
    await f.deliver(); expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    await denied(f); expect((await f.groups()).seats.every(row => row.revokedAt)).toBe(true);
    expect(f.reader.retrieveDispute).toHaveBeenCalledTimes(1); expect(f.reader.retrieveCharge).toHaveBeenCalledTimes(1);
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
    f.a.status = "lost"; await f.deliver(); await denied(f);
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect((await f.groups()).status).toBe("CANCELLED"); expect(await f.history()).toEqual([]);
  });
  it.each((["capture", "legacy"] as const).flatMap(route => ["matching", "charge only", "dispute only", "null dispute", "missing charge field", "conflicting", "malformed", "both null"].map(mode => ({ route, mode }))))("normalizes $route identity for $mode", async ({ route, mode }) => {
    const f = await fixture();
    if (route === "legacy") await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    if (mode === "charge only") Reflect.deleteProperty(f.a, "payment_intent");
    if (mode === "dispute only") Reflect.set(f.charge, "payment_intent", null);
    if (mode === "null dispute") Reflect.set(f.a, "payment_intent", null);
    if (mode === "missing charge field") Reflect.deleteProperty(f.charge, "payment_intent");
    if (mode === "conflicting") f.a.payment_intent = "pi_foreign";
    if (mode === "malformed") Reflect.set(f.charge, "payment_intent", { id: "malformed" });
    if (mode === "both null") { Reflect.set(f.a, "payment_intent", null); Reflect.set(f.charge, "payment_intent", null); Reflect.set(f.charge, "invoice", null); }
    const before = await businessSnapshot(f);
    if (["conflicting", "malformed"].includes(mode)) {
      await expect(f.deliver()).rejects.toMatchObject({ category: "ownership_evidence" });
      expect(await businessSnapshot(f)).toEqual(before);
    } else {
      const result = await f.deliver();
      expect(result.transitions).toHaveLength(mode === "both null" ? 0 : 2);
      expect((await f.seats()).every(row => row.status === (mode === "both null" ? "CONFIRMED" : "DISPUTED"))).toBe(true);
      const after = await businessSnapshot(f);
      const replay = await f.deliver();
      // The legacy idempotency store returns its original cached result.
      if (route === "legacy" && mode !== "both null") expect(replay).toEqual(result);
      else expect(replay).toMatchObject({ transitions: [], audits: 0, replayed: true });
      expect(await businessSnapshot(f)).toEqual(after);
    }
  });
  it("records concurrent Charges API unknown ownership immutably through service and webhook", async () => {
    const f = await fixture(), before = await f.seats(), group = await f.groups();
    Reflect.set(f.a, "payment_intent", null); Reflect.set(f.charge, "payment_intent", null); Reflect.set(f.charge, "invoice", null);
    const results = await Promise.all([f.deliver(), f.deliver()]);
    expect(results.reduce((sum, row) => sum + row.audits, 0)).toBe(1);
    const reviews = await f.db.auditLog.findMany({ where: { id: `invoice-dispute-unmapped:${f.a.id}` } });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ entityType: "StripeDispute", entityId: f.a.id,
      diff: { reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: f.a.id, chargeId: f.charge.id, paymentId: null } });
    const event = { id: `evt_${f.a.id}needs_response`, type: "charge.dispute.created", data: { object: { id: f.a.id } } };
    await serviceAndWebhook(f, event, true);
    f.a.status = "lost"; f.charge.payment_intent = "pi_later"; expect((await f.deliver()).audits).toBe(0);
    expect(await f.db.auditLog.findMany({ where: { id: reviews[0].id } })).toEqual(reviews);
    expect(await f.seats()).toEqual(before); expect(await f.groups()).toEqual(group); expect(await f.history()).toEqual([]);
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
  });
  it("acknowledges unknown ownership with bounded durable review and exact replay", async () => {
    const f = await fixture(), before = await f.seats();
    f.a.payment_intent = f.charge.payment_intent = "pi_unmapped";
    f.reader.listInvoicePayments.mockRejectedValue(new Error("Invoice-only lookup unavailable"));
    expect((await f.deliver()).transitions).toEqual([]); expect((await f.deliver()).replayed).toBe(true);
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
    const reviews = await f.db.auditLog.findMany({ where: { action: "invoice.dispute_review", entityId: f.a.id } });
    expect(reviews).toHaveLength(1);
    expect(reviews[0].diff).toEqual({ reason: "dispute_ownership_unknown", disposition: "manual_review",
      disputeId: f.a.id, chargeId: f.charge.id, paymentId: "pi_unmapped" });
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled(); expect(seam.log).not.toHaveBeenCalled();
  });
  it.each(["deleted registrations", "mismatched seat payment", "unpaid invoice", "unpaid order", "over-limit seats"])("retains capture-owned history and review for %s", async mode => {
    const f = await fixture("CONFIRMED", mode === "over-limit seats" ? 501 : 2);
    if (mode === "deleted registrations") await f.db.registration.deleteMany({ where: { ticketOrderId: f.order.id } });
    if (mode === "mismatched seat payment") await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { stripePaymentId: "pi_later" } });
    if (mode === "unpaid invoice") await f.db.ticketInvoice.update({ where: { id: f.capture.ticketInvoiceId }, data: { status: "VOID" } });
    if (mode === "unpaid order") await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { paymentStatus: "CANCELLED" } });
    const before = { seats: await f.seats(), group: await f.groups(), order: await f.db.ticketOrder.findUnique({ where: { id: f.order.id } }) };
    expect(await f.deliver()).toEqual({ handled: true, replayed: false, transitions: [], audits: 3 });
    const history = await f.history(); expect(history).toHaveLength(1);
    expect(history[0].diff).toEqual({ ...f.capture, disputeId: f.a.id, status: "needs_response", disputeAmountCents: f.a.amount, disputeCurrency: "usd" });
    const reviews = await f.db.auditLog.findMany({ where: { entityId: f.capture.ticketInvoiceId, action: "invoice.dispute_review" } });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ id: `invoice-dispute-review:${history[0].id}`, actorType: "SYSTEM", actorId: "stripe", entityType: "TicketInvoice" });
    expect(reviews[0].diff).toEqual({ disposition: "manual_review", reason: "dispute_seat_effects_blocked", historyId: history[0].id });
    expect(f.calls.length).toBeLessThanOrEqual(13);
    for (let n = 0; n < 3; n++) {
      f.calls.length = 0;
      expect(await f.deliver()).toEqual({ handled: true, replayed: true, transitions: [], audits: 0 });
      expect(f.calls.length).toBeLessThanOrEqual(5); expect(f.calls).not.toContain("registration.findMany");
    }
    expect(await f.history()).toEqual(history);
    expect(await f.db.auditLog.findMany({ where: { entityId: f.capture.ticketInvoiceId, action: "invoice.dispute_review" } })).toEqual(reviews);
    expect({ seats: await f.seats(), group: await f.groups(), order: await f.db.ticketOrder.findUnique({ where: { id: f.order.id } }) }).toEqual(before);
    expect(seam.log).not.toHaveBeenCalled();
  });
  it("correlates over-limit unknown ownership without leaking provider or database details", async () => {
    const f = await fixture("CONFIRMED", 501), before = await f.seats();
    Reflect.set(f.charge, "invoice", null); // Absent invoice evidence retains the durable unknown-review path.
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    f.reader.listInvoicePayments.mockRejectedValue(new Error("Private provider detail"));
    f.fault(true);
    await expect(f.deliver()).rejects.toThrow("Invoice dispute processing failed");
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/Private|test@example|dp_|pi_|ch_|in_/);
    expect(await f.db.auditLog.count({ where: { id: `invoice-dispute-unmapped:${f.a.id}`, action: "invoice.dispute_review", entityId: f.a.id } })).toBe(0);
    f.fault(false); f.calls.length = 0;
    expect(await f.deliver()).toEqual({ handled: true, replayed: false, transitions: [], audits: 1 });
    expect(f.calls.length).toBeLessThanOrEqual(4);
    const review = await f.db.auditLog.findFirstOrThrow({ where: { id: `invoice-dispute-unmapped:${f.a.id}`, action: "invoice.dispute_review", entityId: f.a.id } });
    expect(review.diff).toEqual({ reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: f.a.id,
      chargeId: f.charge.id, paymentId: f.capture.paymentId });
    expect(JSON.stringify(review.diff).length).toBeLessThan(800);
    expect((await f.deliver()).replayed).toBe(true);
    expect(await f.db.auditLog.findMany({ where: { id: `invoice-dispute-unmapped:${f.a.id}`, action: "invoice.dispute_review", entityId: f.a.id } })).toEqual([review]);
    expect(await f.seats()).toEqual(before); expect(await f.history()).toEqual([]);
    expect(f.reader.listInvoicePayments).not.toHaveBeenCalled();
  });
  it("records a larger provider dispute without treating amount as ownership", async () => {
    const f = await fixture(); f.a.amount += 100;
    await f.deliver(); expect((await f.history())[0].diff).toMatchObject({ disputeAmountCents: f.a.amount, disputeCurrency: "usd" });
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]); await denied(f);
    expect((await f.deliver()).replayed).toBe(true);
  });
  it("preserves won when an earlier concurrent appeal snapshot commits later", async () => {
    const f = await fixture(); f.a.status = "appeal_under_review";
    let observed!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { observed = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    f.reader.retrieveDispute.mockImplementationOnce(async () => { const snapshot = { ...f.a }; observed(); await held; return snapshot; });
    const stale = f.deliver(f.a, "stale"); await started;
    f.a.status = "won";
    try { await f.deliver(); } finally { release(); }
    expect((await stale).transitions).toEqual([]);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "won" } });
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect((await f.groups()).seats.every(row => row.revokedAt === null)).toBe(true);
    expect((await f.deliver(f.a, "stale")).replayed).toBe(true);
  });
  it("serializes settlement refund and dispute on the same invoice lock", async () => {
    const f = await fixture();
    seam.provider = { invoices: { retrieve: async () => ({ id: f.capture.invoiceId, status: "paid", metadata: {},
      payments: f.invoicePayments, amount_paid: f.capture.amountCents, amount_due: f.capture.amountCents,
      currency: "usd", status_transitions: { paid_at: f.capture.capturedAt } }) },
      paymentIntents: { retrieve: async () => ({ id: f.capture.paymentId, status: "succeeded", latest_charge: f.capture.chargeId,
        amount: f.capture.amountCents, amount_received: f.capture.amountCents, currency: "usd" }) },
      charges: { retrieve: async () => ({ ...f.charge }) } };
    const refund = { id: `re_lock${f.order.id}`, charge: f.capture.chargeId, payment_intent: f.capture.paymentId,
      amount: 100, currency: "usd", status: "pending" as const };
    let locked!: () => void, release!: () => void;
    const acquired = new Promise<void>(resolve => { locked = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const blocker = f.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${f.capture.invoiceId}, 665))`;
      locked(); await held;
    }, { timeout: 10000 });
    await acquired;
    const settled = handleInvoiceCaptureSettlement({ type: "invoice.paid", data: { object: { id: f.capture.invoiceId } } }, {
      mark: vi.fn(), cancel: vi.fn(),
    });
    const pending = Promise.all([settled, f.deliver(), createInvoiceRefundStore(f.client).apply(f.capture, refund, `evt_lock${f.order.id}`)]);
    try {
      let waiting = 0;
      for (let attempt = 0; attempt < 200 && waiting < 3; attempt++) {
        const [row] = await f.db.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        waiting = row.count; if (waiting < 3) await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(3);
    } finally { release(); await blocker; await pending; }
    expect(await f.history()).toHaveLength(1);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-refund-state:${refund.id}` } })).toMatchObject({ diff: { status: "pending" } });
    expect((await f.seats()).every(row => row.status === "DISPUTED")).toBe(true);
  });
  it("isolates unrelated orders and captures", async () => {
    const unrelated = await fixture(); const before = await unrelated.seats();
    const f = await fixture(); await f.deliver(); f.a.status = "lost"; await f.deliver();
    expect(await unrelated.seats()).toEqual(before); expect(await unrelated.history()).toEqual([]);
  });
  it.each([1, 50, 500])("bounds history reads and provider calls for %s seats and replay", async quantity => {
    const f = await fixture("CONFIRMED", quantity); await f.deliver();
    expect(f.rootCalls).toEqual(["auditLog.findUnique", "auditLog.findUnique"]);
    expect(f.ownershipQueries).toEqual([
      { model: "ticketOrder", args: [{ where: { AND: [{ OR: [{ registrations: { some: { stripePaymentId: f.capture.paymentId } } },
        { groupOrder: { stripePaymentId: f.capture.paymentId } }, { id: f.order.id }] },
        { OR: [{ stripeInvoiceId: null }, { stripeInvoiceId: { not: f.capture.invoiceId } }] }] }, select: { id: true } }] },
      { model: "registration", args: [{ where: { stripePaymentId: f.capture.paymentId, ticketOrderId: null }, select: { id: true } }] },
      { model: "groupOrder", args: [{ where: { stripePaymentId: f.capture.paymentId, ticketOrderId: null }, select: { id: true } }] },
    ]);
    expect(f.calls.filter(call => call === "$queryRaw")).toHaveLength(0);
    expect(f.calls.filter(call => call === "$executeRaw")).toHaveLength(1);
    expect(f.calls.length).toBeLessThanOrEqual(22);
    expect(f.calls.filter(call => call === "auditLog.findMany")).toHaveLength(2);
    expect(f.calls.filter(call => call === "registration.findMany")).toHaveLength(1);
    expect(f.reader.retrieveCharge).toHaveBeenCalledTimes(1); expect(f.reader.retrieveDispute).toHaveBeenCalledTimes(1);
    expect(f.reader.listInvoicePayments).toHaveBeenCalledTimes(1);
    const audits = await f.db.auditLog.findMany({ where: { action: "registration.dispute_opened", entityId: { in: f.order.registrations.map(row => row.id) } } });
    expect(audits).toHaveLength(quantity);
    expect(audits.every(row => (row.diff as Prisma.JsonObject).previousStatus === "CONFIRMED" && (row.diff as Prisma.JsonObject).groupOrderWasActive === true)).toBe(true);
    f.calls.length = 0; f.rootCalls.length = 0; await f.deliver();
    // Committed replay reads delivery and ownership evidence inside one serializable snapshot, never on the root client.
    expect(f.rootCalls).toEqual(["auditLog.findUnique"]);
    expect(f.calls).toEqual(expect.arrayContaining(["auditLog.findUnique", "auditLog.findUnique", "ticketOrder.findFirst", "registration.findFirst", "groupOrder.findFirst"]));
    expect(f.calls).not.toContain("registration.findMany"); expect(f.calls).not.toContain("$queryRaw");
    expect(f.calls.filter(call => call === "$executeRaw")).toHaveLength(0);
    expect(f.calls.filter(call => call === "auditLog.findMany")).toHaveLength(0);
    expect(f.reader.listInvoicePayments).toHaveBeenCalledTimes(1);
    f.calls.length = 0; f.a.status = "lost"; await f.deliver();
    expect(f.calls.length).toBeLessThanOrEqual(22);
    const closed = await f.db.auditLog.findMany({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } });
    expect(closed).toHaveLength(quantity);
    expect(closed.filter(row => (row.diff as Prisma.JsonObject).groupOrderCancelled === true)).toHaveLength(1);
    expect((await f.groups()).status).toBe("CANCELLED");
  });
  it.each(["lost", "open"])("completes %s seat effects on a later distinct delivery after an earlier delivery was blocked and repaired", async mode => {
    const f = await fixture();
    const seat = f.order.registrations[0].id;
    await f.db.registration.update({ where: { id: seat }, data: { stripePaymentId: "pi_later" } });
    if (mode === "lost") f.a.status = "lost";
    expect(await f.deliver(f.a, "blocked")).toMatchObject({ handled: true, replayed: false, transitions: [] });
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.db.auditLog.count({ where: { entityId: f.capture.ticketInvoiceId, action: "invoice.dispute_review",
      diff: { path: ["reason"], equals: "dispute_seat_effects_blocked" } } })).toBe(1);
    await f.db.registration.update({ where: { id: seat }, data: { stripePaymentId: f.capture.paymentId } });
    if (mode === "open") f.a.status = "under_review";
    const later = await f.deliver(f.a, "afterrepair");
    const expected = mode === "lost" ? "CANCELLED" : "DISPUTED";
    expect(later.transitions).toHaveLength(2);
    expect(later.transitions.every(row => row.from === "CONFIRMED" && row.to === expected)).toBe(true);
    expect((await f.seats()).map(row => row.status)).toEqual([expected, expected]);
    if (mode === "lost") expect((await f.groups()).status).toBe("CANCELLED");
    expect(await f.deliver(f.a, "afterrepair")).toMatchObject({ replayed: true, transitions: [], audits: 0 });
  });
  it("does not reuse a canonical lost close to cancel repaired seats on a later won or open delivery", async () => {
    const f = await fixture();
    f.a.status = "lost";
    expect(await f.deliver(f.a, "closefirst")).toMatchObject({ handled: true, replayed: false });
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect((await f.groups()).status).toBe("CANCELLED");
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "lost" } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: "CONFIRMED" } });
    const groupId = (await f.groups()).id;
    await f.db.groupOrder.update({ where: { id: groupId }, data: { status: "ACTIVE" } });
    await f.db.groupSeat.updateMany({ where: { groupOrderId: groupId }, data: { revokedAt: null } });
    const closedBefore = await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } });
    // warning_closed is a won close. under_review is an open status. Neither may reuse the lost row.
    for (const status of ["won", "warning_closed", "under_review"]) {
      f.a.status = status;
      const delivery = await f.deliver(f.a, `afterlost${status}`);
      expect(delivery.transitions).toEqual([]);
      expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      expect((await f.groups()).status).toBe("ACTIVE");
      expect((await f.groups()).seats.every(row => row.revokedAt === null)).toBe(true);
      expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "lost" } });
      expect(await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } })).toBe(closedBefore);
    }
    f.a.status = "lost";
    const later = await f.deliver(f.a, "lostlater");
    expect(later.transitions).toHaveLength(2);
    expect(later.transitions.every(row => row.from === "CONFIRMED" && row.to === "CANCELLED")).toBe(true);
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect((await f.groups()).status).toBe("CANCELLED");
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "lost" } });
  });
  it("keeps confirmed seats and records dispute_terminal_reopen when a later lost delivery follows canonical won", async () => {
    for (const status of ["won", "warning_closed"] as const) {
      const f = await fixture();
      f.a.status = status;
      expect(await f.deliver(f.a, "wonfirst")).toMatchObject({ handled: true, transitions: [] });
      expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      expect((await f.groups()).status).toBe("ACTIVE");
      expect((await f.groups()).seats.every(row => row.revokedAt === null)).toBe(true);
      expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status } });
      seam.log.mockClear();
      f.a.status = "lost";
      const later = await f.deliver(f.a, "lostafterwon");
      const historyId = `invoice-dispute-delivery:evt_${f.a.id}lostafterwon`;
      expect(later.transitions).toEqual([]);
      expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      expect((await f.seats()).every(row => row.status !== "CANCELLED")).toBe(true);
      expect((await f.groups()).status).toBe("ACTIVE");
      expect((await f.groups()).seats.every(row => row.revokedAt === null)).toBe(true);
      expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status } });
      const reviews = await f.db.auditLog.findMany({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId } });
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ id: `invoice-dispute-review:${historyId}`, entityType: "TicketInvoice",
        diff: { disposition: "manual_review", reason: "dispute_terminal_reopen", historyId } });
      expect(reviews[0].diff).not.toHaveProperty("registrationIds");
      expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/pi_|dp_|ch_|evt_|@/);
      expect(await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: f.order.registrations.map(row => row.id) } } })).toBe(0);
    }
  });
  it("keeps an earlier external-refund group cancellation refund-owned after a group-only dispute audit", async () => {
    const f = await fixture("CANCELLED");
    const ids = f.order.registrations.map(row => row.id);
    await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", entityType: "Registration", entityId: ids[1],
      action: "registration.external_refund", diff: { status: "CANCELLED", previousStatus: "CONFIRMED", groupOrderWasActive: true,
        stripePaymentId: f.capture.paymentId, eventId: f.capture.eventId } } });
    const { refundOwnedGroupCancellations } = await import("@/lib/registrations/group-seat-state");
    const gid = (await f.groups()).id;
    const owned = async () => (await f.db.$transaction(tx => refundOwnedGroupCancellations(tx, [gid]))).has(gid);
    expect(await owned()).toBe(true);
    f.a.status = "lost";
    expect(await f.deliver()).toMatchObject({ handled: true, transitions: [] });
    expect((await f.groups()).status).toBe("CANCELLED");
    const groupOnly = await f.db.auditLog.findMany({ where: { action: "registration.dispute_closed", entityId: { in: ids } } });
    expect(groupOnly).toHaveLength(1);
    expect((groupOnly[0].diff as Prisma.JsonObject).groupOrderCancelled).toBe(true);
    expect(groupOnly[0].diff).not.toHaveProperty("status");
    expect(await owned()).toBe(true);
  });
  it("acknowledges a redelivery already reviewed under the pre-deploy event-keyed unknown review", async () => {
    const f = await fixture();
    f.a.payment_intent = f.charge.payment_intent = "pi_unmapped";
    const eventId = "evt_" + f.a.id + "needs_response";
    await f.db.auditLog.create({ data: { id: "invoice-dispute-unmapped:" + eventId, actorType: "SYSTEM", actorId: "stripe",
      action: "invoice.dispute_review", entityType: "TicketInvoice", entityId: "unmapped",
      diff: { reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: f.a.id, chargeId: f.charge.id, paymentId: "pi_unmapped" } } });
    const before = await f.db.auditLog.findMany({ orderBy: { id: "asc" } });
    expect(await f.deliver()).toEqual({ handled: true, replayed: true, transitions: [], audits: 0 });
    expect(await f.db.auditLog.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(await f.db.auditLog.count({ where: { id: "invoice-dispute-unmapped:" + f.a.id } })).toBe(0);
  });
  it("expires public ticket counts through the webhook only for a committed seat transition", async () => {
    const f = await fixture(); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
    const event = { id: "evt_invalidate" + f.order.id, type: "charge.dispute.created", data: { object: { id: f.a.id } } };
    seam.provider = { webhooks: { constructEvent: () => event }, disputes: { retrieve: f.reader.retrieveDispute }, charges: { retrieve: f.reader.retrieveCharge },
      invoicePayments: { list: () => f.reader.listInvoicePayments(f.capture.paymentId) } };
    const post = () => POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
    seam.invalidate.mockClear();
    expect((await post()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED"]);
    expect(seam.invalidate).toHaveBeenCalledTimes(1); // positive control: the observer sees the route's invalidation
    seam.invalidate.mockClear();
    expect((await post()).status).toBe(200); // exact replay commits no transition
    expect(seam.invalidate).not.toHaveBeenCalled();
    await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { stripePaymentId: "pi_foreign" } });
    f.charge.invoice = "in_other";
    seam.invalidate.mockClear();
    expect((await post()).status).toBe(500);
    expect(seam.invalidate).not.toHaveBeenCalled();
  });
  it("freezes repaired seats on a sibling won close while another dispute stays open", async () => {
    const f = await fixture("CONFIRMED", 3);
    const blockedId = (await f.seats())[0].id;
    await f.db.registration.update({ where: { id: blockedId }, data: { stripePaymentId: "pi_later" } });
    expect(await f.deliver(f.a, "blocked")).toMatchObject({ handled: true, replayed: false, transitions: [] });
    expect(await f.deliver(f.b, "blocked")).toMatchObject({ handled: true, replayed: false, transitions: [] });
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED", "CONFIRMED"]);
    await f.db.registration.update({ where: { id: blockedId }, data: { stripePaymentId: f.capture.paymentId } });
    const ordered = await f.seats();
    await f.db.registration.update({ where: { id: ordered[1].id }, data: { status: "GROUP_RESERVED" } });
    await f.db.registration.update({ where: { id: ordered[2].id }, data: { status: "CHECKED_IN" } });
    f.b.status = "won";
    const won = await f.deliver(f.b, "siblingwon");
    expect(won.transitions).toEqual(ordered.map((row, index) => ({ registrationId: row.id, from: index === 1 ? "GROUP_RESERVED" : index === 2 ? "CHECKED_IN" : "CONFIRMED", to: "DISPUTED" })));
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED", "DISPUTED"]);
    expect((await f.groups()).status).toBe("ACTIVE");
    expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId,
      diff: { path: ["reason"], equals: "dispute_restoration_blocked" } } })).toBe(0);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "needs_response" } });
    await denied(f);
    f.a.status = "lost";
    const lost = await f.deliver(f.a, "lostclose");
    expect(lost.transitions.every(row => row.from === "DISPUTED" && row.to === "CANCELLED")).toBe(true);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect((await f.groups()).status).toBe("CANCELLED");
  });
  it("freezes repaired seats on a sibling won close while another dispute is prevented", async () => {
    const f = await fixture("CONFIRMED", 3);
    const blockedId = (await f.seats())[0].id;
    await f.db.registration.update({ where: { id: blockedId }, data: { stripePaymentId: "pi_later" } });
    f.a.status = "prevented";
    expect(await f.deliver(f.a, "blocked")).toMatchObject({ handled: true, replayed: false, transitions: [] });
    expect(await f.deliver(f.b, "blocked")).toMatchObject({ handled: true, replayed: false, transitions: [] });
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED", "CONFIRMED"]);
    await f.db.registration.update({ where: { id: blockedId }, data: { stripePaymentId: f.capture.paymentId } });
    const ordered = await f.seats();
    await f.db.registration.update({ where: { id: ordered[1].id }, data: { status: "GROUP_RESERVED" } });
    await f.db.registration.update({ where: { id: ordered[2].id }, data: { status: "CHECKED_IN" } });
    f.b.status = "won";
    const won = await f.deliver(f.b, "siblingwon");
    expect(won.transitions).toEqual(ordered.map((row, index) => ({ registrationId: row.id, from: index === 1 ? "GROUP_RESERVED" : index === 2 ? "CHECKED_IN" : "CONFIRMED", to: "DISPUTED" })));
    expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED", "DISPUTED"]);
    expect((await f.groups()).status).toBe("ACTIVE");
    expect(await f.db.auditLog.count({ where: { action: "invoice.dispute_review", entityId: f.capture.ticketInvoiceId,
      diff: { path: ["reason"], equals: "dispute_restoration_blocked" } } })).toBe(0);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "prevented" } });
    await denied(f);
    f.a.status = "lost";
    const lost = await f.deliver(f.a, "lostclose");
    expect(lost.transitions.every(row => row.from === "DISPUTED" && row.to === "CANCELLED")).toBe(true);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect((await f.groups()).status).toBe("CANCELLED");
  });
  it("freezes repaired seats when a won or open delivery follows a canonical loss while a sibling stays open", async () => {
    for (const status of ["won", "under_review"] as const) {
      const f = await fixture("CONFIRMED", 3);
      f.a.status = "lost";
      expect(await f.deliver(f.a, "closefirst")).toMatchObject({ handled: true, replayed: false });
      expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
      expect((await f.groups()).status).toBe("CANCELLED");
      expect(await f.deliver(f.b, "siblingopen")).toMatchObject({ handled: true, transitions: [] });
      expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.b.id}` } })).toMatchObject({ diff: { status: "needs_response" } });
      await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: "CONFIRMED" } });
      const ordered = await f.seats();
      await f.db.registration.update({ where: { id: ordered[1].id }, data: { status: "GROUP_RESERVED" } });
      await f.db.registration.update({ where: { id: ordered[2].id }, data: { status: "CHECKED_IN" } });
      const groupId = (await f.groups()).id;
      await f.db.groupOrder.update({ where: { id: groupId }, data: { status: "ACTIVE" } });
      await f.db.groupSeat.updateMany({ where: { groupOrderId: groupId }, data: { revokedAt: null } });
      const closedBefore = await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: ordered.map(row => row.id) } } });
      f.a.status = status;
      const delivery = await f.deliver(f.a, `sibling${status}`);
      const from = ["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN"] as const;
      expect(delivery.transitions).toEqual(ordered.map((row, index) => ({ registrationId: row.id, from: from[index], to: "DISPUTED" })));
      expect((await f.seats()).map(row => row.status)).toEqual(["DISPUTED", "DISPUTED", "DISPUTED"]);
      expect((await f.seats()).some(row => row.status === "CONFIRMED" || row.status === "CANCELLED")).toBe(false);
      expect((await f.groups()).status).toBe("ACTIVE");
      expect((await f.groups()).seats.every(row => row.revokedAt !== null)).toBe(true);
      expect(await f.db.auditLog.findUnique({ where: { id: `invoice-dispute-state:${f.a.id}` } })).toMatchObject({ diff: { status: "lost" } });
      expect(await f.db.auditLog.count({ where: { action: "registration.dispute_closed", entityId: { in: ordered.map(row => row.id) } } })).toBe(closedBefore);
    }
  });

  it("records an unknown-ownership review for an over-bound receipt-less dispute whose invoice agrees", async () => {
    const f = await fixture("CONFIRMED", 501);
    await f.db.auditLog.delete({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` } });
    expect(await f.db.registration.count({ where: { stripePaymentId: f.capture.paymentId } })).toBe(501);
    const before = (await f.seats()).map(row => row.status);
    const result = await f.deliver(f.a, "overboundunknown");
    expect(result).toMatchObject({ handled: true });
    expect((await f.seats()).map(row => row.status)).toEqual(before);
    expect(await f.db.auditLog.count({ where: { id: `invoice-dispute-unmapped:${f.a.id}` } })).toBe(1);
  });

}, { runChild: createSetsidPostgresRunner() });
