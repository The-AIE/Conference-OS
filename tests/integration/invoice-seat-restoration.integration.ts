/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, waitForPostgresCondition } from "../helpers/postgres-harness";
vi.mock("@/lib/db", () => ({ get prisma(): never { throw new Error("Root store forbidden"); } }));
vi.mock("@/lib/stripe", () => ({ get stripe(): never { throw new Error("Root reader forbidden"); } }));
import { createPrismaPaymentStateStore } from "@/lib/registration-payment-state";
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";
import { createInvoiceRefundStore } from "@/lib/payments/invoice-refund-store";
import { createClosedInventoryRefundStore } from "../helpers/closed-inventory-restoration";
import { recordCapture, type InvoiceCapture } from "@/lib/payments/invoice-capture-evidence";
import type { RefundObservation } from "@/lib/payments/invoice-refund-outcome";

import { recordRestorationReview, writeRestorationReview } from "@/lib/payments/invoice-seat-restoration";

const inside = new AsyncLocalStorage<boolean>();
describeWithPostgres("transactional invoice seat restoration (#665 unit 3)", getDb => {
  beforeEach(() => vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"));
  afterEach(() => vi.unstubAllEnvs());
  async function fixture(group = false, quantity = 1) {
    const db = getDb().client;
    const event = await db.event.create({ data: { slug: randomUUID(), name: "Restoration proof", startDate: new Date(), endDate: new Date(),
      totalCapacity: quantity, ticketTypes: { create: { name: "General", price: 1000, quantity } } }, include: { ticketTypes: true } });
    const ticket = event.ticketTypes[0];
    const order = await db.ticketOrder.create({ data: { eventId: event.id, requestKey: randomUUID(), amountCents: quantity * 1000,
      paymentStatus: "PAID", dueAt: new Date(), purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "private@example.com",
      billingCompany: "Test", billingContactName: "Test", billingEmail: "private@example.com", billingAddress: "PrivateAddress",
      invoice: { create: { number: randomUUID(), amountCents: quantity * 1000, dueAt: new Date(), status: "PAID" } },
      registrations: { create: Array.from({ length: quantity }, () => ({ eventId: event.id, ticketTypeId: ticket.id,
        firstName: "Test", lastName: "Buyer", email: "private@example.com", status: "CANCELLED" as const, paidAmountCents: 1000 })) },
    }, include: { invoice: true, registrations: true } });
    const capture: InvoiceCapture = { invoiceId: `in_${order.id}`, paymentId: `pi_${order.id}`, chargeId: `ch_${order.id}`,
      ticketInvoiceId: order.invoice!.id, orderId: order.id, eventId: event.id, amountCents: quantity * 1000, currency: "usd", capturedAt: 1700000000 };
    await db.ticketOrder.update({ where: { id: order.id }, data: { stripeInvoiceId: capture.invoiceId } });
    await db.registration.updateMany({ where: { ticketOrderId: order.id }, data: { stripePaymentId: capture.paymentId } });
    await db.$transaction(tx => recordCapture(tx, capture));
    const revokedAt = new Date("2026-01-01T00:00:00Z");
    const groupOrder = group ? await db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, ticketTypeId: ticket.id,
      ticketOrderId: order.id, purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "private@example.com",
      quantity, unitPriceCents: 1000, amountCents: capture.amountCents, paymentMethod: "STRIPE", paymentStatus: "PAID", status: "CANCELLED",
      stripePaymentId: capture.paymentId, claimExpiresAt: new Date("2099-01-01"),
      seats: { create: order.registrations.map(row => ({ registrationId: row.id, revokedAt })) } } }) : null;
    const a: RefundObservation = { id: `re_A${order.id}`, amount: capture.amountCents, currency: "usd", status: "succeeded",
      payment_intent: capture.paymentId, charge: capture.chargeId };
    const b = { ...a, id: `re_B${order.id}` };
    const cancellations = await Promise.all(order.registrations.map(row => db.auditLog.create({ data: {
      actorType: "SYSTEM", actorId: "stripe", action: "registration.external_refund", entityType: "Registration", entityId: row.id,
      diff: { captureId: capture.paymentId, stripePaymentId: capture.paymentId, eventId: event.id, stripeRefundId: a.id,
        previousStatus: group ? "GROUP_RESERVED" : "CONFIRMED", status: "CANCELLED",
        ...(group ? { groupSeatRevokedAt: revokedAt.toISOString(), groupOrderWasActive: true } : {}) },
    } })));
    const calls: string[] = [];
    const historyResults: { rows: number; bytes: number }[] = [];
    let fault = "", conflicts = 0, attempts = 0;
    let afterHistory: (() => Promise<void>) | null = null;
    const client = new Proxy(db, { get(target, key, receiver) {
      if (key !== "$transaction") {
        if (inside.getStore()) throw new Error("Root query in transaction");
        return Reflect.get(target, key, receiver);
      }
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        expect(options).toMatchObject({ isolationLevel: "Serializable" }); attempts++;
        return target.$transaction(tx => inside.run(true, async () => {
          const result = await work(new Proxy(tx, { get(inner, model, context) {
            const delegate = Reflect.get(inner, model, context);
            if (model === "$queryRaw") return (...args: unknown[]) => {
              const sql = String(args[0]);
              for (const table of ["Event", "TicketType", "GroupSeat", "GroupOrder", "DiscountCode"]) {
                if (sql.includes(`FROM "${table}"`)) calls.push(`lock.${table}`);
              }
              const result = delegate.apply(inner, args);
              if (sql.includes('FROM "AuditLog"')) calls.push("auditLog.findRaw");
              if (!sql.includes("DISTINCT ON")) return result;
              return result.then(async (value: unknown[]) => {
                historyResults.push({ rows: value.length, bytes: JSON.stringify(value).length });
                if (afterHistory) { const hook = afterHistory; afterHistory = null; await hook(); }
                return value;
              });
            };
            if (typeof model !== "string" || !["auditLog", "registration", "groupSeat", "groupOrder"].includes(model)) return delegate;
            return new Proxy(delegate, { get(d, method, r) {
              const fn = Reflect.get(d, method, r);
              if (typeof fn !== "function") return fn;
              return (...args: unknown[]) => {
                calls.push(`${model}.${String(method)}`);
                if ((fault === "review" && model === "auditLog" && method === "upsert" &&
                  (args[0] as {create: {action: string}}).create.action === "invoice.refund_restoration_review") || fault === `${model}.${String(method)}` || (fault === "claim" && model === "auditLog" && method === "create" &&
                  (args[0] as {data: {action: string}}).data.action === "invoice.refund_restoration")) throw new Error("PrivateAddress private@example.com");
                const result = fn.apply(d, args);
                if (model === "auditLog" && method === "findMany" &&
                  (args[0] as {where: {entityType: string}}).where.entityType === "Registration") {
                  return result.then(async (value: unknown[]) => {
                    historyResults.push({ rows: value.length, bytes: JSON.stringify(value).length });
                    if (afterHistory) { const hook = afterHistory; afterHistory = null; await hook(); }
                    return value;
                  });
                }
                return result;
              };
            } });
          } }));
          if (conflicts-- > 0) throw Object.assign(new Error("serialization"), { code: "P2034" });
          return result;
        }), options);
      };
    } }) as PrismaClient;
    const store = createInvoiceRefundStore(client);
    const closed = (ids: readonly string[]) => createClosedInventoryRefundStore(client, () => ids);
    const discovered = new Set<string>();
    const apply = (refund = a, eventId = `evt_${randomUUID().replaceAll("-", "")}`) => {
      discovered.add(refund.id);
      return closed([...discovered]).apply(capture, refund, eventId);
    };
    const rows = (action: string) => db.auditLog.findMany({ where: { action, entityId: capture.ticketInvoiceId }, orderBy: { id: "asc" } });
    const seats = () => db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: "asc" } });
    const snapshot = async () => JSON.stringify({ seats: await seats(), group: groupOrder && await db.groupOrder.findUnique({ where: { id: groupOrder.id }, include: { seats: true } }) });
    const seed = async () => { await apply(); a.status = "failed"; };
    return { db, client, event, ticket, order, capture, a, b, groupOrder, cancellations, store, closed, apply, rows, seats, snapshot, seed, calls, historyResults,
      fault: (v: string) => { fault = v; }, conflicts: (v: number) => { conflicts = v; }, attempts: () => attempts, afterHistory: (hook: () => Promise<void>) => { afterHistory = hook; } };
  }
  async function organizerCancel(f: Awaited<ReturnType<typeof fixture>>) {
    await f.db.groupOrder.update({ where: { id: f.groupOrder!.id }, data: { status: "CANCELLED" } });
    await f.db.auditLog.create({ data: { actorType: "HUMAN", actorId: "test", action: "registration.cancel",
      entityType: "Registration", entityId: f.order.registrations[0].id, diff: { previousStatus: "CANCELLED", status: "CANCELLED", groupOrderWasActive: false } } });
  }
  it.each(["confirmed partial", "foreign inventory", "missing identity"])("creates no restoration task for %s", async mode => {
    const f = await fixture(); f.a.status = "failed";
    if (mode === "confirmed partial") {
      f.a.amount = 500;
      await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: "CONFIRMED" } });
    }
    if (mode === "foreign inventory") await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: "pi_other" } });
    if (mode === "missing identity") {
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false");
      await f.store.apply(f.capture, f.a, `evt_noTask${f.order.id}`);
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
      await f.db.$transaction(tx => recordRestorationReview(tx, f.capture, null, f.a));
    } else {
      await f.store.apply(f.capture, f.a, `evt_noTask${f.order.id}`);
      expect(await f.rows("invoice.refund_outcome")).toHaveLength(1);
      expect(await f.rows("invoice.refund_delivery")).toHaveLength(1);
    }
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(1);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(0);
  });
  it.each(["inventory", "seats", "cancellationEvidence", "refundStates", "disputeVetoIds"])("rejects a review missing required %s evidence", async field => {
    const f = await fixture();
    const exact = { ...f.capture, refundId: f.a.id, refundAmountCents: f.a.amount, status: "failed" as const, revision: 1, lastError: "refund_failed" as const };
    const evidence = { inventory: "unproven" as const, seats: [{ id: f.order.registrations[0].id, status: "CANCELLED" }],
      cancellationEvidence: f.cancellations, refundStates: [exact], disputeVetoIds: [] };
    delete (evidence as Record<string, unknown>)[field];
    await expect(f.db.$transaction(tx => writeRestorationReview(tx, exact, `invoice-refund-state:${f.a.id}:1`, "restoration_evidence", evidence))).rejects.toThrow();
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(0);
  });
  it("reads complete evidence once per exact actionable outcome and bounds repeated deliveries", async () => {
    const f = await fixture(false, 50); f.a.status = "failed"; f.b.status = "canceled";
    const eventId = `evt_bounded${f.order.id}`;
    f.calls.length = 0; await f.store.apply(f.capture, f.a, eventId);
    expect(f.calls.filter(c => c === "registration.findMany")).toHaveLength(1);
    expect(f.calls.filter(c => c === "auditLog.findMany")).toHaveLength(2);
    expect(f.calls.filter(c => c === "auditLog.findRaw")).toHaveLength(2);
    expect(f.historyResults).toHaveLength(1);
    const reviews = await f.rows("invoice.refund_restoration_review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0].diff).toMatchObject({ ...f.capture, outcomeId: `invoice-refund-state:${f.a.id}:1`,
      inventory: "unproven", seats: expect.arrayContaining([{ id: f.order.registrations[0].id, status: "CANCELLED" }]),
      disputeVetoIds: [], disposition: "manual_review", cancellationEvidence: expect.any(Array), refundStates: expect.any(Array) });
    f.calls.length = 0; f.historyResults.length = 0;
    await f.store.apply(f.capture, f.a, eventId); await f.store.apply(f.capture, f.a, `evt_repeat${f.order.id}`);
    expect(f.calls.filter(c => c === "registration.findMany")).toHaveLength(0);
    expect(f.calls.filter(c => c === "auditLog.findRaw")).toHaveLength(0);
    expect(f.calls.filter(c => c === "auditLog.findMany")).toHaveLength(1);
    expect(f.historyResults).toHaveLength(0);
    expect(await f.rows("invoice.refund_restoration_review")).toEqual(reviews);
    await f.store.apply(f.capture, f.b, `evt_sibling${f.order.id}`);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(2);
    expect(f.historyResults).toHaveLength(1);
  });
  it("reviews a pre-outcome legacy delivery using its exact state revision", async () => {
    const f = await fixture(); f.a.status = "failed";
    const eventId = `evt_legacy${f.order.id}`;
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false");
    await f.store.apply(f.capture, f.a, eventId);
    await f.db.auditLog.deleteMany({ where: { action: "invoice.refund_outcome", entityId: f.capture.ticketInvoiceId } });
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
    await f.store.apply(f.capture, f.a, eventId); await f.store.apply(f.capture, f.a, eventId);
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(0);
    expect(await f.rows("invoice.refund_delivery")).toHaveLength(1);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({ outcomeId: `invoice-refund-state:${f.a.id}:1`, revision: 1, inventory: "unproven" });
    expect((await f.seats())[0].status).toBe("CANCELLED");
  });
  it("retains the authoritative observation when review persistence needs a retry", async () => {
    const f = await fixture(); f.a.status = "failed";
    const eventId = `evt_reviewRetry${f.order.id}`; f.fault("review");
    await expect(f.store.apply(f.capture, f.a, eventId)).rejects.toThrow();
    const outcomes = await f.rows("invoice.refund_outcome"); expect(outcomes).toHaveLength(1);
    expect(await f.rows("invoice.refund_delivery")).toHaveLength(1);
    f.fault(""); await f.store.apply(f.capture, f.a, eventId);
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
    expect((await f.seats())[0].status).toBe("CANCELLED");
  });
  it.each(["legacy outcome", "malformed restoration", "malformed state", "total mismatch", "veto evidence"])("commits the immutable observation before reviewing %s", async fault => {
    const f = await fixture(); await f.seed();
    const id = `invoice-refund-state:${f.a.id}:2`, eventId = `evt_durable${f.order.id}`;
    if (fault === "legacy outcome") await f.db.auditLog.deleteMany({ where: { action: "invoice.refund_outcome", entityId: f.capture.ticketInvoiceId } });
    const before = await f.snapshot();
    let sawCommitted = false;
    // An independent transaction sees the committed observation before review persistence.
    const client = new Proxy(f.db, { get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        const result = await target.$transaction(work, options);
        if (await target.auditLog.count({ where: { id } }) && !(await f.rows("invoice.refund_restoration_review")).length) {
          sawCommitted = true;
          const action = fault === "malformed state" ? "invoice.refund_state" : fault === "veto evidence" ? "invoice.refund_dispute_veto" : fault === "total mismatch" ? "invoice.refund_total" : "invoice.refund_restoration";
          const evidenceId = action === "invoice.refund_state" ? `invoice-refund-state:${f.a.id}` : action === "invoice.refund_total" ? `invoice-refund-total:${f.capture.paymentId}` : action === "invoice.refund_restoration" ? `invoice-refund-restoration:${id}` : `${action}:${f.order.id}`;
          await target.auditLog.upsert({ where: { id: evidenceId }, update: { diff: { malformed: true } }, create: {
            id: evidenceId, actorType: "SYSTEM", actorId: "test", action, entityType: "TicketInvoice", entityId: f.capture.ticketInvoiceId, diff: { malformed: true } } });
        }
        return result;
      };
    } }) as PrismaClient;
    const store = createInvoiceRefundStore(client);
    await store.apply(f.capture, f.a, eventId); await store.apply(f.capture, f.a, eventId);
    expect(await f.snapshot()).toBe(before);
    expect(await f.db.auditLog.count({ where: { id } })).toBe(1);
    expect(await f.db.auditLog.count({ where: { id: `invoice-refund-delivery:${eventId}:${f.a.id}` } })).toBe(1);
    expect(sawCommitted).toBe(true);
    const reviews = await f.rows("invoice.refund_restoration_review"); expect(reviews).toHaveLength(1);
    expect(reviews[0].diff).toMatchObject({ ...f.capture, outcomeId: id, status: "failed", revision: 2,
      inventory: "unproven", disposition: "manual_review", reason: "restoration_evidence", seats: [{ id: f.order.registrations[0].id, status: "CANCELLED" }],
      disputeVetoIds: fault === "veto evidence" ? [`invoice.refund_dispute_veto:${f.order.id}`] : [] });
  });
  it("keeps CHECKED_IN predecessors manual-only even for a closed inventory", async () => {
    const f = await fixture();
    await f.db.auditLog.update({ where: { id: f.cancellations[0].id }, data: {
      diff: { ...(f.cancellations[0].diff as Prisma.JsonObject), previousStatus: "CHECKED_IN" },
    } });
    await f.seed(); const before = await f.snapshot(); await f.apply();
    expect(await f.snapshot()).toBe(before);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({
      ...f.capture, refundId: f.a.id, status: "failed", revision: 2, reason: "restoration_evidence", disposition: "manual_review",
      outcomeId: `invoice-refund-state:${f.a.id}:2`, registrationIds: [f.order.registrations[0].id],
    });
  });
  it("fences a sold-out outcome permanently when capacity returns and the event replays", async () => {
    const f = await fixture(); await f.seed();
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } });
    const eventId = `evt_fenced${f.order.id}`; await f.apply(f.a, eventId);
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 1 } });
    const before = await f.snapshot(); await f.apply(f.a, eventId); await f.apply();
    expect(await f.snapshot()).toBe(before);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
  });
  it("never reactivates a refund-cancelled PAID group after organizer cancellation", async () => {
    const f = await fixture(true); await f.seed();
    await organizerCancel(f);
    const before = await f.snapshot(); await f.apply();
    expect(await f.snapshot()).toBe(before);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({
      ...f.capture, refundId: f.a.id, revision: 2, disposition: "manual_review", registrationIds: [f.order.registrations[0].id],
    });
  });
  it.each(["missing outcome", "malformed claim", "ownership mismatch"])("commits a valid failed observation despite %s restoration evidence", async fault => {
    const f = await fixture(); await f.seed();
    const outcomeId = `invoice-refund-state:${f.a.id}:2`;
    if (fault === "missing outcome") await f.db.auditLog.delete({ where: { id: `invoice-refund-state:${f.a.id}:1` } });
    else if (fault === "ownership mismatch") await f.db.auditLog.update({ where: { id: `invoice-refund-cancellation:${f.cancellations[0].id}` }, data: { diff: { ...f.capture, orderId: "foreign" } } });
    else await f.db.auditLog.create({ data: { id: fault === "malformed claim" ? `invoice-refund-restoration:${outcomeId}` : `invoice-refund-cancellation:${f.cancellations[0].id}`,
      actorType: "SYSTEM", actorId: "test", action: fault === "malformed claim" ? "invoice.refund_restoration" : "invoice.refund_cancellation",
      entityType: "TicketInvoice", entityId: f.capture.ticketInvoiceId, diff: { ...f.capture, orderId: "foreign" } } });
    const eventId = `evt_evidence${f.order.id}`;
    await f.db.pendingRefund.create({ data: { stripeRefundId: f.a.id, paymentIntentId: f.capture.paymentId, eventId: f.event.id,
      subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id } });
    const before = await f.snapshot();
    await expect(f.store.apply(f.capture, f.a, eventId)).resolves.toMatchObject({ applied: true, transitions: [] });
    await expect(f.store.apply(f.capture, f.a, eventId)).resolves.toMatchObject({ applied: false, transitions: [] });
    expect(await f.snapshot()).toBe(before);
    expect(await f.db.auditLog.count({ where: { id: outcomeId, action: "invoice.refund_outcome" } })).toBe(1);
    expect(await f.db.auditLog.count({ where: { id: `invoice-refund-delivery:${eventId}:${f.a.id}` } })).toBe(1);
    expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: f.a.id } })).toMatchObject({ status: "FAILED", lastError: "refund_failed" });
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({ ...f.capture, outcomeId,
      refundId: f.a.id, refundAmountCents: f.a.amount, status: "failed", revision: 2, reason: "restoration_evidence", disposition: "manual_review" });
  });
  it.each(["different payment", "different event", "object status"])("latest-history supersession blocks %s without filtering it away", async change => {
    const f = await fixture(); await f.seed();
    await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "test", action: "registration.cancel", entityType: "Registration",
      entityId: f.order.registrations[0].id, diff: { stripePaymentId: change === "different payment" ? "pi_other" : f.capture.paymentId,
        eventId: change === "different event" ? "other" : f.event.id, status: change === "object status" ? { from: "CANCELLED", to: "CANCELLED" } : "CANCELLED" } } });
    const before = await f.snapshot(); await f.apply();
    expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
  });
  it("retains complete reviews for two outcomes and resolves them only after a new closed-inventory resolution", async () => {
    const f = await fixture(); await f.seed(); f.b.status = "failed";
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } });
    await f.apply(); await f.apply(f.b);
    const reviews = await f.rows("invoice.refund_restoration_review"); expect(reviews).toHaveLength(2);
    expect(reviews.map(row => (row.diff as Prisma.JsonObject).refundId).sort()).toEqual([f.a.id, f.b.id]);
    for (const row of reviews) expect(row.diff).toMatchObject({ ...f.capture, disposition: "manual_review", reason: "restoration_capacity",
      registrationIds: [f.order.registrations[0].id], cancellationEvidence: expect.any(Array), refundStates: expect.any(Array) });
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 1 } });
    await f.apply(); await f.apply(f.b); expect((await f.seats())[0].status).toBe("CANCELLED");
    const resolution = { ...f.a, id: `re_C${f.order.id}` }; await f.apply(resolution);
    expect((await f.seats())[0].status).toBe("CONFIRMED");
    const resolved = await f.rows("invoice.refund_restoration_review");
    expect(resolved.map(row => row.diff)).toEqual(reviews.map(row => ({ ...(row.diff as Prisma.JsonObject),
      disposition: "resolved", resolvedByOutcomeId: `invoice-refund-state:${resolution.id}:1` })));
    await f.store.apply(f.capture, resolution, `evt_resolved${f.order.id}`);
    expect(await f.rows("invoice.refund_restoration_review")).toEqual(resolved);
  });
  it.each(["invoice", "legacy"].flatMap(mode => ["valid", "organizer cancellation", "superseding audit"].map(guard => ({ mode, guard }))))(
    "shares latest-history and group-seat restoration parity for $mode with $guard", async ({ mode, guard }) => {
      const f = await fixture(true); await f.seed();
      if (guard === "organizer cancellation") await organizerCancel(f);
      if (guard === "superseding audit") await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "test",
        action: "registration.cancel", entityType: "Registration", entityId: f.order.registrations[0].id,
        diff: { eventId: "different", stripePaymentId: "pi_other", status: { old: "CANCELLED", new: "CANCELLED" } } } });
      const before = await f.snapshot();
      if (mode === "invoice") await f.apply();
      else await createPrismaPaymentStateStore(f.client).applyTransition({ id: f.order.registrations[0].id, status: "GROUP_RESERVED",
        audit: { action: "registration.refund_failed", entityId: f.order.registrations[0].id,
          diff: { restoresAuditId: f.cancellations[0].id, previousStatus: "CANCELLED", status: "GROUP_RESERVED" } } });
      if (guard === "valid") {
        expect((await f.seats())[0].status).toBe("GROUP_RESERVED");
        expect(await f.db.groupOrder.findUnique({ where: { id: f.groupOrder!.id }, include: { seats: true } }))
          .toMatchObject({ status: "ACTIVE", seats: [{ revokedAt: null }] });
      } else expect(await f.snapshot()).toBe(before);
    });
  it.each([false, true])("restores owned individual/group=%s seats and claims the exact revision once", async group => {
    const f = await fixture(group, 2); await f.seed();
    const outcomes = await f.rows("invoice.refund_outcome");
    expect(await f.rows("invoice.refund_cancellation")).toHaveLength(2);
    await f.apply();
    expect((await f.seats()).map(r => r.status)).toEqual([group ? "GROUP_RESERVED" : "CONFIRMED", group ? "GROUP_RESERVED" : "CONFIRMED"]);
    const claims = await f.rows("invoice.refund_restoration"); expect(claims).toHaveLength(1);
    expect(claims[0].diff).toMatchObject({ revision: 2, status: "failed", seatEffect: "restored", registrationIds: expect.any(Array) });
    expect((claims[0].diff as {registrationIds: string[]}).registrationIds.sort()).toEqual(f.order.registrations.map(r => r.id).sort());
    expect((await f.rows("invoice.refund_outcome"))[0]).toEqual(outcomes[0]);
    if (group) expect(await f.db.groupOrder.findUnique({ where: { id: f.groupOrder!.id }, include: { seats: true } }))
      .toMatchObject({ status: "ACTIVE", seats: [{ revokedAt: null }, { revokedAt: null }] });
    const after = await f.snapshot(); await Promise.all([f.apply(), f.apply()]);
    await f.apply({ ...f.a, status: "succeeded" });
    expect(await f.rows("invoice.refund_restoration")).toEqual(claims); expect(await f.snapshot()).toBe(after);
  });
  it.each(["forward", "inverse"])("adopts overlapping partial cancellation ownership in %s order", async order => {
    const f = await fixture(true, 2); f.a.amount = f.b.amount = 1000;
    const [first, last] = order === "forward" ? [f.a, f.b] : [f.b, f.a];
    await f.apply(first); await f.apply(last);
    first.status = "failed"; await f.apply(first);
    expect((await f.seats()).every(r => r.status === "CANCELLED")).toBe(true);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    last.status = "canceled"; await f.apply(last);
    expect((await f.seats()).every(r => r.status === "GROUP_RESERVED")).toBe(true);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(1);
    await f.apply({ ...first, status: "succeeded" });
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ succeededCents: 0 });
  });
  it.each([false, true].flatMap(group => ["ticket", "event", "expired", "discount", ...(group ? ["revoked", "claimed"] : [])].map(guard => ({group, guard}))))(
    "keeps group=$group seats cancelled when $guard changes", async ({group, guard}) => {
      const f = await fixture(group); await f.seed();
      if (["ticket", "event"].includes(guard)) {
        const otherTicket = guard === "event" ? await f.db.ticketType.create({ data: { eventId: f.event.id, name: "Other", price: 1000, quantity: 2 } }) : f.ticket;
        await f.db.registration.create({ data: { eventId: f.event.id, ticketTypeId: otherTicket.id, firstName: "Other", lastName: "Buyer", email: "other@example.com", status: "CONFIRMED" } });
      }
      if (["expired", "discount"].includes(guard)) {
        const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), maxUses: 1,
          expiresAt: guard === "expired" ? new Date("2020-01-01") : null } });
        await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id } });
        if (guard === "discount") {
          await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 2 } });
          await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 2 } });
          await f.db.registration.create({ data: { eventId: f.event.id, ticketTypeId: f.ticket.id, discountCodeId: discount.id,
            firstName: "Other", lastName: "Buyer", email: "other@example.com", status: "CONFIRMED" } });
        }
      }
      if (guard === "revoked" || guard === "claimed") await f.db.groupSeat.updateMany({ where: { groupOrderId: f.groupOrder!.id },
        data: guard === "revoked" ? { revokedAt: new Date() } : { claimedAt: new Date() } });
      const before = await f.snapshot(); await f.apply(); await f.apply();
      expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
      const reviews = await f.rows("invoice.refund_restoration_review"); expect(reviews).toHaveLength(1);
      const state = { ...f.capture, refundId: f.a.id, refundAmountCents: f.a.amount, status: "failed", revision: 2, lastError: "refund_failed" };
      expect(reviews[0].diff).toEqual({ ...state, outcomeId: `invoice-refund-state:${f.a.id}:2`, reason: "restoration_capacity", disposition: "manual_review",
        inventory: "closed", seats: f.order.registrations.map(row => ({ id: row.id, status: "CANCELLED" })), disputeVetoIds: [], registrationIds: f.order.registrations.map(row => row.id), refundStates: [state],
        cancellationEvidence: f.cancellations.map(({ id, action, entityId, diff }) => ({ id, action, entityId, diff })) });
    });
  async function discountLockProbe(f: Awaited<ReturnType<typeof fixture>>, discountId: string, start: Date,
    probe: () => Promise<void>, settled = vi.fn()) {
    let locked!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const blocker = f.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "DiscountCode" WHERE "id" = ${discountId} FOR UPDATE`;
      locked(); await resume;
    });
    const blockerSettled = blocker.then(() => settled("blocker"), () => settled("blocker"));
    let work: ReturnType<typeof f.apply> | undefined;
    let workSettled: Promise<unknown> | undefined;
    try {
      await Promise.race([ready, blocker]);
      vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(start);
      work = f.apply();
      workSettled = work.then(() => settled("work"), () => settled("work"));
      await probe();
      release(); await blocker; await work;
    } finally {
      // Cleanup must not replace the original probe failure, even if either transaction fails.
      vi.useRealTimers(); release();
      await Promise.allSettled([blocker, work, blockerSettled, workSettled]);
    }
  }
  it("cleans up fake timers and both transactions after a lock-probe timeout while preserving the probe error", async () => {
    const f = await fixture(); await f.seed();
    const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID() } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id } });
    const settled = vi.fn();
    try {
      await expect(discountLockProbe(f, discount.id, new Date("2026-12-15"), () =>
        waitForPostgresCondition("forced lock probe", async () => false, { timeoutMs: 25 }), settled))
        .rejects.toThrow("PostgreSQL observation timed out after 25ms: forced lock probe");
      expect(vi.isFakeTimers()).toBe(false);
      expect(settled.mock.calls.map(([name]) => name).sort()).toEqual(["blocker", "work"]);
      const [active] = await f.db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL`;
      expect(Number(active.count)).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it.each([true, false])("checks discount expiry after a real lock wait; expires=%s", async expires => {
    const f = await fixture(true); await f.seed();
    const start = new Date("2026-12-15T12:00:00Z");
    const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(),
      expiresAt: new Date(start.getTime() + (expires ? 1000 : 60_000)) } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id } });
    const before = await f.snapshot();
    await discountLockProbe(f, discount.id, start, async () => {
      await waitForPostgresCondition("restoration waits on discount row", async () => {
        const [row] = await f.db.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE '%FROM "DiscountCode"%FOR UPDATE%') AS waiting`;
        return row.waiting;
      });
      vi.setSystemTime(new Date(start.getTime() + 2000));
    });
    try {
      expect((await f.seats())[0].status).toBe(expires ? "CANCELLED" : "GROUP_RESERVED");
      expect(await f.rows("invoice.refund_restoration")).toHaveLength(expires ? 0 : 1);
      if (expires) {
        expect(await f.snapshot()).toBe(before);
        await f.apply(); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
        await f.db.discountCode.update({ where: { id: discount.id }, data: { expiresAt: null } });
        await f.apply(); expect((await f.seats())[0].status).toBe("CANCELLED");
        f.b.status = "failed"; await f.apply(f.b);
        expect((await f.seats())[0].status).toBe("GROUP_RESERVED");
      }
    } finally { vi.useRealTimers(); }
  });
  it.each([true, false])("owned open dispute veto=%s", async owned => {
    const f = await fixture(); await f.seed();
    await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "registration.dispute_opened", entityType: "Registration",
      entityId: f.order.registrations[0].id, diff: { stripePaymentId: owned ? f.capture.paymentId : "pi_unrelated", stripeChargeId: owned ? f.capture.chargeId : "ch_unrelated",
        stripeDisputeId: "dp_test", disputeStatus: "needs_response", eventId: f.event.id } } });
    await f.apply(); expect((await f.seats())[0].status).toBe(owned ? "CANCELLED" : "CONFIRMED");
    if (owned) expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({ reason: "restoration_dispute" });
  });
  it.each(["charge.refunded", "refund.updated"])("blocks undiscovered succeeded siblings before %s can restore", async type => {
    const f = await fixture(); await f.seed();
    const charge = { id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
      amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true,
      refunds: { data: [{ id: f.a.id }, { id: f.b.id }], has_more: false } };
    await handlePaymentLifecycleEvent({ event: { id: `evt_batch${f.order.id}`, type, data: { object: type === "charge.refunded" ? charge : f.a } },
      invoiceRefundStore: f.store, stripe: { retrieveCharge: async () => charge, retrieveRefund: async id => id === f.a.id ? f.a : f.b } });
    expect((await f.seats())[0].status).toBe("CANCELLED");
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it.each(["charge.refunded", "refund.updated"])("fences a successful sibling created after the %s inventory read", async type => {
    const f = await fixture(); await f.seed();
    let siblingExists = false;
    const charge = { id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
      amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true };
    const snapshot = await f.snapshot();
    const deliver = () => handlePaymentLifecycleEvent({ event: { id: `evt_window${f.order.id}`, type,
      data: { object: type === "charge.refunded" ? charge : f.a } },
      invoiceRefundStore: { ...f.store, apply: async (...args) => {
        // The provider now owns a successful sibling, but its webhook has not reached the ledger.
        siblingExists = true;
        return f.store.apply(...args);
      } }, stripe: {
        retrieveCharge: async () => ({ ...charge, refunds: { data: [{ id: f.a.id }, ...(siblingExists ? [{ id: f.b.id }] : [])], has_more: false } }),
        retrieveRefund: async id => id === f.a.id ? f.a : f.b,
      } });
    await deliver();
    expect(siblingExists).toBe(true);
    const state = { ...f.capture, refundId: f.a.id, refundAmountCents: f.a.amount, status: "failed", revision: 2, lastError: "refund_failed" };
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toEqual({ ...f.capture,
      refundId: f.a.id, refundAmountCents: f.a.amount, status: "failed", revision: 2, lastError: "refund_failed",
      outcomeId: `invoice-refund-state:${f.a.id}:2`, reason: "restoration_evidence", disposition: "manual_review",
      registrationIds: [f.order.registrations[0].id], inventory: "unproven", seats: [{ id: f.order.registrations[0].id, status: "CANCELLED" }],
      cancellationEvidence: f.cancellations.map(({ id, action, entityId, diff }) => ({ id, action, entityId, diff })),
      refundStates: [state], disputeVetoIds: [],
    });
    expect(await f.snapshot()).toBe(snapshot);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect(await f.rows("invoice.refund_state")).toHaveLength(1);
    await deliver();
    expect(await f.snapshot()).toBe(snapshot);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
  });
  it("vetoes an exact canonical open dispute and retains the unresolved veto", async () => {
    const f = await fixture(); await f.seed();
    let disputed = true;
    const deliver = () => handlePaymentLifecycleEvent({ event: { id: `evt_dispute${f.order.id}`, type: "refund.updated", data: { object: f.a } },
      invoiceRefundStore: { ...f.store, apply: (capture, refund, eventId, evidence) =>
        f.closed([f.a.id]).apply(capture, refund, eventId, evidence) }, stripe: {
        retrieveRefund: async () => f.a,
        retrieveCharge: async () => ({ id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
          amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true, disputed, refunds: { data: [{ id: f.a.id }], has_more: false } }),
      } });
    await deliver();
    const veto = await f.rows("invoice.refund_dispute_veto"); expect(veto).toHaveLength(1);
    disputed = false; await deliver();
    expect(await f.rows("invoice.refund_dispute_veto")).toEqual(veto);
    expect((await f.seats())[0].status).toBe("CANCELLED");
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({ reason: "restoration_dispute" });
  });
  it.each(["claim", "registration.updateMany", "groupSeat.updateMany", "groupOrder.updateMany"])("rolls back every write on %s failure and retries the same delivery", async fault => {
    const f = await fixture(true); await f.seed(); const before = await f.snapshot();
    const outcomes = await f.rows("invoice.refund_outcome"); const event = `evt_retry${f.order.id}`;
    f.fault(fault); await expect(f.apply(f.a, event)).rejects.toThrow();
    expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    f.fault(""); await f.apply(f.a, event); expect((await f.seats())[0].status).toBe("GROUP_RESERVED");
  });
  it("retries serialization with fresh reads and rolls back exhausted attempts", async () => {
    const f = await fixture(); await f.seed(); const before = await f.snapshot(); f.conflicts(4);
    await expect(f.apply()).rejects.toThrow(); expect(await f.snapshot()).toBe(before);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    f.conflicts(1); const attempts = f.attempts(); await f.apply(); expect(f.attempts() - attempts).toBe(2);
    expect((await f.seats())[0].status).toBe("CONFIRMED"); expect(await f.rows("invoice.refund_restoration")).toHaveLength(1);
  });
  it("bounds 50-seat history and capacity reads independently of seat count", async () => {
    const counts: number[][] = [];
    for (const group of [true, false]) for (const n of [1, 50]) {
      const f = await fixture(group, n);
      for (const registration of (group ? [] : f.order.registrations.slice(1))) {
        const ticket = await f.db.ticketType.create({ data: { eventId: f.event.id, name: "Other", price: 1000, quantity: 1 } });
        await f.db.registration.update({ where: { id: registration.id }, data: { ticketTypeId: ticket.id } });
      }
      await f.seed(); f.calls.length = 0; await f.apply();
      expect((await f.seats()).every(r => r.status === (group ? "GROUP_RESERVED" : "CONFIRMED"))).toBe(true);
      counts.push([f.calls.filter(c => c.startsWith("auditLog.find")).length, f.calls.filter(c => c === "registration.count" || c === "registration.groupBy").length,
        f.calls.filter(c => c === "lock.Event").length, f.calls.filter(c => c === "lock.TicketType").length]);
    }
    expect(counts[1]).toEqual(counts[0]); expect(counts[1][0]).toBeLessThanOrEqual(12); expect(counts[1].slice(1)).toEqual([2, 1, 1]);
    expect(counts[3]).toEqual(counts[2]); expect(counts[3][0]).toBeLessThanOrEqual(12); expect(counts[3].slice(1)).toEqual([2, 1, 1]);
  });
  it("bounds cancellation history payload despite unrelated registration history", async () => {
    const f = await fixture(); await f.seed();
    await f.db.auditLog.createMany({ data: Array.from({length: 100}, () => ({ actorType: "SYSTEM" as const, actorId: "test",
      action: "registration.note", entityType: "Registration", entityId: f.order.registrations[0].id,
      diff: { note: "private@example.com".repeat(1000) } })) });
    f.historyResults.length = 0; await f.apply();
    expect((await f.seats())[0].status).toBe("CONFIRMED");
    expect(f.historyResults).toHaveLength(1);
    expect(f.historyResults[0].rows).toBe(1); expect(f.historyResults[0].bytes).toBeLessThan(2000);
  });
  it("restores only after the last undiscovered failed sibling is recorded in a charge batch", async () => {
    const f = await fixture(); await f.seed(); f.b.status = "failed";
    const charge = { id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
      amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true,
      refunds: { data: [{ id: f.a.id }, { id: f.b.id }], has_more: false } };
    await handlePaymentLifecycleEvent({ event: { id: `evt_terminal${f.order.id}`, type: "charge.refunded", data: { object: charge } },
      // This isolated provider is closed: its two immutable identities cannot gain a sibling.
      invoiceRefundStore: { ...f.store, apply: (capture, refund, eventId, evidence) =>
        f.closed([f.a.id, f.b.id]).apply(capture, refund, eventId, evidence) },
      stripe: { retrieveCharge: async () => charge, retrieveRefund: async id => id === f.a.id ? f.a : f.b } });
    expect((await f.seats())[0].status).toBe("CONFIRMED");
    expect((await f.rows("invoice.refund_restoration"))[0].diff).toMatchObject({ refundId: f.b.id });
  });
  it.each(["new", "same", "replay"].flatMap(path => [true, false].map(laterFailure => ({ path, laterFailure }))))(
    "publishes committed transitions through $path before later failure=$laterFailure", async ({ path, laterFailure }) => {
      const f = await fixture(); await f.seed();
      const eventId = `evt_transition${f.order.id}`;
      if (path !== "new") {
        // Record the observation without attempting restoration; no manual disposition exists.
        vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false");
        await f.apply(f.a, path === "replay" ? eventId : `evt_prior${f.order.id}`);
        vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
      }
      const expected = [{ registrationId: f.order.registrations[0].id, from: "CANCELLED", to: "CONFIRMED" }];
      const published: unknown[] = [];
      let publishedBeforeLaterRead: unknown[] | undefined;
      const charge = { id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
        amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true,
        refunds: { data: [{ id: f.a.id }, ...(laterFailure ? [{ id: "re_Zunmapped" }] : [])], has_more: false } };
      const deliver = () => handlePaymentLifecycleEvent({ event: { id: eventId, type: "charge.refunded", data: { object: charge } },
        // The isolated provider has one fixed capture-owned refund. The later item is unreadable.
        invoiceRefundStore: { ...f.store, apply: (capture, refund, id, evidence) =>
          f.closed([f.a.id]).apply(capture, refund, id, evidence) },
        onTransitionsCommitted: async transitions => {
          expect(inside.getStore()).toBeUndefined();
          expect((await f.seats())[0].status).toBe("CONFIRMED");
          expect(await f.rows("invoice.refund_restoration")).toHaveLength(1);
          published.push(...transitions);
        }, stripe: { retrieveCharge: async () => charge, retrieveRefund: async id => {
          if (id === f.a.id) return f.a;
          publishedBeforeLaterRead = [...published];
          throw new Error("unavailable");
        } } });
      if (laterFailure) await expect(deliver()).rejects.toThrow("Invoice refund processing failed");
      else expect((await deliver()).transitions).toEqual(expected);
      if (laterFailure) expect(publishedBeforeLaterRead).toEqual(expected);
      expect(published).toEqual(expected);
      expect((await f.seats())[0].status).toBe("CONFIRMED");
      expect(await f.rows("invoice.refund_restoration")).toHaveLength(1);
      if (!laterFailure) { expect((await deliver()).transitions).toEqual([]); expect(published).toEqual(expected); }
    });
  it.each(["dispute", "pending", "ambiguous", "rollback"])("publishes no transition for %s", async guard => {
    const f = await fixture(); await f.seed();
    if (guard === "pending") { f.b.status = "pending"; await f.apply(f.b); }
    if (guard === "rollback") f.fault("claim");
    const onTransitionsCommitted = vi.fn();
    const charge = { id: f.capture.chargeId, payment_intent: f.capture.paymentId, invoice: f.capture.invoiceId,
      amount: f.capture.amountCents, amount_captured: f.capture.amountCents, currency: "usd", paid: true, captured: true,
      disputed: guard === "dispute", refunds: { data: [{ id: f.a.id }], has_more: false } };
    const before = await f.snapshot();
    const work = handlePaymentLifecycleEvent({ event: { id: `evt_quiet${f.order.id}`, type: "refund.updated", data: { object: f.a } },
      onTransitionsCommitted,
      invoiceRefundStore: guard === "ambiguous" ? f.store : { ...f.store, apply: (capture, refund, id, evidence) =>
        f.closed(guard === "pending" ? [f.a.id, f.b.id] : [f.a.id]).apply(capture, refund, id, evidence) },
      stripe: { retrieveCharge: async () => charge, retrieveRefund: async () => f.a } });
    if (guard === "rollback") await expect(work).rejects.toThrow();
    else expect((await work).transitions).toEqual([]);
    expect(onTransitionsCommitted).not.toHaveBeenCalled();
    expect(await f.snapshot()).toBe(before);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it("serializes two workers racing to consume the same failed revision", async () => {
    const f = await fixture(true, 2); await f.seed();
    await Promise.all([f.apply(), f.apply()]);
    expect((await f.seats()).every(row => row.status === "GROUP_RESERVED")).toBe(true);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(1);
    expect(await f.db.auditLog.count({ where: { action: "registration.refund_failed", entityId: { in: f.order.registrations.map(r => r.id) } } })).toBe(2);
  });
  it("rechecks a stale capacity snapshot after a concurrent inventory edit", async () => {
    const f = await fixture(); await f.seed();
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    f.afterHistory(async () => { entered(); await resume; });
    const work = f.apply(); await ready;
    try { await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } }); }
    finally { release(); }
    await work;
    expect((await f.seats())[0].status).toBe("CANCELLED");
    expect((await f.rows("invoice.refund_restoration_review"))[0].diff).toMatchObject({ reason: "restoration_capacity" });
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it("adopts already cancelled seats for a later full sibling and rejects a delayed failure replay", async () => {
    const f = await fixture(); await f.seed();
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } });
    await f.apply(); await f.apply(f.b);
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 1 } });
    await f.apply(); expect((await f.seats())[0].status).toBe("CANCELLED");
    f.b.status = "failed"; await f.apply(f.b);
    expect((await f.seats())[0].status).toBe("CONFIRMED");
    expect((await f.rows("invoice.refund_restoration"))[0].diff).toMatchObject({ refundId: f.b.id });
  });
  it("does not let a stale succeeded delivery consume a failed outcome after capacity returns", async () => {
    const f = await fixture(); const eventId = `evt_old${f.order.id}`;
    await f.apply(f.a, eventId); f.a.status = "failed";
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } }); await f.apply();
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 1 } });
    await f.apply({ ...f.a, status: "succeeded" }, eventId);
    expect((await f.seats())[0].status).toBe("CANCELLED");
    await f.apply(); expect((await f.seats())[0].status).toBe("CANCELLED");
    f.b.status = "failed"; await f.apply(f.b); expect((await f.seats())[0].status).toBe("CONFIRMED");
  });
  it("retains retryability when diagnostic persistence fails", async () => {
    const f = await fixture(); await f.seed();
    await f.db.ticketType.update({ where: { id: f.ticket.id }, data: { quantity: 0 } });
    const outcomes = await f.rows("invoice.refund_outcome"); f.fault("review");
    await expect(f.apply()).rejects.toThrow();
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
    f.fault(""); await f.apply(); expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
    expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it("ignores foreign invoice refunds, reviews and unrelated payment history", async () => {
    const f = await fixture(), other = await fixture(); await f.seed(); await other.apply();
    await other.store.review("foreign", "refund_application_failed", other.capture);
    await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "registration.external_refund", entityType: "Registration",
      entityId: f.order.registrations[0].id, diff: { stripePaymentId: other.capture.paymentId, eventId: other.event.id,
        previousStatus: "CANCELLED", status: "CANCELLED" } } });
    await f.apply(); expect((await f.seats())[0].status).toBe("CONFIRMED");
    expect((await other.seats())[0].status).toBe("CANCELLED");
    expect(await other.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it.each([undefined, "false", "TRUE"])("leaves flag-off store bytes unchanged for %s", async flag => {
    const f = await fixture(); await f.seed();
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS; else vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
    const before = await f.snapshot(); await f.apply();
    await f.store.apply(f.capture, f.a, `evt_off${f.order.id}`, { disputed: true });
    expect(await f.rows("invoice.refund_dispute_veto")).toHaveLength(0);
    expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it.each(["pending", "requires_action", "succeeded"] as const)("never mutates seats for %s", async status => {
    const f = await fixture(); const before = await f.snapshot(); await f.apply({ ...f.a, status });
    expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
  });
  it.each(["payment", "event", "manual", "missing", "partial"])("fails closed on %s cancellation evidence", async drift => {
    const f = await fixture();
    if (drift === "missing") await f.db.auditLog.delete({ where: { id: f.cancellations[0].id } });
    else if (drift !== "partial") await f.db.auditLog.update({ where: { id: f.cancellations[0].id }, data: {
      ...(drift === "manual" ? { action: "registration.cancel" } : {}),
      diff: { ...(f.cancellations[0].diff as Prisma.JsonObject), ...(drift === "payment" ? { captureId: "pi_other", stripePaymentId: "pi_other" } : {}),
        ...(drift === "event" ? { eventId: "other" } : {}) },
    } });
    if (drift === "partial") f.a.amount = 500;
    await f.seed(); const before = await f.snapshot(); await f.apply();
    expect(await f.snapshot()).toBe(before); expect(await f.rows("invoice.refund_restoration")).toHaveLength(0);
    expect(await f.rows("invoice.refund_restoration_review")).toHaveLength(1);
  });
  it("cites the seat dispute audit instead of a later group-only cancellation audit in restoration review", async () => {
    const f = await fixture(); await f.seed();
    const seatId = f.order.registrations[0].id;
    const seatDispute = await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "registration.dispute_opened", entityType: "Registration",
      entityId: seatId, createdAt: new Date(Date.now() - 10_000), diff: { stripePaymentId: f.capture.paymentId, stripeChargeId: f.capture.chargeId,
        stripeDisputeId: "dp_seat", previousStatus: "CONFIRMED", status: "DISPUTED", eventId: f.event.id } } });
    const groupOnly = await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "registration.dispute_closed", entityType: "Registration",
      entityId: seatId, createdAt: new Date(Date.now() - 1_000), diff: { stripePaymentId: f.capture.paymentId, stripeChargeId: f.capture.chargeId,
        stripeDisputeId: "dp_group", previousStatus: "CANCELLED", groupOrderCancelled: true, eventId: f.event.id } } });
    await f.apply();
    expect((await f.seats())[0].status).toBe("CANCELLED");
    const reviews = await f.rows("invoice.refund_restoration_review");
    expect(reviews).toHaveLength(1);
    const vetoIds = (reviews[0].diff as { disputeVetoIds: string[] }).disputeVetoIds;
    expect(vetoIds).toContain(seatDispute.id);
    expect(vetoIds).not.toContain(groupOnly.id);
  });
}, { runChild: createSetsidPostgresRunner() });
