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

const seam = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  transaction: undefined as AsyncLocalStorage<boolean> | undefined,
  failCapture: false, failPending: false,
  invoice: vi.fn(), intent: vi.fn(), charge: vi.fn(), refund: vi.fn(), recheck: vi.fn(), log: vi.fn(),
}));
seam.transaction = new AsyncLocalStorage<boolean>();
vi.mock("@/lib/db", () => ({ get prisma() {
  if (seam.transaction!.getStore()) throw new Error("Root client inside transaction");
  return seam.db;
} }));
vi.mock("@/lib/stripe", () => ({ stripe: {
  invoices: { retrieve: seam.invoice }, paymentIntents: { retrieve: seam.intent },
  charges: { retrieve: seam.charge }, refunds: { create: seam.refund, retrieve: seam.recheck },
} }));
vi.mock("@/lib/logger", async original => ({
  ...await original<typeof Logger>(),
  createLogger: () => ({ info: seam.log, warn: seam.log, error: seam.log, debug: seam.log }),
}));
import { handleTicketInvoiceEvent } from "@/lib/payments/ticket-invoice";

function signal() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

describeWithPostgres("bounded invoice capture evidence (#665)", getDb => {
  beforeEach(() => {
    vi.resetAllMocks();
    seam.failCapture = false; seam.failPending = false;
    vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
    const client = getDb().client;
    seam.db = new Proxy(client, { get(target, key, receiver) {
      if (key === "pendingRefund" && seam.failPending) return new Proxy(target.pendingRefund, { get(pending, method, receiver) {
        if (method === "upsert") return () => { throw new Error("ProviderSecret private@example.com"); };
        return Reflect.get(pending, method, receiver);
      } });
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        expect(options).toMatchObject({ isolationLevel: "Serializable" });
        return target.$transaction(tx => seam.transaction!.run(true, () => work(new Proxy(tx, { get(client, property, context) {
          if (property !== "auditLog") return Reflect.get(client, property, context);
          return new Proxy(client.auditLog, { get(audit, method, receiver) {
            if (method !== "create") return Reflect.get(audit, method, receiver);
            return (args: Prisma.AuditLogCreateArgs) => {
              if (seam.failCapture && args.data.action === "invoice.capture") throw new Error("Synthetic capture write failure");
              return audit.create(args);
            };
          } });
        } }))), options);
      };
    } });
  });
  afterEach(() => vi.unstubAllEnvs());
  const network = <T>(data: T) => {
    expect(seam.transaction!.getStore()).not.toBe(true);
    return structuredClone(data);
  };
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Capture test", startDate: new Date(), endDate: new Date(), totalCapacity: 2,
      ticketTypes: { create: { name: "General", quantity: 2, price: 1000 } },
    }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: {
      requestKey: randomUUID(), eventId: event.id, amountCents: 2000, dueAt: new Date(),
      purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "private@example.com",
      billingCompany: "Test", billingContactName: "Test", billingEmail: "private@example.com", billingAddress: "PrivateAddress",
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: new Date() } },
      registrations: { create: [0, 1].map(() => ({
        eventId: event.id, ticketTypeId: event.ticketTypes[0].id, firstName: "Test", lastName: "Buyer",
        email: "private@example.com", status: "PENDING" as const, inventoryExpiresAt: new Date(Date.now() + 3600000),
      })) },
    }, include: { invoice: true, registrations: true } });
    const invoice = { id: `in_${order.id}`, status: "paid", amount_paid: 2000, amount_due: 2000, currency: "usd",
      status_transitions: { paid_at: 1700000000 as number | null }, metadata: {},
      payments: { has_more: false, data: [{ status: "paid", amount_paid: 2000, currency: "usd",
        payment: { type: "payment_intent", payment_intent: `pi_${order.id}` } }] },
    };
    const intent = { id: `pi_${order.id}`, status: "succeeded", amount: 2000, amount_received: 2000, currency: "usd", latest_charge: `ch_${order.id}` as string | null };
    const charge = { id: `ch_${order.id}`, payment_intent: intent.id, amount: 2000, amount_captured: 2000, currency: "usd", paid: true, captured: true };
    await db.ticketOrder.update({ where: { id: order.id }, data: { stripeInvoiceId: invoice.id } });
    seam.invoice.mockImplementation(async () => network(invoice));
    seam.intent.mockImplementation(async () => network(intent));
    seam.charge.mockImplementation(async () => network(charge));
    seam.refund.mockImplementation(async () => network({ id: `re_${order.id}`, status: "succeeded" }));
    const deliver = () => handleTicketInvoiceEvent({ type: "invoice.paid", data: { object: { id: invoice.id } } });
    const seats = () => db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: "asc" } });
    const audits = (action: string) => db.auditLog.findMany({ where: { action, entityId: action === "invoice.capture" ? intent.id : order.invoice!.id } });
    const release = () => db.registration.updateMany({ where: { ticketOrderId: order.id }, data: { status: "CANCELLED", inventoryExpiresAt: null } });
    return { db, event, order, invoice, intent, charge, deliver, seats, audits, release };
  }
  it.each([undefined, "false", "TRUE"])("keeps the legacy path unchanged with flag %s", async flag => {
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
    else vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
    const f = await fixture();
    f.intent.latest_charge = null; f.invoice.status_transitions.paid_at = null;
    await f.deliver();
    expect((await f.seats()).map(row => [row.status, row.paidAmountCents, row.stripePaymentId]))
      .toEqual([["CONFIRMED", 1000, f.intent.id], ["CONFIRMED", 1000, f.intent.id]]);
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect(await f.audits("invoice.capture_review")).toEqual([]);
    expect(seam.charge).not.toHaveBeenCalled(); expect(seam.refund).not.toHaveBeenCalled();
  });
  it("records matching exact capture in the settlement transaction and replays once", async () => {
    const f = await fixture();
    await f.deliver();
    const capture = await f.audits("invoice.capture");
    expect(capture).toHaveLength(1);
    expect(capture[0].diff).toEqual({ invoiceId: f.invoice.id, ticketInvoiceId: f.order.invoice!.id,
      orderId: f.order.id, eventId: f.event.id, paymentId: f.intent.id, chargeId: f.charge.id,
      amountCents: 2000, currency: "usd", capturedAt: 1700000000 });
    expect((await f.seats()).map(row => [row.status, row.paidAmountCents])).toEqual([["CONFIRMED", 1000], ["CONFIRMED", 1000]]);
    const seats = await f.seats();
    await f.deliver();
    expect(await f.audits("invoice.capture")).toEqual(capture); expect(await f.seats()).toEqual(seats);
    expect(await f.audits("invoice.paid")).toHaveLength(1); expect(seam.refund).not.toHaveBeenCalled();
  });
  it.each(["charge", "paid time", "neither"])("refunds released-seat money exactly once without fabricating missing %s", async missing => {
    const f = await fixture(); await f.release();
    if (missing !== "paid time") f.intent.latest_charge = null;
    if (missing !== "charge") f.invoice.status_transitions.paid_at = null;
    await f.deliver(); await f.deliver();
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect(seam.refund).toHaveBeenCalledExactlyOnceWith({ payment_intent: f.intent.id },
      { idempotencyKey: `conference-os-refund-ticket-invoice-${f.invoice.id}` });
    const review = await f.audits("invoice.capture_review");
    expect(review).toHaveLength(1);
    expect(review[0].diff).toMatchObject({ reason: "capture_evidence_missing", paymentId: f.intent.id,
      chargeId: f.intent.latest_charge, capturedAt: f.invoice.status_transitions.paid_at, disposition: "manual_review" });
    expect(await f.audits("invoice.payment_rejected")).toHaveLength(1);
  });
  it("rejects captured money on nonpending seats even when all capture evidence matches", async () => {
    const f = await fixture(); await f.release(); await f.deliver(); await f.deliver();
    expect(seam.refund).toHaveBeenCalledTimes(1);
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect((await f.seats()).every(row => row.status === "CANCELLED")).toBe(true);
    expect((await f.audits("invoice.payment_rejected"))[0].diff).toEqual({ refundStatus: "succeeded" });
  });
  it.each(["amount", "currency"])("retains exact %s drift for manual review without refund or seat changes", async drift => {
    const f = await fixture(), before = await f.seats();
    if (drift === "amount") {
      f.invoice.amount_paid = f.invoice.amount_due = f.invoice.payments.data[0].amount_paid = 2100;
      f.intent.amount = f.intent.amount_received = f.charge.amount = f.charge.amount_captured = 2100;
    } else f.invoice.currency = f.invoice.payments.data[0].currency = f.intent.currency = f.charge.currency = "eur";
    await f.deliver(); await f.deliver();
    expect(await f.seats()).toEqual(before); expect(seam.refund).not.toHaveBeenCalled();
    expect(await f.audits("invoice.capture")).toEqual([]);
    const reviews = await f.audits("invoice.capture_review"); expect(reviews).toHaveLength(1);
    expect(reviews[0].diff).toMatchObject({ reason: "capture_drift", disposition: "manual_review",
      paymentId: f.intent.id, chargeId: f.charge.id, invoiceId: f.invoice.id,
      invoiceAmountCents: f.invoice.amount_paid, chargeAmountCents: f.charge.amount,
      invoiceCurrency: f.invoice.currency, chargeCurrency: f.charge.currency, expectedAmountCents: 2000, expectedCurrency: "usd" });
  });
  it("never refunds a stale missing-evidence delivery after concurrent successful settlement", async () => {
    const f = await fixture(), read = signal(), resume = signal();
    const stale = structuredClone(f.invoice); stale.status_transitions.paid_at = null;
    seam.invoice.mockImplementationOnce(async () => { read.open(); await resume.wait; return network(stale); });
    const delayed = f.deliver(); await read.wait;
    try { await f.deliver(); } finally { resume.open(); }
    await delayed;
    expect(seam.refund).not.toHaveBeenCalled(); expect(await f.audits("invoice.capture")).toHaveLength(1);
    expect((await f.seats()).every(row => row.status === "CONFIRMED")).toBe(true);
  });
  it.each(["invoice", "payment", "charge"])("fails closed on malformed %s IDs without logging them", async kind => {
    const f = await fixture(), before = await f.seats();
    const sentinel = "private@example.com\nProviderSecret";
    if (kind === "invoice") f.invoice.id = sentinel;
    if (kind === "payment") f.invoice.payments.data[0].payment.payment_intent = sentinel;
    if (kind === "charge") f.intent.latest_charge = sentinel;
    await f.deliver();
    expect(await f.seats()).toEqual(before); expect(seam.refund).not.toHaveBeenCalled();
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect(JSON.stringify(seam.log.mock.calls)).not.toContain("private");
    expect(JSON.stringify(seam.log.mock.calls)).not.toContain("ProviderSecret");
  });
  it.each(["succeeded", "failed", "transport"])("keeps %s refund logs free of provider and subject identifiers", async outcome => {
    const f = await fixture(); await f.release();
    if (outcome === "failed") seam.refund.mockResolvedValue({ id: `re_${f.order.id}`, status: "failed", failure_reason: "private@example.com ProviderSecret" });
    if (outcome === "transport") seam.refund.mockRejectedValue(new Error("private@example.com ProviderSecret"));
    await f.deliver();
    const logs = JSON.stringify(seam.log.mock.calls);
    for (const value of [f.event.id, f.order.id, f.order.invoice!.id, ...f.order.registrations.map(row => row.id), f.intent.id, f.charge.id, f.invoice.id, "private@example.com", "ProviderSecret"]) expect(logs).not.toContain(value);
    expect(await f.audits("invoice.payment_rejected")).toHaveLength(1);
    if (outcome !== "succeeded") expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(1);
  });
  it("commits only one owner under overlapping successful deliveries", async () => {
    const f = await fixture();
    await Promise.all([f.deliver(), f.deliver()]);
    expect(await f.audits("invoice.capture")).toHaveLength(1);
    expect(await f.audits("invoice.paid")).toHaveLength(1);
    expect(seam.refund).not.toHaveBeenCalled();
    expect((await f.seats()).map(row => [row.status, row.stripePaymentId])).toEqual([
      ["CONFIRMED", f.intent.id], ["CONFIRMED", f.intent.id],
    ]);
  });
  it("never clears or replaces a concurrent durable drift review", async () => {
    const f = await fixture(), before = await f.seats();
    f.charge.amount = 1900;
    await Promise.all([f.deliver(), f.deliver()]);
    const review = await f.audits("invoice.capture_review");
    expect(review).toHaveLength(1);
    expect(review[0].diff).toMatchObject({ reason: "capture_drift", chargeAmountCents: 1900 });
    expect(await f.seats()).toEqual(before); expect(seam.refund).not.toHaveBeenCalled();
    f.charge.amount = 2000;
    await f.deliver();
    expect(await f.audits("invoice.capture_review")).toEqual(review);
    expect(await f.audits("invoice.capture")).toHaveLength(1);
  });
  it.each(["identity", "payment", "amount", "currency"])("rejects charge %s mismatch without assuming ownership", async mismatch => {
    const f = await fixture(); await f.release(); const before = await f.seats();
    if (mismatch === "identity") f.charge.id = "ch_other";
    if (mismatch === "payment") f.charge.payment_intent = "pi_other";
    if (mismatch === "amount") f.charge.amount_captured = 1900;
    if (mismatch === "currency") f.charge.currency = "eur";
    await f.deliver(); await f.deliver();
    expect(await f.seats()).toEqual(before); expect(seam.refund).not.toHaveBeenCalled();
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect(await f.audits("invoice.capture_review")).toHaveLength(1);
  });
  it("persists manual review for an empty captured order", async () => {
    const f = await fixture();
    await f.db.registration.deleteMany({ where: { ticketOrderId: f.order.id } });
    await f.deliver(); await f.deliver();
    expect(await f.audits("invoice.capture_review")).toHaveLength(1);
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect(seam.refund).not.toHaveBeenCalled();
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.order.invoice!.id } })).toMatchObject({ status: "VOID" });
  });
  it("retries provider read errors with a fixed privacy-safe failure", async () => {
    const f = await fixture(), before = await f.seats();
    seam.charge.mockRejectedValueOnce(new Error("ProviderSecret private@example.com"));
    await expect(f.deliver()).rejects.toThrow("Invoice capture processing failed");
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/ProviderSecret|private@example.com/);
    expect(await f.seats()).toEqual(before);
    await f.deliver(); expect(await f.audits("invoice.capture")).toHaveLength(1);
  });
  it("rolls back settlement when durable capture persistence fails", async () => {
    const f = await fixture(), before = await f.seats();
    seam.failCapture = true;
    try {
      await expect(f.deliver()).rejects.toThrow("Invoice capture processing failed");
      expect(await f.seats()).toEqual(before); expect(await f.audits("invoice.paid")).toEqual([]);
      expect(await f.db.ticketInvoice.findUnique({ where: { id: f.order.invoice!.id } })).toMatchObject({ status: "OUTSTANDING" });
      expect(seam.refund).not.toHaveBeenCalled();
    } finally {
      seam.failCapture = false;
    }
  });

  it("refuses ownership when the provider returns no canonical charge", async () => {
    const f = await fixture(), before = await f.seats();
    seam.charge.mockResolvedValue(null);
    await f.deliver();
    expect(await f.seats()).toEqual(before);
    expect(await f.audits("invoice.capture")).toEqual([]);
    expect(await f.audits("invoice.capture_review")).toHaveLength(1);
    expect(seam.refund).not.toHaveBeenCalled();
  });

  it("retains durable review and retries failed pending-refund persistence without claiming permanent loss", async () => {
    const f = await fixture(); await f.release();
    const pending = { id: `re_${f.order.id}`, status: "pending" };
    seam.refund.mockImplementation(async () => network(pending));
    seam.recheck.mockImplementation(async () => network(pending));
    seam.failPending = true;
    await expect(f.deliver()).rejects.toThrow("Invoice capture processing failed");
    expect(await f.audits("invoice.capture_review")).toHaveLength(1);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(seam.log).toHaveBeenCalledWith("Pending refund reconciliation write failed", undefined,
      { code: "ERR_PAY_LOG_PENDING_REFUND_PERSIST_FAILED", attempts: 3 });
    expect(JSON.stringify(seam.log.mock.calls)).not.toMatch(/ProviderSecret|private@example.com|LOST/);
    seam.failPending = false;
    await f.deliver();
    expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toMatchObject([
      { stripeRefundId: pending.id, paymentIntentId: f.intent.id, status: "PENDING" },
    ]);
    expect((await f.audits("invoice.payment_rejected"))[0].diff).toEqual({ refundStatus: "pending" });
    expect(seam.refund.mock.calls[1]).toEqual(seam.refund.mock.calls[0]);
  });
}, { runChild: createSetsidPostgresRunner() });
