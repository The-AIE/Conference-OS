/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import type * as LoggerModule from "@/lib/logger";
import type * as RetryModule from "@/lib/prisma-retry";
import { NextRequest } from "next/server";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

const seam = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  transaction: undefined as AsyncLocalStorage<boolean> | undefined,
  invoice: vi.fn(), intent: vi.fn(), charge: vi.fn(), refund: vi.fn(), list: vi.fn(),
  error: vi.fn(), info: vi.fn(), create: vi.fn(), invoicePayments: vi.fn(), log: vi.fn(), invalidate: vi.fn(), confirm: vi.fn(), transactionOptions: vi.fn(), captureRead: vi.fn(), ownershipRead: vi.fn(), discriminatorRead: vi.fn(), transactions: 0, failAudit: false,
}));
seam.transaction = new AsyncLocalStorage<boolean>();
vi.mock("@/lib/db", () => ({ get prisma() {
  if (seam.transaction!.getStore()) throw new Error("Root database client in transaction");
  return seam.db;
} }));
vi.mock("@/lib/logger", async original => ({
  ...await original<typeof LoggerModule>(),
  createLogger: () => ({ debug: seam.log, info: (...args: unknown[]) => { seam.info(...args); seam.log(...args); }, warn: seam.log, error: (...args: unknown[]) => { seam.error(...args); seam.log(...args); } }),
}));
vi.mock("@/lib/stripe", () => ({ stripe: {
  invoices: { retrieve: seam.invoice }, paymentIntents: { retrieve: seam.intent },
  charges: { retrieve: seam.charge }, refunds: { retrieve: seam.refund, list: seam.list, create: seam.create },
  invoicePayments: { list: seam.invoicePayments },
  webhooks: { constructEvent: (body: string) => JSON.parse(body) },
} }));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({ invalidatePublicTicketRemainingCounts: seam.invalidate }));
vi.mock("@/lib/integrations/slack-notifications", () => ({ notifySlackRegistrationConfirmed: vi.fn() }));
vi.mock("@/lib/integrations/discord-notifications", () => ({ notifyDiscordRegistrationConfirmed: vi.fn() }));
vi.mock("@/lib/prisma-retry", async original => {
  const actual = await original<typeof RetryModule>();
  return { ...actual, withSerializableRetry: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options?: Parameters<typeof actual.withSerializableRetry>[1]) =>
    actual.withSerializableRetry(tx => seam.transaction!.run(true, () => work(tx)), options) };
});
import { POST } from "@/app/api/webhooks/stripe/route";
import { createPrismaPaymentStateStore, createStripeCanonicalReader, handlePaymentLifecycleEvent } from "@/lib/registration-payment-state";
import { occupyingInventoryWhere } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { createMemoryIdempotencyStore } from "@/lib/idempotency";
import { registrationGrantsWorkshopAccess } from "@/lib/workshop-access";
import { captureReview, captureReviewInTransaction } from "@/lib/payments/invoice-capture-evidence";

