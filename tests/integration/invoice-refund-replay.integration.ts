/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Logger from "@/lib/logger";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

const seam = vi.hoisted(() => ({ log: vi.fn(), error: vi.fn() }));
// Any accidental global-store fallback fails even before a query can be issued.
vi.mock("@/lib/db", () => ({ get prisma(): never { throw new Error("Global store forbidden"); } }));
vi.mock("@/lib/stripe", () => ({ get stripe(): never { throw new Error("Global reader forbidden"); } }));
vi.mock("@/lib/logger", async original => ({
  ...await original<typeof Logger>(),
  createLogger: () => ({ info: seam.log, warn: seam.log, error: (...args: unknown[]) => { seam.error(...args); seam.log(...args); }, debug: seam.log }),
}));
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";
import { createInvoiceRefundStore } from "@/lib/payments/invoice-refund-store";
import { recordCapture, type InvoiceCapture } from "@/lib/payments/invoice-capture-evidence";
import { createMemoryIdempotencyStore } from "@/lib/idempotency";
import { createMemoryPaymentStateStore } from "@/lib/registration-payment-state";

const inTransaction = new AsyncLocalStorage<boolean>();
describeWithPostgres("invoice refund application and replay (#665 unit 2)", getDb => {
  beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); });
  afterEach(() => vi.unstubAllEnvs());
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: { slug: randomUUID(), name: "Refund proof", startDate: new Date(), endDate: new Date(),
      ticketTypes: { create: { name: "General", price: 1000, quantity: 2 } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: {
      eventId: event.id, requestKey: randomUUID(), amountCents: 2000, dueAt: new Date(), paymentStatus: "PAID",
      purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "private@example.com",
      billingCompany: "Test", billingContactName: "Test", billingEmail: "private@example.com", billingAddress: "PrivateAddress",
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: new Date(), status: "PAID" } },
      registrations: { create: [0, 1].map(() => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: "Test", lastName: "Buyer", email: "private@example.com", status: "CONFIRMED" as const, paidAmountCents: 1000 })) },
    }, include: { invoice: true, registrations: true } });
    const capture: InvoiceCapture = { invoiceId: `in_${order.id}`, paymentId: `pi_${order.id}`, chargeId: `ch_${order.id}`,
      ticketInvoiceId: order.invoice!.id, orderId: order.id, eventId: event.id, amountCents: 2000, currency: "usd", capturedAt: 1700000000 };
    await db.ticketOrder.update({ where: { id: order.id }, data: { stripeInvoiceId: capture.invoiceId } });
    await db.registration.updateMany({ where: { ticketOrderId: order.id }, data: { stripePaymentId: capture.paymentId } });
    await db.$transaction(tx => recordCapture(tx, capture));
    const a = { id: `re_A${order.id}`, amount: 1000, currency: "usd", status: "succeeded", payment_intent: capture.paymentId as string | null, charge: capture.chargeId, failure_reason: "private@example.com ProviderSecret" };
    const b = { ...a, id: `re_B${order.id}` };
    const refunds = [a, b];
    const charge = { id: capture.chargeId, payment_intent: capture.paymentId, invoice: capture.invoiceId,
      amount: 2000, amount_captured: 2000, currency: "usd", paid: true, captured: true,
      amount_refunded: 0, refunded: false, refunds: { data: [{ id: a.id }, { id: b.id }], has_more: false } };
    const network = <T>(value: T) => { expect(inTransaction.getStore()).not.toBe(true); return structuredClone(value); };
    const reader = {
      retrieveRefund: vi.fn(async (id: string) => network(refunds.find(r => r.id === id)!)),
      retrieveCharge: vi.fn(async () => network(charge)),
      retrieveDispute: vi.fn(),
      listRefunds: vi.fn(async () => network({ data: charge.refunds.data, has_more: false })),
    };
    let failWrite = false;
    const client = new Proxy(db, { get(target, key, receiver) {
      if (key !== "$transaction") {
        if (inTransaction.getStore()) throw new Error("Root client inside transaction");
        return Reflect.get(target, key, receiver);
      }
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        expect(options).toMatchObject({ isolationLevel: "Serializable" });
        return target.$transaction(tx => inTransaction.run(true, () => work(new Proxy(tx, { get(inner, property, context) {
          if (property !== "auditLog" || !failWrite) return Reflect.get(inner, property, context);
          return new Proxy(inner.auditLog, { get(audit, method, receiver) {
            if (method === "upsert" || method === "create") return () => { throw new Error("private@example.com ProviderSecret"); };
            return Reflect.get(audit, method, receiver);
          } });
        } }))), options);
      };
    } }) as PrismaClient;
    const store = createInvoiceRefundStore(client);
    const idempotencyStore = createMemoryIdempotencyStore();
    const deliver = (id = `evt_${order.id}`, object: unknown = charge, type = "charge.refunded") => handlePaymentLifecycleEvent({
      event: { id, type, data: { object } }, invoiceRefundStore: store, stripe: reader, idempotencyStore,
    });
    const rows = (action: string) => db.auditLog.findMany({ where: { action, entityId: order.invoice!.id }, orderBy: { id: "asc" } });
    const snapshot = async () => ({ seats: await db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: "asc" } }),
      order: await db.ticketOrder.findUnique({ where: { id: order.id } }), invoice: await db.ticketInvoice.findUnique({ where: { id: order.invoice!.id } }),
      ticket: await db.ticketType.findUnique({ where: { id: event.ticketTypes[0].id } }) });
    const pending = () => db.pendingRefund.create({ data: { stripeRefundId: a.id, paymentIntentId: capture.paymentId,
      subjectKind: "REGISTRATION", subjectId: order.registrations[0].id, eventId: event.id } });
    return { db, event, order, capture, a, b, refunds, charge, reader, store, deliver, rows, snapshot, pending,
      failWrite: (value: boolean) => { failWrite = value; } };
  }
  it("aggregates distinct exact partials once and produces outcomes without any seat effects", async () => {
    const f = await fixture(), before = await f.snapshot();
    f.charge.refunds.data = [{ id: f.b.id }, { id: f.a.id }, { id: f.a.id }];
    await f.deliver(); const outcomes = await f.rows("invoice.refund_outcome");
    expect(outcomes).toHaveLength(2);
    expect(outcomes.map(row => row.diff)).toEqual(expect.arrayContaining([
      expect.objectContaining({ refundId: f.a.id, status: "succeeded", revision: 1, seatEffect: "none" }),
      expect.objectContaining({ refundId: f.b.id, status: "succeeded", revision: 1, seatEffect: "none" }),
    ]));
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ succeededCents: 2000, fullyRefunded: true });
    await f.deliver(); await f.deliver(`evt_replay${f.order.id}`);
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
    expect(await f.snapshot()).toEqual(before);
    expect(f.reader.retrieveRefund.mock.calls.slice(0, 2)).toEqual([[f.a.id], [f.b.id]]);
  });
  it("does not treat charge aggregates as terminal refund truth", async () => {
    const f = await fixture(); f.a.status = f.b.status = "pending";
    f.charge.amount_refunded = 2000; f.charge.refunded = true;
    await f.deliver();
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ succeededCents: 0, fullyRefunded: false });
    expect((await f.rows("invoice.refund_state")).map(row => (row.diff as {status: string}).status)).toEqual(["pending", "pending"]);
  });
  it("retains historical full refund truth when a later pending refund arrives", async () => {
    const f = await fixture(); f.a.amount = 2000; f.charge.refunds.data = [{ id: f.a.id }];
    await f.deliver(); f.b.status = "pending";
    await f.deliver(`evt_pending${f.order.id}`, f.b, "refund.updated");
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ succeededCents: 2000, fullyRefunded: true });
  });
  it.each(["failed", "canceled"])("makes %s authoritative over stale success and retains safe tracked errors", async status => {
    const f = await fixture(); await f.pending(); const before = await f.snapshot();
    await f.deliver(`evt_success${f.order.id}`, f.a, "refund.updated");
    f.a.status = status; await f.deliver(`evt_failed${f.order.id}`, f.a, "refund.updated");
    expect(seam.error).toHaveBeenCalledWith("Invoice refund requires reconciliation", undefined, {
      code: "PAY_INVOICE_REFUND_FAILED", reason: `refund_${status}`, ticketInvoiceId: f.capture.ticketInvoiceId,
    });
    const outcomes = await f.rows("invoice.refund_outcome"); expect(outcomes).toHaveLength(2);
    const tracked = await f.db.pendingRefund.findUnique({ where: { stripeRefundId: f.a.id } });
    expect(tracked).toMatchObject({ status: "FAILED", lastError: `refund_${status}` });
    f.a.status = "succeeded"; await f.deliver(`evt_stale${f.order.id}`, f.a, "refund.updated");
    f.a.status = "pending"; await f.deliver(`evt_older${f.order.id}`, f.a, "refund.updated");
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
    expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: f.a.id } })).toEqual(tracked);
    expect((await f.rows("invoice.refund_state"))[0].diff).toMatchObject({ status, lastError: `refund_${status}` });
    expect(await f.snapshot()).toEqual(before);
  });
  it.each(["pending", "requires_action"])("keeps an unrelated durable review for %s", async status => {
    const f = await fixture(); f.a.status = status;
    const review = await f.db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_review", entityType: "TicketInvoice",
      entityId: f.capture.ticketInvoiceId, diff: { reason: "capture_drift", disposition: "manual_review" } } });
    await f.deliver(); expect(await f.db.auditLog.findUnique({ where: { id: review.id } })).toEqual(review);
  });
  it("uses exact PendingRefund and capture-owned charge fallback when payment_intent is absent", async () => {
    const f = await fixture(); await f.pending(); f.a.payment_intent = null;
    await f.deliver(`evt_sparse${f.order.id}`, { id: f.a.id }, "refund.updated");
    expect((await f.rows("invoice.refund_state"))[0].diff).toMatchObject({ refundId: f.a.id, paymentId: f.capture.paymentId });
    expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: f.a.id } })).toMatchObject({ status: "SUCCEEDED" });
  });
  it("processes a tracked first refund and the later untracked full refund", async () => {
    const f = await fixture(); f.a.status = "pending"; f.b.amount = 2000; await f.pending();
    await f.deliver();
    expect(await f.rows("invoice.refund_state")).toHaveLength(2);
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ fullyRefunded: true });
  });
  it.each(["malformed", "unmapped", "missing", "unchanged"])("does not skip a later valid item after a first %s item", async kind => {
    const f = await fixture(); f.b.amount = 2000; f.a.status = "pending";
    if (kind === "unchanged") await f.deliver(`evt_first${f.order.id}`, f.a, "refund.updated");
    if (kind === "malformed") f.charge.refunds.data.unshift({ id: "private@example.com ProviderSecret" });
    if (kind === "unmapped") f.a.payment_intent = "pi_other";
    if (kind === "missing") f.a.charge = "";
    if (kind === "unchanged") await f.deliver();
    else await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect((await f.rows("invoice.refund_state")).some(row => (row.diff as {refundId: string}).refundId === f.b.id)).toBe(true);
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ fullyRefunded: true });
  });
  it.each(["refund", "charge", "payment", "invoice", "currency", "amount"])("fails closed on mismatched %s evidence without leaking provider data", async mismatch => {
    const f = await fixture(); f.charge.refunds.data = [{ id: f.a.id }];
    if (mismatch === "refund") f.reader.retrieveRefund.mockImplementation(async () => ({ ...f.a, id: "re_other" }));
    if (mismatch === "charge") f.charge.id = "ch_other";
    if (mismatch === "payment") f.charge.payment_intent = "pi_other";
    if (mismatch === "invoice") f.charge.invoice = "in_other";
    if (mismatch === "currency") f.a.currency = "eur";
    if (mismatch === "amount") f.a.amount = 2001;
    await expect(f.deliver(`evt_bad${f.order.id}`, f.a, "refund.updated")).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
    const logs = JSON.stringify(seam.log.mock.calls);
    for (const value of [f.a.id, f.capture.paymentId, f.capture.chargeId, f.capture.invoiceId, "private@example.com", "ProviderSecret"]) expect(logs).not.toContain(value);
  });
  it.each(["reader", "persistence", "lookup"])("retries %s failure and applies the identical event exactly once", async failure => {
    const f = await fixture(); const before = await f.snapshot();
    if (failure === "reader") f.reader.retrieveRefund.mockRejectedValueOnce(new Error("ProviderSecret private@example.com"));
    if (failure === "persistence") f.failWrite(true);
    if (failure === "lookup") vi.spyOn(f.store, "findCapture").mockRejectedValueOnce(new Error("ProviderSecret private@example.com"));
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    f.failWrite(false); await f.deliver(); await f.deliver();
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(2);
    expect(await f.snapshot()).toEqual(before);
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/ProviderSecret|private@example.com/);
  });
  it("rejects a sibling marker owned by a different payment before aggregating it", async () => {
    const f = await fixture(); await f.deliver();
    const row = (await f.rows("invoice.refund_state"))[0];
    await f.db.auditLog.update({ where: { id: row.id }, data: { diff: { ...(row.diff as object), paymentId: "pi_other" } } });
    const before = await f.rows("invoice.refund_outcome"); f.b.status = "failed";
    await expect(f.deliver(`evt_badmarker${f.order.id}`)).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual(before);
  });
  it("serializes overlapping distinct events without duplicate outcomes", async () => {
    const f = await fixture();
    await Promise.all([f.deliver(), f.deliver(`evt_overlap${f.order.id}`)]);
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(2);
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ succeededCents: 2000 });
  });
  it("does not reapply the same event after another event changed the refund", async () => {
    const f = await fixture(); f.a.status = "pending";
    const id = `evt_original${f.order.id}`;
    await f.deliver(id, f.a, "refund.updated");
    f.a.status = "requires_action"; await f.deliver(`evt_next${f.order.id}`, f.a, "refund.updated");
    const outcomes = await f.rows("invoice.refund_outcome");
    f.a.status = "pending"; await f.deliver(id, f.a, "refund.updated");
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
  });
  it("refuses an exact refund marker belonging to another invoice", async () => {
    const f = await fixture(), other = await fixture();
    await other.deliver(`evt_other${other.order.id}`, other.a, "refund.updated");
    const state = (await other.rows("invoice.refund_state"))[0];
    await other.db.auditLog.update({ where: { id: state.id }, data: {
      id: `invoice-refund-state:${f.a.id}`, diff: { ...(state.diff as object), refundId: f.a.id },
    } });
    await expect(f.deliver(`evt_collision${f.order.id}`, f.a, "refund.updated")).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
    expect((await other.rows("invoice.refund_state"))[0].diff).toMatchObject({ paymentId: other.capture.paymentId });
  });
  it("remembers an unchanged observation before a later transition", async () => {
    const f = await fixture(); f.a.status = "pending";
    await f.deliver(`evt_seed${f.order.id}`, f.a, "refund.updated");
    const id = `evt_unchanged${f.order.id}`;
    await f.deliver(id, f.a, "refund.updated");
    f.a.status = "requires_action"; await f.deliver(`evt_change${f.order.id}`, f.a, "refund.updated");
    const outcomes = await f.rows("invoice.refund_outcome");
    f.a.status = "pending"; await f.deliver(id, f.a, "refund.updated");
    expect(await f.rows("invoice.refund_outcome")).toEqual(outcomes);
  });
  it("keeps capture-missing delivery retryable until ownership exists", async () => {
    const f = await fixture();
    const where = { id: `stripe-invoice-capture:${f.capture.paymentId}` };
    const capture = await f.db.auditLog.findUniqueOrThrow({ where });
    await f.db.auditLog.delete({ where });
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
    await f.db.auditLog.create({ data: { ...capture, diff: capture.diff as Prisma.InputJsonObject } });
    await f.deliver(); expect(await f.rows("invoice.refund_outcome")).toHaveLength(2);
    const review = await f.db.auditLog.findFirstOrThrow({ where: { action: "invoice.refund_review", diff: { path: ["candidateRegistrationIds"], array_contains: f.order.registrations[0].id } } });
    expect(review.diff).toEqual({ reason: "refund_capture_missing", disposition: "manual_review", candidateRegistrationIds: f.order.registrations.map(row => row.id).sort() });
    expect(seam.log).toHaveBeenCalledWith("Invoice refund requires review", undefined, {
      code: "PAY_REFUND_UNMAPPED", reason: "refund_capture_missing", candidateRegistrationIds: f.order.registrations.map(row => row.id).sort(),
    });
  });
  it("retrieves every page and exact object in deterministic order", async () => {
    const f = await fixture(); f.charge.refunds.has_more = true;
    f.reader.listRefunds.mockResolvedValueOnce({ data: [{ id: f.b.id }], has_more: true });
    f.reader.listRefunds.mockResolvedValueOnce({ data: [{ id: f.a.id }], has_more: false });
    await f.deliver();
    expect(f.reader.listRefunds.mock.calls).toEqual([[f.capture.chargeId, undefined], [f.capture.chargeId, f.b.id]]);
    expect(f.reader.retrieveRefund.mock.calls).toEqual([[f.a.id], [f.b.id]]);
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(2);
  });
  it.each(["invoiceId", "paymentId", "chargeId"])("refuses malformed stored capture %s", async field => {
    const f = await fixture();
    await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.capture.paymentId}` },
      data: { diff: { ...f.capture, [field]: "private@example.com ProviderSecret" } } });
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/ProviderSecret|private@example.com/);
  });
  it.each(["id", "payment_intent", "charge"])("rejects malformed provider refund %s before applying it", async field => {
    const f = await fixture();
    f.reader.retrieveRefund.mockResolvedValue({ ...f.a, [field]: "private@example.com ProviderSecret" });
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/ProviderSecret|private@example.com/);
  });
  it("never substitutes a root store when injected ownership routes to the historical door", async () => {
    const f = await fixture();
    vi.spyOn(f.store, "findCapture").mockResolvedValue({ capture: null, historical: true, candidateRegistrationIds: [f.order.registrations[0].id] });
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
  });
  it("continues valid batch items even when an earlier diagnostic write fails", async () => {
    const f = await fixture(); f.a.status = "pending"; f.b.amount = 2000;
    f.charge.refunds.data.unshift({ id: "bad" });
    vi.spyOn(f.store, "review").mockRejectedValueOnce(new Error("ProviderSecret private@example.com"));
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect((await f.rows("invoice.refund_state")).some(row => (row.diff as {refundId: string}).refundId === f.b.id)).toBe(true);
    expect((await f.rows("invoice.refund_total"))[0].diff).toMatchObject({ fullyRefunded: true });
    expect(seam.error).toHaveBeenCalledWith("Invoice refund diagnostic persistence failed", undefined,
      { code: "PAY_INVOICE_REFUND_FAILED", reason: "refund_application_failed" });
  });
  it("refuses a delivery receipt assigned to a different invoice", async () => {
    const f = await fixture(); await f.deliver();
    const receipt = (await f.rows("invoice.refund_delivery"))[0];
    await f.db.auditLog.update({ where: { id: receipt.id }, data: { entityId: "another-invoice" } });
    await expect(f.deliver()).rejects.toThrow("Invoice refund processing failed");
    expect(await f.rows("invoice.refund_outcome")).toHaveLength(2);
  });
  it("preserves the gated historical full-charge door with an injected store and pending refund", async () => {
    const f = await fixture(); f.a.status = "pending"; f.charge.refunded = true;
    vi.spyOn(f.store, "findCapture").mockResolvedValue({ capture: null, historical: true, candidateRegistrationIds: ["legacy-seat"] });
    const store = createMemoryPaymentStateStore([{ id: "legacy-seat", eventId: "legacy-event", status: "CONFIRMED",
      stripePaymentId: f.capture.paymentId, paidAmountCents: 2000 }]);
    await handlePaymentLifecycleEvent({ event: { id: "evt_historical", type: "refund.updated", data: { object: f.a } },
      store, stripe: f.reader, invoiceRefundStore: f.store, idempotencyStore: createMemoryIdempotencyStore() });
    expect(store.registrations[0].status).toBe("CANCELLED");
    expect(await f.rows("invoice.refund_outcome")).toEqual([]);
  });
  it.each([undefined, "false", "TRUE"])("keeps flag-off legacy bytes and historical full-charge handling for %s", async flag => {
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS; else vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
    const f = await fixture(); f.a.status = "pending"; f.charge.refunded = true;
    const legacyStore = () => createMemoryPaymentStateStore([{ id: "seat", eventId: "event", status: "CONFIRMED", stripePaymentId: f.capture.paymentId, paidAmountCents: 2000 }]);
    const actual = legacyStore(), expected = legacyStore();
    const input = { event: { id: "evt_legacy", type: "refund.updated", data: { object: f.a } }, stripe: { ...f.reader, retrieveCharge: async () => ({ ...f.charge, refunds: { data: f.refunds } }) } };
    const legacy = await import("@/lib/registration-payment-state");
    const result = await handlePaymentLifecycleEvent({ ...input, store: actual, idempotencyStore: createMemoryIdempotencyStore() });
    const old = await legacy.handlePaymentLifecycleEvent({ ...input, store: expected, idempotencyStore: createMemoryIdempotencyStore() });
    expect(JSON.stringify(result)).toBe(JSON.stringify(old));
    expect(JSON.stringify(actual.audits)).toBe(JSON.stringify(expected.audits));
    expect(actual.registrations[0].status).toBe("CANCELLED");
    expect(await f.rows("invoice.refund_state")).toEqual([]);
  });
}, { runChild: createSetsidPostgresRunner() });