describeWithPostgres("invoice capture exact refund authority (#665)", getDb => {
  beforeEach(() => {
    vi.resetAllMocks();
    seam.transactions = 0;
    seam.failAudit = false;
    seam.db = new Proxy(getDb().client, { get(target, key, receiver) {
      if (key === "$queryRaw") return (...args: Parameters<typeof target.$queryRaw>) => { seam.discriminatorRead(); return target.$queryRaw(...args); };
      if (key === "auditLog") return new Proxy(target.auditLog, { get(audit, method, context) {
        if (method !== "findUnique") return Reflect.get(audit, method, context);
        return async (args: Prisma.AuditLogFindUniqueArgs) => {
          const result = await audit.findUnique(args);
          if (args.where.id?.startsWith("stripe-invoice-capture:")) await seam.ownershipRead();
          return result;
        };
      } });
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => target.$transaction(async tx => {
        seam.transactions++;
        seam.transactionOptions(options);
        const counts = () => [seam.invoice, seam.intent, seam.charge, seam.refund, seam.list, seam.create].map(fn => fn.mock.calls.length);
        const before = counts();
        const guarded = new Proxy(tx, { get(client, property, context) {
          if (property === "ticketOrder") return new Proxy(client.ticketOrder, { get(order, method, context) {
            if (method !== "findFirst") return Reflect.get(order, method, context);
            return async (args: Prisma.TicketOrderFindFirstArgs) => {
              const result = await order.findFirst(args);
              await seam.captureRead();
              return result;
            };
          } });
          if (property === "registration") return new Proxy(client.registration, { get(registration, method, registrationContext) {
            if (method !== "update") return Reflect.get(registration, method, registrationContext);
            return (args: Prisma.RegistrationUpdateArgs) => {
              if (args.data.status === "CONFIRMED") seam.confirm(args.where.id);
              return registration.update(args);
            };
          } });
          if (property !== "auditLog" || !seam.failAudit) return Reflect.get(client, property, context);
          return new Proxy(client.auditLog, { get(audit, method, auditContext) {
            if (method !== "create") return Reflect.get(audit, method, auditContext);
            return (args: Prisma.AuditLogCreateArgs) => {
              if (args.data.action === "registration.external_refund") throw Object.assign(new Error("TransactionErrorSentinel private-sentinel@example.com"), { name: "PrismaClientKnownRequestError", code: "P2003", stack: "PrivateStackSentinel" });
              return audit.create(args);
            };
          } });
        } });
        const result = await seam.transaction!.run(true, () => work(guarded));
        expect(counts()).toEqual(before);
        return result;
      }, options);
    } });
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", "synthetic");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
  });
  afterEach(() => vi.unstubAllEnvs());
  const provider = <T>(value: T) => {
    expect(seam.transaction!.getStore()).not.toBe(true);
    return structuredClone(value);
  };
  async function fixture(group = false) {
    const db = getDb().client, now = new Date(), suffix = randomUUID().replaceAll("-", "");
    const paymentId = `pi_${suffix}`, chargeId = `ch_${suffix}`, refundId = `re_${suffix}`, invoiceId = `in_${suffix}`;
    const event = await db.event.create({ data: { name: "Capture", slug: suffix, startDate: now, endDate: now,
      ticketTypes: { create: { name: "General", price: 1000, quantity: 10 } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: {
      requestKey: suffix, eventId: event.id, stripeInvoiceId: invoiceId,
      purchaserFirstName: "PrivateSentinel", purchaserLastName: "Buyer", purchaserEmail: "private-sentinel@example.com",
      billingCompany: "PrivateSentinel", billingContactName: "Buyer", billingEmail: "private-sentinel@example.com", billingAddress: "PrivateSentinel",
      amountCents: 2000, dueAt: now,
      invoice: { create: { number: suffix, amountCents: 2000, dueAt: now } },
      registrations: { create: [0, 1].map(() => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: "PrivateSentinel", lastName: "Seat", email: "private-sentinel@example.com", status: "PENDING" as const,
        inventoryExpiresAt: new Date(now.getTime() + 3600_000) })) },
    }, include: { invoice: true, registrations: true } });
    if (group) {
      const g = await db.groupOrder.create({ data: { requestKey: suffix, eventId: event.id, ticketOrderId: order.id,
        ticketTypeId: event.ticketTypes[0].id, purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "test@example.com",
        quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: "INVOICE", claimExpiresAt: new Date(now.getTime() + 3600_000) } });
      for (const seat of order.registrations) await db.groupSeat.create({ data: { groupOrderId: g.id, registrationId: seat.id } });
    }
    const invoice = { id: invoiceId, status: "paid", amount_paid: 2000, amount_due: 2000, currency: "usd",
      metadata: { ticketInvoiceId: order.invoice!.id, ticketOrderId: order.id, eventId: event.id },
      status_transitions: { paid_at: Math.floor(now.getTime() / 1000) },
      payments: { has_more: false, data: [{ status: "paid", amount_paid: 2000, currency: "usd",
        payment: { type: "payment_intent", payment_intent: paymentId } }] } };
    const intent = { id: paymentId, status: "succeeded", amount: 2000, amount_received: 2000, currency: "usd", latest_charge: chargeId };
    const charge = { id: chargeId, amount: 2000, amount_refunded: 2000, refunded: true, currency: "usd", payment_intent: paymentId, disputed: false };
    const refund = { id: refundId, amount: 2000, currency: "usd", payment_intent: paymentId, charge: chargeId, status: "pending", metadata: {} };
    seam.invoice.mockImplementation(() => provider(invoice)); seam.intent.mockImplementation(() => provider(intent));
    seam.charge.mockImplementation(() => provider(charge)); seam.refund.mockImplementation(() => provider(refund));
    seam.list.mockImplementation(() => provider({ data: [refund], has_more: false }));
    let delivery = 0;
    const deliver = (type = "refund.updated", object: unknown = refund, id = `evt_${suffix}${delivery++}`) => POST(new NextRequest("http://localhost/api/webhooks/stripe", {
      method: "POST", headers: { "stripe-signature": "synthetic" }, body: JSON.stringify({ id, type, data: { object } }),
    }));
    const settle = () => deliver("invoice.paid", invoice);
    const seats = () => db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: "asc" } });
    const review = () => db.auditLog.findUnique({ where: { id: `invoice-capture-review:${paymentId}` } });
    const transitions = () => db.auditLog.findMany({ where: { entityId: { in: order.registrations.map(r => r.id) }, action: { in: ["registration.external_refund", "registration.refund_failed"] } } });
    return { db, order, paymentId, invoice, intent, charge, refund, settle, deliver, seats, review, transitions };
  }


  it("round 6 bounds settlement refund recovery before provider calls", async () => {
    const f = await fixture(); await f.settle();
    await f.db.auditLog.createMany({ data: Array.from({ length: 21 }, (_, i) => ({ id: `invoice-capture-refund:${f.refund.id}${i}`,
      actorType: "SYSTEM" as const, actorId: "stripe", action: "invoice.capture_refund", entityType: "StripeCapture", entityId: f.paymentId,
      diff: { paymentId: f.paymentId, amountCents: 2000, status: "pending", applied: false } })) });
    seam.refund.mockClear(); seam.list.mockClear();
    expect((await f.settle()).status).toBe(200);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "refund_identity_unknown" });
    expect(seam.refund).not.toHaveBeenCalled(); expect(seam.list).not.toHaveBeenCalled();
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
  });

  it.each(["pending", "requires_action"].flatMap(status => ["provider_unavailable", "capture_invalid", "refund_identity_unknown"].map(reason => ({ status, reason }))))
  ("round 6 pending sibling preserves $reason review for $status", async ({ status, reason }) => {
    const f = await fixture(); await f.settle();
    await captureReview(seam.db!, f.paymentId, reason);
    f.refund.id += "b"; f.refund.status = status;
    for (let replay = 0; replay < 2; replay++) expect((await f.deliver()).status).toBe(200);
    expect((await f.review())?.diff).toEqual({ disposition: "manual_review", reason, captureDrift: false });
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
  });

  it.each([false, true].flatMap(group => ["failed", "canceled", "succeeded"].map(status => ({ group, status }))))
  ("round 6 settlement recovers committed siblings group=$group terminal=$status", async ({ group, status }) => {
    const f = await fixture(group); await f.settle();
    f.refund.status = status === "succeeded" ? "pending" : "succeeded"; await f.deliver();
    const b = { ...f.refund, id: `${f.refund.id}b`, status: "pending" };
    seam.refund.mockImplementation((id: string) => provider(id === b.id ? b : f.refund));
    await f.deliver("refund.updated", b);
    f.invoice.currency = "eur"; await f.settle();
    f.refund.status = "failed"; b.status = status;
    f.charge.refunded = status === "succeeded"; f.charge.amount_refunded = f.charge.refunded ? 2000 : 0;
    await f.deliver(); await f.deliver("refund.updated", b);
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(status === "succeeded" ? group ? "GROUP_RESERVED" : "CONFIRMED" : "CANCELLED"));
    seam.list.mockImplementation(() => provider({ data: [f.refund, b], has_more: false }));
    f.invoice.currency = "usd"; seam.invalidate.mockClear();
    for (let replay = 0; replay < 2; replay++) expect((await f.settle()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(status === "succeeded" ? "CANCELLED" : group ? "GROUP_RESERVED" : "CONFIRMED"));
    expect(await f.transitions()).toHaveLength(status === "succeeded" ? 2 : 4);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each(["refund.updated", "charge.refunded", "invoice.paid"])("round 6 historical %s uses bounded reads and embedded refunds", async type => {
    const f = await fixture(); vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false");
    await f.db.registration.delete({ where: { id: f.order.registrations[1].id } });
    f.invoice.amount_paid = f.invoice.amount_due = f.invoice.payments.data[0].amount_paid = f.intent.amount = f.intent.amount_received = 10000;
    await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { amountCents: 10000 } });
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { amountCents: 10000 } });
    await f.settle();
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
    f.refund.status = "succeeded"; f.refund.amount = 5000; f.charge.amount = 10000;
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { paidAmountCents: 10000 } });
    f.charge.refunded = false; f.charge.amount_refunded = 5000; await f.deliver();
    const b = { ...f.refund, id: `${f.refund.id}b` }; seam.refund.mockImplementation(() => provider(b)); f.charge.amount_refunded = 10000; f.charge.refunded = true;
    Reflect.set(f.charge, "refunds", { data: [b, f.refund], has_more: false });
    const transactions = seam.transactions; seam.ownershipRead.mockClear(); seam.discriminatorRead.mockClear();
    seam.list.mockClear(); seam.refund.mockClear(); seam.charge.mockClear();
    for (let replay = 0; replay < 2; replay++) expect((await f.deliver(type, type === "invoice.paid" ? f.invoice : type === "charge.refunded" ? f.charge : b)).status).toBe(200);
    expect(seam.list).not.toHaveBeenCalled();
    expect(seam.ownershipRead).toHaveBeenCalledTimes(2); expect(seam.discriminatorRead).toHaveBeenCalledTimes(2);
    expect(seam.refund).toHaveBeenCalledTimes(type === "refund.updated" ? 2 : 0);
    expect(seam.charge).toHaveBeenCalledTimes(type === "invoice.paid" ? 0 : 2);
    expect(seam.transactions - transactions).toBe(type === "invoice.paid" ? 2 : 1);
    if (type !== "invoice.paid") {
      expect((await f.seats()).every(row => row.status === "CANCELLED" && !registrationGrantsWorkshopAccess("user", row.status))).toBe(true);
      expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.order.eventId }) })).toBe(0);
      expect(await f.transitions()).toHaveLength(1);
      expect(await f.review()).toBeNull();
    }
  });

  it.each(["store", "reader", "both"])("round 6 honors capture ownership with injected %s", async mode => {
    const f = await fixture(); await f.settle(); f.refund.id += "b"; f.refund.status = "pending";
    const input = { event: { id: `evt_injected_${mode}`, type: "refund.updated", data: { object: f.refund } },
      ...(mode !== "reader" ? { store: createPrismaPaymentStateStore() } : {}),
      ...(mode !== "store" ? { stripe: createStripeCanonicalReader() } : {}), idempotencyStore: createMemoryIdempotencyStore() };
    if (mode !== "reader") seam.db = undefined;
    expect((await handlePaymentLifecycleEvent(input)).transitions).toEqual([]);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).toMatchObject({ diff: { status: "pending" } });
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    f.refund.currency = "eur";
    await handlePaymentLifecycleEvent({ ...input, event: { ...input.event, id: `${input.event.id}review` } });
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "provider_mismatch" });
  });

  it.each([false, true].flatMap(group => ["partial", "drift", "ticket", "event", "revoked", "expired", "discount"].map(mode => ({ group, mode }))))
  ("round 5 retains ownership and capacity group=$group mode=$mode", async ({ group, mode }) => {
    const f = await fixture(group); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    const b = { ...f.refund, id: `${f.refund.id}b`, amount: mode === "partial" ? 1000 : 2000 };
    if (mode === "drift") { f.invoice.currency = "eur"; await f.settle(); }
    f.refund.status = "failed";
    if (mode === "partial" || mode === "drift") {
      f.charge.amount_refunded = b.amount; f.charge.refunded = mode === "drift";
      if (mode === "drift") await f.deliver();
      seam.refund.mockImplementationOnce(() => provider(b));
      expect((await f.deliver("refund.updated", b)).status).toBe(200);
      expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${b.id}` } })).diff)
        .toMatchObject({ status: "succeeded", amountCents: b.amount, applied: true });
      if (mode === "drift") {
        f.invoice.currency = "usd";
        seam.list.mockImplementation(() => provider({ data: [f.refund, b], has_more: false }));
        seam.refund.mockImplementation((id: string) => provider(id === b.id ? b : f.refund));
        await f.settle();
      }
    } else {
      const ticketTypeId = f.order.registrations[0].ticketTypeId;
      if (mode === "ticket") await f.db.ticketType.update({ where: { id: ticketTypeId }, data: { quantity: 2 } });
      else if (mode === "event") await f.db.event.update({ where: { id: f.order.eventId }, data: { totalCapacity: 2 } });
      if (mode === "revoked") {
        if (!group) await f.db.groupOrder.create({ data: { requestKey: f.paymentId, eventId: f.order.eventId, ticketOrderId: f.order.id,
          ticketTypeId, purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "test@example.com",
          quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: "INVOICE", claimExpiresAt: new Date(),
          seats: { create: f.order.registrations.map(row => ({ registrationId: row.id, revokedAt: new Date(1) })) } } });
        else await f.db.groupSeat.updateMany({ where: { registrationId: { in: f.order.registrations.map(row => row.id) } }, data: { revokedAt: new Date(1) } });
      }
      if (["expired", "discount"].includes(mode)) {
        const discount = await f.db.discountCode.create({ data: { eventId: f.order.eventId, code: f.paymentId, discountPercent: 10,
          maxUses: mode === "discount" ? 1 : null, expiresAt: mode === "expired" ? new Date(1) : null } });
        await f.db.registration.updateMany({ where: { id: f.order.registrations[0].id }, data: { discountCodeId: discount.id } });
        if (mode === "discount") await f.db.registration.create({ data: { eventId: f.order.eventId, ticketTypeId, discountCodeId: discount.id,
          firstName: "Other", lastName: "Seat", email: "other@example.com", status: "CONFIRMED" } });
      }
      await f.db.registration.createMany({ data: [0, 1].map(() => ({ eventId: f.order.eventId, ticketTypeId,
        firstName: "Replacement", lastName: "Seat", email: "replacement@example.com", status: "CONFIRMED" as const })) });
      f.charge.amount_refunded = 0; f.charge.refunded = false;
    }
    for (let replay = 0; replay < 2; replay++) {
      expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
      expect(await f.transitions()).toHaveLength(2);
      expect((await f.review())?.diff).toMatchObject(mode === "drift" ? { disposition: "resolved", captureDrift: false } : { disposition: "manual_review", reason:
        mode === "partial" ? "refund_requires_allocation" : "restoration_capacity" });
    }
    expect(await f.db.auditLog.count({ where: { action: "invoice.capture_review", entityId: f.paymentId } })).toBe(1);
    if (!["partial", "drift"].includes(mode)) {
      expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.order.eventId }) })).toBe(mode === "discount" ? 3 : 2);
      expect(await f.db.registration.count({ where: occupyingInventoryWhere({ ticketTypeId: f.order.registrations[0].ticketTypeId }) })).toBe(mode === "discount" ? 3 : 2);
      expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).diff).toMatchObject({ applied: true });
      expect((await f.review())?.diff).toEqual({ disposition: "manual_review", reason: "restoration_capacity", captureDrift: false });
      return;
    }
    // A stale zero-refunded provider snapshot still cannot override the committed partial sibling.
    f.charge.amount_refunded = 0; f.charge.refunded = false;
    await f.deliver(); expect(await f.transitions()).toHaveLength(2);
    b.status = "failed"; seam.refund.mockImplementation(() => provider(b));
    for (let replay = 0; replay < 3; replay++) expect((await f.deliver("refund.updated", b)).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(group ? "GROUP_RESERVED" : "CONFIRMED"));
    expect(await f.transitions()).toHaveLength(4);
    expect((await f.review())?.diff).toMatchObject({ disposition: "resolved" });
    if (group) expect(await f.db.groupSeat.count({ where: { registrationId: { in: f.order.registrations.map(row => row.id) }, revokedAt: { not: null } } })).toBe(0);
  });

  it("round 5 positive provider amount alone vetoes restoration and review resolution", async () => {
    const f = await fixture(); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    await captureReview(seam.db!, f.paymentId, "refund_identity_unknown");
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 1;
    for (let replay = 0; replay < 2; replay++) await f.deliver();
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(2);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "refund_identity_unknown" });
  });

  it.each(["amount", "currency"].flatMap(drift => [null, "pi_wrong"].map(first => ({ drift, first }))))
  ("round 5 binds $drift drift to capture with first=$first", async ({ drift, first }) => {
    const f = await fixture(); await f.settle();
    if (drift === "amount") f.invoice.amount_paid = 1999; else f.invoice.currency = "eur";
    Reflect.set(f.invoice.payments.data[0].payment, "payment_intent", first);
    await f.settle();
    expect((await f.review())?.diff).toMatchObject({ captureDrift: true, disposition: "manual_review" });
    expect(await f.db.auditLog.findUnique({ where: { id: "invoice-capture-review:pi_wrong" } })).toBeNull();
    f.refund.status = "succeeded"; await f.deliver();
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
  });

  it.each(["positive", "contradictory", "unknown", "truncated", "malformed"])
  ("round 5 fails closed on empty refund list with %s state", async mode => {
    const f = await fixture();
    f.charge.amount_refunded = mode === "positive" ? 1 : 0; f.charge.refunded = mode === "contradictory";
    if (mode === "unknown") Reflect.deleteProperty(f.charge, "amount_refunded");
    seam.list.mockImplementation(() => provider(mode === "malformed" ? { data: null, has_more: false } : { data: [], has_more: mode === "truncated" }));
    for (let replay = 0; replay < 2; replay++) expect((await f.settle()).status).toBe(200);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review" });
    expect(await f.transitions()).toHaveLength(0);
  });

  it.each([false, true].flatMap(group => ["failed", "canceled"].map(terminal => ({ group, terminal }))))
  ("round 5 serializes capture establishment group=$group terminal=$terminal", async ({ group, terminal }) => {
    const f = await fixture(group);
    let reached!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    seam.ownershipRead.mockImplementationOnce(async () => { reached(); await gate; });
    const webhook = f.deliver();
    try {
      await ready;
      // Settlement's synthetic recheck sees pending; the delayed webhook alone cancels.
      expect((await f.settle()).status).toBe(200);
      f.refund.status = "succeeded";
    } finally { resume(); }
    expect((await webhook).status).toBe(200);
    expect(await f.transitions()).toHaveLength(2);
    for (const entry of await f.transitions()) expect(entry.diff).toMatchObject({ captureId: f.paymentId });
    f.refund.status = terminal; f.charge.amount_refunded = 0; f.charge.refunded = false;
    for (let replay = 0; replay < 3; replay++) expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(group ? "GROUP_RESERVED" : "CONFIRMED"));
    expect(await f.transitions()).toHaveLength(4);
  });

  it.each([false, true].flatMap(group => ["succeeded", "failed", "canceled"].map(status => ({ group, status }))))
  ("reconciles rejected capture without registration payment identity group=$group status=$status", async ({ group, status }) => {
    const f = await fixture(group);
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: "CANCELLED" } });
    seam.create.mockImplementation(() => provider(f.refund));
    if (group) {
      const order = await f.db.groupOrder.update({ where: { ticketOrderId: f.order.id }, data: { ticketOrderId: null, status: "CANCELLED", paymentMethod: "STRIPE" } });
      expect((await f.deliver("checkout.session.completed", { id: `cs_${f.paymentId}`, payment_intent: f.paymentId,
        payment_status: "paid", amount_total: 2000, currency: "usd", metadata: { groupOrderId: order.id, eventId: order.eventId } })).status).toBe(200);
    } else expect((await f.settle()).status).toBe(200);
    const pending = () => f.db.pendingRefund.findUniqueOrThrow({ where: { stripeRefundId: f.refund.id } });
    expect((await pending()).status).toBe("PENDING");
    expect((await f.seats()).every(row => row.stripePaymentId === null)).toBe(true);
    seam.error.mockClear();
    f.refund.status = status;
    Reflect.set(f.refund, "failure_reason", "PrivateProviderFailure");
    for (const id of ["evt_rejected", "evt_rejected", "evt_rejected_replay"]) {
      expect((await f.deliver(status === "failed" ? "refund.failed" : "refund.updated", f.refund, `${id}_${f.paymentId}`)).status).toBe(200);
    }
    expect((await pending()).status).toBe(status === "succeeded" ? "SUCCEEDED" : "FAILED");
    const alerts = seam.error.mock.calls.filter(args => JSON.stringify(args).includes("ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED"));
    expect(alerts).toHaveLength(status === "succeeded" ? 0 : 1);
    if (status !== "succeeded") expect(alerts[0]).toEqual(["Pending refund resolved: FAILED — manual reconciliation required", undefined, {
      code: "ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED", stripeEventId: `evt_rejected_${f.paymentId}`, stripeRefundId: f.refund.id,
      subjectKind: group ? "GROUP_ORDER" : "REGISTRATION", subjectId: (await pending()).subjectId, eventId: f.order.eventId, failureReason: "refund_failed",
    }]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toContain("PrivateProviderFailure");
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(0);
    expect(seam.create).toHaveBeenCalledTimes(1);
  });

  it.each([false, true].flatMap(group => ["ordered", "charge", "transaction"].flatMap(overlap => ["failed", "canceled"].map(terminal => ({ group, overlap, terminal })))))
  ("shares cancellation authority across sibling refunds group=$group overlap=$overlap terminal=$terminal", async ({ group, overlap, terminal }) => {
    const f = await fixture(group); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    const b = { ...f.refund, id: `${f.refund.id}b` };
    f.refund.status = terminal;
    seam.captureRead.mockClear();
    seam.invalidate.mockClear(); seam.confirm.mockClear();
    if (overlap === "ordered") {
      expect((await f.deliver()).status).toBe(200); // B already covers the charge, but its webhook is delayed.
      seam.refund.mockImplementationOnce(() => provider(b));
      expect((await f.deliver("refund.updated", b)).status).toBe(200);
    } else {
      let read!: () => void, resume!: () => void, bRead!: () => void, bResume!: () => void;
      const reached = new Promise<void>(resolve => { read = resolve; });
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const bReached = new Promise<void>(resolve => { bRead = resolve; });
      const bGate = new Promise<void>(resolve => { bResume = resolve; });
      seam.refund.mockImplementationOnce(async () => { const exact = provider(b); bRead(); await bGate; return exact; });
      const success = f.deliver("refund.updated", b);
      await bReached;
      f.charge.refunded = false; f.charge.amount_refunded = 0;
      if (overlap === "charge") seam.charge.mockImplementationOnce(async () => { const stale = provider(f.charge); read(); await gate; return stale; });
      else seam.captureRead.mockImplementationOnce(async () => { read(); await gate; });
      const failure = f.deliver();
      try {
        await reached; bResume();
        expect((await success).status).toBe(200);
      } finally { bResume(); resume(); }
      expect((await failure).status).toBe(200);
      if (overlap === "transaction") expect(seam.captureRead).toHaveBeenCalledTimes(3);
    }
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(2);
    expect(seam.invalidate).not.toHaveBeenCalled();
    // Even a fresh stale money-held snapshot cannot override a committed succeeded sibling.
    f.charge.refunded = false; f.charge.amount_refunded = 0;
    if (overlap !== "ordered") {
      expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    }
    seam.confirm.mockClear(); // Count the final restoration separately from rolled-back serialization attempts.
    b.status = terminal;
    seam.refund.mockImplementation(() => provider(b));
    for (const id of ["evt_b_final", "evt_b_final", "evt_b_replay"]) expect((await f.deliver("refund.updated", b, `${id}_${f.paymentId}`)).status).toBe(200);
    const live = group ? "GROUP_RESERVED" : "CONFIRMED";
    expect((await f.seats()).map(row => row.status)).toEqual([live, live]);
    expect(await f.transitions()).toHaveLength(4);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
    expect(seam.confirm).toHaveBeenCalledTimes(group ? 0 : 2);
    if (group) {
      expect(await f.db.groupSeat.count({ where: { registrationId: { in: f.order.registrations.map(row => row.id) }, revokedAt: { not: null } } })).toBe(0);
      expect((await f.db.groupOrder.findUniqueOrThrow({ where: { ticketOrderId: f.order.id } })).status).toBe("ACTIVE");
    }
    expect(seam.create).not.toHaveBeenCalled();
  });

  it.each([false, true])("adopts cancellation on replay of an older applied sibling marker group=%s", async group => {
    const f = await fixture(group); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    const siblingId = f.refund.id;
    f.refund.status = "failed"; await f.deliver();
    f.refund.id += "b"; f.refund.status = "succeeded";
    await f.db.auditLog.create({ data: { id: `invoice-capture-refund:${f.refund.id}`, actorType: "SYSTEM", actorId: "stripe",
      action: "invoice.capture_refund", entityType: "StripeCapture", entityId: f.paymentId,
      diff: { paymentId: f.paymentId, amountCents: 2000, status: "succeeded", applied: true } } });
    expect((await f.deliver()).status).toBe(200);
    const adopted = (await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).diff as Prisma.JsonObject;
    expect(adopted.cancellationAuditIds).toEqual(expect.arrayContaining((await f.transitions()).map(row => row.id)));
    expect(await f.transitions()).toHaveLength(2);
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 0;
    for (let replay = 0; replay < 2; replay++) expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(group ? "GROUP_RESERVED" : "CONFIRMED"));
    expect(await f.transitions()).toHaveLength(4);
    expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${siblingId}` } })).diff).toMatchObject({ status: "failed" });
  });

  it.each([false, true].flatMap(group => ["false", undefined].map(flag => ({ group, flag }))))
  ("records aggregate split-refund cancellation through the production reader group=$group flag=$flag", async ({ group, flag }) => {
    const f = await fixture(group);
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
    if (!group) await f.db.registration.delete({ where: { id: f.order.registrations[1].id } });
    await f.settle();
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { paidAmountCents: 2000 } });
    f.charge.refunded = false; f.charge.amount_refunded = 0;
    const partials = ["a", "b"].map(suffix => ({ ...f.refund, id: `${f.refund.id}${suffix}`, amount: 1000, status: "succeeded" }));
    seam.list.mockImplementation(() => provider({ data: partials, has_more: false }));
    for (const partial of partials) {
      seam.refund.mockImplementation(() => provider(partial));
      expect((await f.deliver("refund.updated", partial)).status).toBe(200);
    }
    expect(await f.review()).toBeNull();
    expect(await f.transitions()).toHaveLength(0);
    seam.confirm.mockClear(); seam.invalidate.mockClear();
    f.charge.refunded = true; f.charge.amount_refunded = 2000;
    for (const id of ["evt_split", "evt_split", "evt_split_replay"]) {
      expect((await f.deliver("charge.refunded", f.charge, `${id}_${f.paymentId}`)).status).toBe(200);
      expect(await f.review()).toBeNull();
    }
    expect(await f.db.auditLog.count({ where: { action: "invoice.capture_review", entityId: f.paymentId } })).toBe(0);
    expect((await f.seats()).map(row => row.status)).toEqual(group ? ["CANCELLED", "CANCELLED"] : ["CANCELLED"]);
    expect(seam.list).not.toHaveBeenCalled();
    expect(await f.transitions()).toHaveLength(group ? 2 : 1);
    expect(seam.confirm).not.toHaveBeenCalled(); expect(seam.invalidate).toHaveBeenCalledTimes(1);
    expect(seam.create).not.toHaveBeenCalled();
  });

  it.each(["refund.updated", "charge.refunded"])("reconciles pre-capture success after %s arrives first without replay side effects", async first => {
    const f = await fixture();
    f.refund.status = "succeeded";
    const events = [first, first === "refund.updated" ? "charge.refunded" : "refund.updated"].map(type => ({
      type, object: type === "refund.updated" ? f.refund : f.charge, id: `evt_before_${f.paymentId}_${type.replaceAll(".", "_")}`,
    }));
    for (const event of events) expect((await f.deliver(event.type, event.object, event.id)).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["PENDING", "PENDING"]);
    expect(await f.transitions()).toHaveLength(0);
    expect(seam.list).not.toHaveBeenCalled(); expect(seam.refund).not.toHaveBeenCalled();
    expect(seam.invalidate).not.toHaveBeenCalled(); expect(seam.confirm).not.toHaveBeenCalled();
    seam.list.mockImplementation(async args => {
      expect(args).toEqual({ charge: f.charge.id, limit: 2 });
      expect(seam.transaction!.getStore()).not.toBe(true);
      // A separate client must see committed ownership before the first provider read.
      expect(await f.db.auditLog.findUnique({ where: { id: `stripe-invoice-capture:${f.paymentId}` } })).toMatchObject({ action: "invoice.capture" });
      expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      return provider({ data: [f.refund], has_more: false });
    });
    expect((await f.deliver("invoice.paid", f.invoice, "evt_first_settlement")).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    const transitions = await f.transitions();
    expect(transitions).toHaveLength(2);
    for (const row of f.order.registrations) expect(transitions.filter(entry => entry.entityId === row.id)).toMatchObject([
      { action: "registration.external_refund", diff: { previousStatus: "CONFIRMED", status: "CANCELLED", stripeRefundId: f.refund.id, captureId: f.paymentId } },
    ]);
    expect(seam.list).toHaveBeenCalledTimes(1); expect(seam.refund).toHaveBeenCalledExactlyOnceWith(f.refund.id);
    expect(seam.invalidate).toHaveBeenCalledTimes(1); expect(seam.confirm).toHaveBeenCalledTimes(2);
    const transactions = seam.transactions;
    seam.list.mockImplementation(() => provider({ data: [f.refund], has_more: false }));
    for (const event of events) expect((await f.deliver(event.type, event.object, event.id)).status).toBe(200);
    expect(seam.transactions).toBe(transactions);
    expect((await f.deliver("invoice.paid", f.invoice, "evt_first_settlement")).status).toBe(200);
    expect(await f.transitions()).toEqual(transitions);
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(seam.transactions).toBe(transactions + 2);
    expect(seam.list).toHaveBeenCalledTimes(1); expect(seam.refund).toHaveBeenCalledTimes(2);
    expect(seam.invalidate).toHaveBeenCalledTimes(1); expect(seam.confirm).toHaveBeenCalledTimes(2);
    expect(seam.create).not.toHaveBeenCalled();
    for (const [options] of seam.transactionOptions.mock.calls) expect(options).toMatchObject({ isolationLevel: "Serializable" });
  });

  it("rechecks after first capture with no refund and preserves normal settlement on replay", async () => {
    const f = await fixture();
    f.charge.refunded = false; f.charge.amount_refunded = 0;
    seam.list.mockImplementation(() => provider({ data: [], has_more: false }));
    expect((await f.deliver("invoice.paid", f.invoice, "evt_no_refund")).status).toBe(200);
    expect(seam.list).toHaveBeenCalledExactlyOnceWith({ charge: f.charge.id, limit: 2 });
    expect((await f.deliver("invoice.paid", f.invoice, "evt_no_refund")).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
    expect(await f.db.auditLog.count({ where: { entityId: f.order.invoice!.id, action: "invoice.paid" } })).toBe(1);
    expect(seam.list).toHaveBeenCalledTimes(2);
    expect(await f.review()).toBeNull();
    expect(seam.refund).not.toHaveBeenCalled(); expect(seam.create).not.toHaveBeenCalled();
    expect(seam.invalidate).toHaveBeenCalledTimes(1); expect(seam.confirm).toHaveBeenCalledTimes(2);
  });

  it.each(["capture", "legacy-on", "false", "unset"].flatMap(mode => ["failed", "canceled"].flatMap(terminal => [false, true].map(otherRefund => ({ mode, terminal, otherRefund })))))
    ("preserves refund ordering and inventory: $mode A=$terminal B=$otherRefund", async ({ mode, terminal, otherRefund }) => {
    const f = await fixture(true);
    if (mode !== "capture") vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", mode === "unset" ? undefined : "false");
    expect((await f.settle()).status).toBe(200);
    if (mode === "legacy-on") vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
    f.charge.refunded = false; f.charge.amount_refunded = 0;
    if (mode === "capture") {
      expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).map(row => row.status)).toEqual(["GROUP_RESERVED", "GROUP_RESERVED"]);
      f.refund.status = "succeeded";
      expect((await f.deliver()).status).toBe(200);
    } else {
      // Model the historical pending-A cancellation already persisted before this deployment.
      for (const row of await f.seats()) await createPrismaPaymentStateStore().applyTransition({ id: row.id, status: "CANCELLED", audit: {
        action: "registration.external_refund", entityId: row.id,
        diff: { stripeEventId: "evt_historical_pending", stripeRefundId: f.refund.id, refundStatus: "pending", previousStatus: row.status, status: "CANCELLED" },
      } });
      expect((await f.deliver()).status).toBe(200);
    }
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(2);
    seam.invalidate.mockClear(); seam.confirm.mockClear();
    if (otherRefund) {
      const refundB = { ...f.refund, id: `${f.refund.id}b`, status: "succeeded" };
      f.charge.refunded = true; f.charge.amount_refunded = f.charge.amount;
      seam.refund.mockImplementationOnce(() => provider(refundB));
      expect((await f.deliver("refund.updated", refundB)).status).toBe(200);
      expect(await f.transitions()).toHaveLength(2);
      expect(seam.invalidate).not.toHaveBeenCalled();
    }
    f.refund.status = terminal;
    for (const id of ["evt_terminal", "evt_terminal", "evt_terminal_again"]) {
      expect((await f.deliver("refund.failed", f.refund, `${id}_${f.paymentId}`)).status).toBe(200);
      expect((await f.seats()).map(row => row.status)).toEqual(Array(2).fill(otherRefund ? "CANCELLED" : "GROUP_RESERVED"));
      expect(await f.transitions()).toHaveLength(otherRefund ? 2 : 4);
      expect(seam.invalidate).toHaveBeenCalledTimes(otherRefund ? 0 : 1);
      expect(seam.confirm).not.toHaveBeenCalled();
    }
    const ids = f.order.registrations.map(row => row.id);
    expect(await f.db.groupSeat.count({ where: { registrationId: { in: ids }, revokedAt: { not: null } } })).toBe(otherRefund ? 2 : 0);
    expect((await f.db.groupOrder.findUniqueOrThrow({ where: { ticketOrderId: f.order.id } })).status).toBe(otherRefund ? "CANCELLED" : "ACTIVE");
    expect(seam.create).not.toHaveBeenCalled();
    if (mode === "capture") expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).diff).toMatchObject({ status: terminal, applied: otherRefund });
    else expect(await f.db.auditLog.findUnique({ where: { id: `stripe-invoice-capture:${f.paymentId}` } })).toBeNull();
  });

  it.each(["unavailable", "wrong-payment", "wrong-charge", "amount", "currency", "malformed"])("defers restoration on %s charge evidence outside transactions", async outcome => {
    const f = await fixture(); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 0;
    seam.invalidate.mockClear(); seam.confirm.mockClear();
    seam.charge.mockImplementationOnce(() => {
      expect(seam.transaction!.getStore()).not.toBe(true);
      if (outcome === "unavailable") throw new Error("RawProviderTextSentinel");
      return provider({ ...f.charge, ...(outcome === "wrong-payment" ? { payment_intent: "pi_unrelated" } :
        outcome === "wrong-charge" ? { id: "ch_unrelated" } : outcome === "amount" ? { amount: 1999 } : outcome === "currency" ? { currency: "eur" } : { amount_refunded: null }) });
    });
    expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(2);
    expect(seam.invalidate).not.toHaveBeenCalled(); expect(seam.confirm).not.toHaveBeenCalled();
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: outcome === "unavailable" ? "provider_unavailable" : "provider_mismatch" });
    const logs = JSON.stringify(seam.log.mock.calls);
    for (const value of ["RawProviderTextSentinel", "pi_unrelated", "ch_unrelated"]) expect(logs).not.toContain(value);
    // A fresh delivery with authoritative money-held evidence can finish once.
    expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(4);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each(["failed", "canceled"].flatMap(status => ["RawProviderTextSentinel", "insufficient_funds"].map(reason => ({ status, reason }))))("alerts once for a tracked capture refund becoming %s without exposing provider text", async ({ status, reason }) => {
    const f = await fixture(); await f.settle();
    await f.db.pendingRefund.create({ data: { stripeRefundId: f.refund.id, paymentIntentId: f.paymentId,
      subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id, eventId: f.order.eventId } });
    f.refund.status = status;
    Reflect.set(f.refund, "failure_reason", reason);
    Reflect.set(f.refund, "metadata", { registrationId: "UnrelatedSubjectSentinel", token: "PrivateTokenSentinel" });
    for (const id of ["evt_alert", "evt_alert", "evt_alert_again"]) expect((await f.deliver("refund.updated", f.refund, `${id}_${f.paymentId}`)).status).toBe(200);
    expect(seam.error).toHaveBeenCalledExactlyOnceWith("Pending refund resolved: FAILED — manual reconciliation required", undefined, {
      code: "ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED", stripeEventId: `evt_alert_${f.paymentId}`, stripeRefundId: f.refund.id,
      subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id, eventId: f.order.eventId, failureReason: "refund_failed",
    });
    expect(JSON.stringify(seam.info.mock.calls)).not.toContain("ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED");
    const logs = JSON.stringify(seam.log.mock.calls);
    for (const value of ["RawProviderTextSentinel", "UnrelatedSubjectSentinel", "PrivateTokenSentinel", f.order.id, f.order.registrations[1].id, "PrivateSentinel"]) expect(logs).not.toContain(value);
    expect((await f.db.pendingRefund.findUniqueOrThrow({ where: { stripeRefundId: f.refund.id } })).status).toBe("FAILED");
    expect((await f.db.pendingRefund.findUniqueOrThrow({ where: { stripeRefundId: f.refund.id } })).lastError).toBe(reason === "insufficient_funds" ? reason : "refund_failed");
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
  });

  it.each([false, true])("only exact success cancels and exact failed/canceled restores with replay, group=%s", async group => {
    const f = await fixture(group);
    expect((await f.settle()).status).toBe(200);
    const live = group ? "GROUP_RESERVED" : "CONFIRMED";
    for (const terminal of ["failed", "canceled"]) {
      f.refund.id += "x"; f.refund.status = "pending";
      seam.invalidate.mockClear();
      expect((await f.deliver("charge.refunded", f.charge)).status).toBe(200);
      expect((await f.seats()).map(r => r.status)).toEqual([live, live]);
      expect(seam.invalidate).not.toHaveBeenCalled();
      f.refund.status = "succeeded";
      for (let replay = 0; replay < 3; replay++) expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).map(r => r.status)).toEqual(["CANCELLED", "CANCELLED"]);
      expect(seam.invalidate).toHaveBeenCalledTimes(1);
      f.refund.status = terminal; f.charge.refunded = false; f.charge.amount_refunded = 0;
      for (let replay = 0; replay < 3; replay++) expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).map(r => r.status)).toEqual([live, live]);
      expect(seam.invalidate).toHaveBeenCalledTimes(2);
      if (group) {
        expect(await f.db.groupSeat.count({ where: { registrationId: { in: f.order.registrations.map(r => r.id) }, revokedAt: { not: null } } })).toBe(0);
        expect((await f.db.groupOrder.findUniqueOrThrow({ where: { ticketOrderId: f.order.id } })).status).toBe("ACTIVE");
      }
    }
    expect(await f.transitions()).toHaveLength(8);
    expect(seam.transactions).toBeGreaterThan(0);
    expect(seam.create).not.toHaveBeenCalled();
  });

  it.each(["missing", "null", "pending", "unknown", "ambiguous"])("charge totals cannot authorize success with %s exact evidence", async outcome => {
    const f = await fixture(); await f.settle(); seam.invalidate.mockClear();
    seam.list.mockClear(); seam.refund.mockClear();
    if (outcome === "missing") seam.list.mockImplementation(() => provider({ data: [], has_more: false }));
    if (outcome === "null") {
      f.refund.status = "succeeded";
      seam.refund.mockImplementation(() => provider(null));
    }
    if (outcome === "unknown") f.refund.status = "unknown";
    if (outcome === "ambiguous") seam.list.mockImplementation(() => provider({ data: [f.refund, { ...f.refund, id: "re_other" }], has_more: false }));
    expect((await f.deliver("charge.refunded", f.charge)).status).toBe(200);
    expect((await f.seats()).map(r => r.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
    expect(seam.invalidate).not.toHaveBeenCalled();
    expect(seam.list).toHaveBeenCalledTimes(1);
    expect(seam.list).toHaveBeenCalledWith({ charge: f.charge.id, limit: 2 });
    expect(seam.refund.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it.each(["pending", "succeeded"])("uses exact %s status despite contradictory list status and charge totals", async status => {
    const f = await fixture(); await f.settle(); seam.invalidate.mockClear();
    seam.refund.mockClear();
    f.refund.status = status;
    f.charge.amount_refunded = status === "succeeded" ? 0 : 2000;
    f.charge.refunded = status !== "succeeded";
    seam.list.mockImplementation(() => provider({ data: [{ ...f.refund, status: status === "succeeded" ? "pending" : "succeeded" }], has_more: false }));
    expect((await f.deliver("charge.refunded", f.charge)).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(status === "succeeded" ? ["CANCELLED", "CANCELLED"] : ["CONFIRMED", "CONFIRMED"]);
    expect(seam.refund).toHaveBeenCalledExactlyOnceWith(f.refund.id);
    expect(seam.invalidate).toHaveBeenCalledTimes(status === "succeeded" ? 1 : 0);
  });

  it("does not create a half-owned capture on flag-on legacy redelivery", async () => {
    const f = await fixture(); vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false"); await f.settle();
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); await f.settle();
    expect(await f.db.auditLog.findUnique({ where: { id: `stripe-invoice-capture:${f.paymentId}` } })).toBeNull();
    f.refund.status = "succeeded";
    expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(r => r.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.review()).toBeNull();
  });

  it("returns safely for unrelated payment intents without invoice or refund provider calls", async () => {
    const f = await fixture();
    const unrelated = { ...f.refund, payment_intent: "pi_unrelated" };
    expect((await f.deliver("refund.updated", unrelated)).status).toBe(200);
    expect(seam.invoice).not.toHaveBeenCalled(); expect(seam.invoicePayments).not.toHaveBeenCalled();
    expect(seam.refund).not.toHaveBeenCalled(); expect(seam.list).not.toHaveBeenCalled(); expect(seam.charge).not.toHaveBeenCalled();
  });

  it("refreshes review reasons and resolves them without refunding drift", async () => {
    const f = await fixture(); await f.settle();
    f.refund.currency = "eur"; await f.deliver();
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "provider_mismatch" });
    const fullId = f.refund.id;
    f.refund.id += "partial"; f.refund.currency = "usd"; f.refund.amount = 1000; await f.deliver();
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "refund_requires_allocation" });
    f.refund.id = fullId; f.refund.amount = 2000; f.refund.status = "succeeded"; await f.deliver();
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "refund_requires_allocation" });
    expect((await f.seats()).every(r => r.status === "CANCELLED")).toBe(true);
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 0; await f.deliver();
    expect((await f.review())?.diff).toMatchObject({ disposition: "resolved" });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it("acknowledges unknown provider outcome without retry and keeps diagnostic sentinels private", async () => {
    const f = await fixture(); await f.settle();
    seam.refund.mockClear();
    seam.refund.mockRejectedValue(new Error("ProviderErrorSentinel private-sentinel@example.com"));
    const eventId = "evt_privacy";
    expect((await f.deliver("refund.updated", f.refund, eventId)).status).toBe(200);
    expect((await f.deliver("refund.updated", f.refund, eventId)).status).toBe(200);
    expect(seam.refund).toHaveBeenCalledTimes(1);
    expect((await f.seats()).every(r => r.status === "CONFIRMED")).toBe(true);
    const logs = JSON.stringify(seam.log.mock.calls);
    for (const sentinel of ["PrivateSentinel", "ProviderErrorSentinel", "private-sentinel@example.com"]) expect(logs).not.toContain(sentinel);
    expect(logs).toContain("PAY_INVOICE_CAPTURE"); expect(logs).toContain(eventId); expect(logs).toContain(f.paymentId); expect(logs).toContain(f.refund.id);
    expect(logs).toContain("provider_unavailable");
  });

  it.each(["amount", "currency"])("holds %s capture drift until clean invoice replay applies the exact refund and invalidates once", async field => {
    const f = await fixture(); await f.settle();
    if (field === "amount") f.invoice.amount_paid = 1999; else f.invoice.currency = "eur";
    await f.settle();
    f.refund.status = "succeeded";
    await f.deliver();
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review", reason: "capture_drift" });
    f.invoice.amount_paid = 2000; f.invoice.currency = "usd";
    seam.invalidate.mockClear();
    for (let replay = 0; replay < 3; replay++) await f.settle();
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect((await f.review())?.diff).toMatchObject({ disposition: "resolved" });
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
    expect(seam.create).not.toHaveBeenCalled();
  });

  it("does not lose the capture drift block when a later refund review reason changes", async () => {
    const f = await fixture(); await f.settle();
    f.invoice.currency = "eur"; await f.settle();
    f.refund.amount = 1000; await f.deliver();
    f.refund.amount = 2000; f.refund.status = "succeeded"; await f.deliver();
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review" });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it.each(["root", "transaction", "root-resolve", "transaction-resolve"])("keeps committed drift sticky across a stale %s review until a clean invoice review", async mode => {
    const f = await fixture(); await f.settle();
    await captureReview(seam.db!, f.paymentId, "provider_mismatch");
    let ready!: () => void, release!: () => void;
    const reached = new Promise<void>(resolve => { ready = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let paused = false;
    let attempts = 0;
    const pauseOnce = async () => { if (!paused) { paused = true; ready(); await gate; } };
    // Old code pauses after reading the non-drift value; atomic SQL pauses before its write.
    const delayed = (client: Prisma.TransactionClient): Prisma.TransactionClient => new Proxy(client, { get(target, key, receiver) {
      if (key === "$executeRaw") return async (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
        // Establish an old snapshot to force a real serialization conflict on the root path.
        await target.auditLog.findUnique({ where: { id: `invoice-capture-review:${f.paymentId}` } });
        await pauseOnce(); return target.$executeRaw(query, ...values);
      };
      if (key !== "auditLog") return Reflect.get(target, key, receiver);
      return new Proxy(target.auditLog, { get(audit, method, context) {
        if (method !== "findUnique") return Reflect.get(audit, method, context);
        return async (args: Prisma.AuditLogFindUniqueArgs) => {
          const result = await audit.findUnique(args);
          if (args.where.id === `invoice-capture-review:${f.paymentId}`) await pauseOnce();
          return result;
        };
      } });
    } });
    const root = new Proxy(f.db, { get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => target.$transaction(tx => {
        attempts++;
        expect(options).toMatchObject({ isolationLevel: "Serializable" });
        return seam.transaction!.run(true, () => work(delayed(tx)));
      }, options);
    } });
    const reason = mode.endsWith("resolve") ? null : "refund_requires_allocation";
    const stale = mode.startsWith("root") ? captureReview(root, f.paymentId, reason) :
      f.db.$transaction(tx => seam.transaction!.run(true, () => captureReviewInTransaction(delayed(tx), f.paymentId, reason)));
    try {
      await reached;
      f.invoice.currency = "eur";
      expect((await f.settle()).status).toBe(200);
      expect((await f.review())?.diff).toMatchObject({ captureDrift: true });
    } finally { release(); }
    await stale;
    expect(attempts).toBe(mode.startsWith("root") ? 2 : 0);
    expect((await f.review())?.diff).toMatchObject({ captureDrift: true, disposition: "manual_review" });
    f.refund.status = "succeeded";
    expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
    f.invoice.currency = "usd";
    expect((await f.settle()).status).toBe(200);
    expect((await f.review())?.diff).toEqual(mode.endsWith("resolve") ? { disposition: "resolved", captureDrift: false } :
      { disposition: "manual_review", reason: "refund_requires_allocation", captureDrift: false });
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await f.transitions()).toHaveLength(2);
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 0; await f.deliver();
    expect((await f.review())?.diff).toEqual({ disposition: "resolved", captureDrift: false });
  });

  it.each(["failed", "canceled"])("retains newer exact %s when delayed succeeded arrives and on replay", async terminal => {
    const f = await fixture(); await f.settle(); seam.invalidate.mockClear();
    let ready!: () => void, release!: () => void;
    const reached = new Promise<void>(resolve => { ready = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.refund.status = "succeeded";
    seam.refund.mockImplementationOnce(async () => {
      const observed = provider(f.refund);
      ready(); await gate; return observed;
    });
    const stale = f.deliver();
    let newer: unknown;
    try {
      await reached;
      f.refund.status = terminal;
      expect((await f.deliver()).status).toBe(200);
      newer = (await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).diff;
      expect(newer).toMatchObject({ status: terminal, applied: false });
    } finally { release(); }
    expect((await stale).status).toBe(200);
    // Fresh event IDs also cannot revive the same failed/canceled refund.
    for (const status of ["succeeded", "pending", terminal]) {
      f.refund.status = status;
      expect((await f.deliver()).status).toBe(200);
      expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).diff).toEqual(newer);
    }
    expect(await f.transitions()).toHaveLength(0);
    expect(seam.invalidate).not.toHaveBeenCalled();
  });

  it("persists ordered pending to succeeded once and refuses later pending regression", async () => {
    const f = await fixture(); await f.settle(); seam.invalidate.mockClear();
    expect((await f.deliver()).status).toBe(200);
    const marker = () => f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } });
    expect((await marker()).diff).toMatchObject({ status: "pending", applied: false });
    for (const status of ["succeeded", "succeeded", "pending", "requires_action"]) {
      f.refund.status = status;
      expect((await f.deliver()).status).toBe(200);
      expect((await marker()).diff).toMatchObject({ status: "succeeded", applied: true });
      expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    }
    expect(await f.transitions()).toHaveLength(2);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each(["failed", "canceled"])("retains exact %s observed during drift across later clean invoice review", async terminal => {
    const f = await fixture(); await f.settle();
    f.invoice.currency = "eur"; await f.settle();
    f.refund.status = terminal; f.charge.refunded = false; f.charge.amount_refunded = 0;
    expect((await f.deliver()).status).toBe(200);
    const marker = () => f.db.auditLog.findUnique({ where: { id: `invoice-capture-refund:${f.refund.id}` } });
    expect((await marker())?.diff).toMatchObject({ status: terminal, applied: false });
    expect((await f.review())?.diff).toMatchObject({ captureDrift: true });
    f.invoice.currency = "usd"; f.refund.status = "succeeded";
    expect((await f.settle()).status).toBe(200);
    expect((await marker())?.diff).toMatchObject({ status: terminal, applied: false });
    expect((await f.seats()).map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
    expect(await f.transitions()).toHaveLength(0);
  });

  it.each([1, 4])("bounds root review retries after %s real PostgreSQL serialization conflicts", async conflicts => {
    const f = await fixture(); await f.settle();
    let attempts = 0;
    const db = new Proxy(f.db, { get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => target.$transaction(async tx => {
        expect(options).toMatchObject({ isolationLevel: "Serializable" });
        attempts++;
        const injected = new Proxy(tx, { get(client, property, context) {
          if (property === "$executeRaw" && attempts <= conflicts) return () =>
            client.$executeRaw`DO $$ BEGIN RAISE EXCEPTION 'review conflict' USING ERRCODE = '40001'; END $$`;
          return Reflect.get(client, property, context);
        } });
        return seam.transaction!.run(true, () => work(injected));
      }, options);
    } });
    const result = captureReview(db, f.paymentId, "capture_drift");
    if (conflicts === 4) {
      await expect(result).rejects.toThrow();
      expect(await f.review()).toBeNull();
    } else {
      await result;
      expect((await f.review())?.diff).toEqual({ disposition: "manual_review", reason: "capture_drift", captureDrift: true });
    }
    expect(attempts).toBe(conflicts === 4 ? 4 : 2);
  });

  it("does not retry non-serialization review errors or write partial review state", async () => {
    const f = await fixture(); await f.settle();
    let attempts = 0;
    const db = new Proxy(f.db, { get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => target.$transaction(tx => {
        attempts++;
        const injected = new Proxy(tx, { get(client, property, context) {
          if (property === "$executeRaw") return () =>
            client.$executeRaw`DO $$ BEGIN RAISE EXCEPTION 'review constraint' USING ERRCODE = '23514'; END $$`;
          return Reflect.get(client, property, context);
        } });
        return seam.transaction!.run(true, () => work(injected));
      }, options);
    } });
    await expect(captureReview(db, f.paymentId, "capture_drift")).rejects.toMatchObject({ code: "P2010" });
    expect(attempts).toBe(1);
    expect(await f.review()).toBeNull();
  });

  it.each(["failed", "canceled"])("finishes deferred %s restoration once after a later clean invoice review", async terminal => {
    const f = await fixture(true); await f.settle();
    f.refund.status = "succeeded"; await f.deliver();
    f.invoice.currency = "eur"; await f.settle();
    f.refund.status = terminal; f.charge.refunded = false; f.charge.amount_refunded = 0;
    expect((await f.deliver()).status).toBe(200);
    const marker = () => f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${f.refund.id}` } });
    expect((await marker()).diff).toMatchObject({ status: terminal, applied: true });
    expect((await f.seats()).map(row => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect((await f.review())?.diff).toMatchObject({ captureDrift: true });
    f.invoice.currency = "usd"; seam.invalidate.mockClear();
    for (let replay = 0; replay < 3; replay++) expect((await f.settle()).status).toBe(200);
    expect((await marker()).diff).toMatchObject({ status: terminal, applied: false });
    expect((await f.seats()).map(row => row.status)).toEqual(["GROUP_RESERVED", "GROUP_RESERVED"]);
    expect(await f.transitions()).toHaveLength(4);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each(["CHECKED_IN", "DISPUTED", "CANCELLED"] as const)("preserves protected %s seats and restores only its own cancellation", async status => {
    const f = await fixture(); await f.settle();
    await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { status } });
    f.refund.status = "succeeded"; await f.deliver();
    expect((await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[0].id } })).status).toBe(status);
    f.refund.status = "failed"; f.charge.refunded = false; f.charge.amount_refunded = 0; await f.deliver();
    expect((await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[0].id } })).status).toBe(status);
    expect((await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[1].id } })).status).toBe("CONFIRMED");
    expect(await f.transitions()).toHaveLength(2);
  });

  it("resolves tracked refunds through the existing organizer activity without cancelling live seats", async () => {
    const f = await fixture(); await f.settle();
    await f.db.pendingRefund.create({ data: { stripeRefundId: f.refund.id, paymentIntentId: f.paymentId,
      subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id, eventId: f.order.eventId } });
    f.refund.status = "succeeded";
    for (let replay = 0; replay < 2; replay++) await f.deliver();
    expect((await f.db.pendingRefund.findUniqueOrThrow({ where: { stripeRefundId: f.refund.id } })).status).toBe("SUCCEEDED");
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    const activities = await f.db.domainEvent.findMany({ where: { eventId: f.order.eventId } });
    expect(activities).toHaveLength(1);
    expect(activities[0].payload).toMatchObject({ refundStatus: "succeeded" });
    expect(await f.transitions()).toHaveLength(0);
  });

  it("does not invalidate again on identical-event replay", async () => {
    const f = await fixture(); await f.settle(); seam.invalidate.mockClear();
    f.refund.status = "succeeded";
    for (let replay = 0; replay < 3; replay++) expect((await f.deliver("refund.updated", f.refund, "evt_identical")).status).toBe(200);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect(await f.transitions()).toHaveLength(2);
    expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each(["refund.updated", "invoice.paid"])("rolls back all seats and state on audit failure and logs classification without error serialization", async type => {
    const f = await fixture(true);
    seam.list.mockImplementationOnce(() => provider({ data: [], has_more: false }));
    await f.settle(); seam.invalidate.mockClear();
    f.refund.status = "succeeded"; seam.failAudit = true;
    expect((await f.deliver(type, type === "invoice.paid" ? f.invoice : f.refund)).status).toBe(500);
    expect((await f.seats()).every(row => row.status === "GROUP_RESERVED")).toBe(true);
    expect(await f.transitions()).toHaveLength(0);
    expect(await f.db.auditLog.findUnique({ where: { id: `invoice-capture-refund:${f.refund.id}` } })).toBeNull();
    expect(seam.invalidate).not.toHaveBeenCalled();
    expect(JSON.stringify(seam.log.mock.calls)).not.toContain("TransactionErrorSentinel");
    expect(JSON.stringify(seam.log.mock.calls)).toContain("application_failed");
    expect(JSON.stringify(seam.error.mock.calls)).toContain("PrismaClientKnownRequestError");
    expect(JSON.stringify(seam.error.mock.calls)).toContain("P2003");
    for (const secret of ["private-sentinel@example.com", "PrivateStackSentinel", '"stack"', '"message"']) expect(JSON.stringify(seam.log.mock.calls)).not.toContain(secret);
    seam.failAudit = false;
    expect((await f.deliver()).status).toBe(200);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
  });

  it.each(["owner", "order", "payment", "charge"])("fails closed on mismatched %s ownership", async kind => {
    const f = await fixture(); await f.settle();
    if (kind === "owner") await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.paymentId}` }, data: { entityId: "pi_other" } });
    if (kind === "order") await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { amountCents: 1999 } });
    if (kind === "payment") seam.refund.mockImplementation(() => provider({ ...f.refund, payment_intent: "pi_other" }));
    if (kind === "charge") f.refund.charge = "ch_other";
    f.refund.status = "succeeded"; await f.deliver();
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
    expect((await f.review())?.diff).toMatchObject({ disposition: "manual_review" });
    expect(await f.transitions()).toHaveLength(0);
  });

  it("handles expanded Stripe IDs and concurrent redelivery without duplicate transitions", async () => {
    const f = await fixture();
    Reflect.set(f.invoice.payments.data[0].payment, "payment_intent", { id: f.paymentId });
    Reflect.set(f.intent, "latest_charge", { id: f.charge.id });
    await f.settle();
    Reflect.set(f.refund, "payment_intent", { id: f.paymentId }); Reflect.set(f.refund, "charge", { id: f.charge.id });
    f.refund.status = "succeeded"; seam.invalidate.mockClear();
    let release!: () => void, reads = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    seam.refund.mockImplementation(async () => {
      const exact = provider(f.refund);
      if (++reads === 2) release();
      await gate;
      return exact;
    });
    const responses = await Promise.all([f.deliver(), f.deliver()]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect(await f.transitions()).toHaveLength(2); expect(seam.invalidate).toHaveBeenCalledTimes(1);
  });
}, { runChild: createSetsidPostgresRunner() });
