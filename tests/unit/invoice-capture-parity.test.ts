/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createInvoiceDisputeStore } from "@/lib/payments/dispute-state";
import { createInvoiceRefundStore } from "@/lib/payments/invoice-refund-store";
import { captureId } from "@/lib/payments/invoice-capture-evidence";

function fixture() {
  const capture = { paymentId: "pi_primary", chargeId: "ch_primary", invoiceId: "in_owned", ticketInvoiceId: "invoice",
    orderId: "order", eventId: "event", amountCents: 1000, currency: "usd", capturedAt: 1700000000 };
  const receipt = (diff: typeof capture) => ({ id: captureId(diff.paymentId), action: "invoice.capture", entityType: "StripeCapture", entityId: diff.paymentId, diff });
  const rows = [receipt(capture), receipt({ ...capture, paymentId: "pi_sibling", chargeId: "ch_sibling" })];
  const invoice = { ticketOrderId: "order", amountCents: 2000, currency: "usd", status: "PAID",
    ticketOrder: { eventId: "event", stripeInvoiceId: "in_owned", currency: "usd", amountCents: 2000, paymentStatus: "PAID" } };
  const writes: unknown[] = [];
  const write = vi.fn(async (input: unknown) => { writes.push(input); return { count: 1 }; });
  const tx = { $executeRaw: vi.fn(), auditLog: {
    findUnique: vi.fn(async ({ where }) => where.id === captureId(capture.paymentId) ? receipt(capture) : null),
    findMany: vi.fn(async ({ where, take }) => { if (where.action === "invoice.capture" || where.OR) { expect(take).toBe(where.OR ? 121 : 21); return rows; } return []; }),
    create: write, upsert: vi.fn(async (input) => { await write(input); return input.create; }), createMany: write,
  }, ticketInvoice: { findUnique: vi.fn(async () => invoice) }, pendingRefund: { findUnique: vi.fn(async () => null) },
  registration: { findMany: vi.fn(async () => [{ id: "seat", stripePaymentId: capture.paymentId, status: "CONFIRMED" }]), updateMany: vi.fn(async (input: unknown) => write(input)) },
  groupSeat: { findMany: vi.fn(async () => []) } };
  const db = { ...tx, $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  const run = (consumer: string) => consumer === "refund" ? createInvoiceRefundStore(db).apply(capture, {
    id: "re_owned", charge: capture.chargeId, payment_intent: capture.paymentId, amount: 100, currency: "usd", status: "pending",
  }, "evt_owned") : createInvoiceDisputeStore(db).apply({ id: "dp_owned", charge: capture.chargeId, payment_intent: capture.paymentId,
    amount: 1000, currency: "usd", status: "needs_response" }, { id: capture.chargeId, payment_intent: capture.paymentId,
    amount: 1000, amount_captured: 1000, currency: "usd", paid: true, captured: true, amount_refunded: 0, refunded: false },
  "evt_owned", "charge.dispute.created", { has_more: false, data: [{ id: "inpay_owned", object: "invoice_payment", invoice: "in_owned",
    payment: { type: "payment_intent", payment_intent: capture.paymentId }, status: "paid", amount_paid: 1000, currency: "usd" }] });
  return { capture, rows, invoice, writes, run, receipt, tx, db };
}
for (const consumer of ["refund", "dispute"]) {
  it(`accepts identical valid sibling evidence in ${consumer} capture inventory`, async () => {
    const f = fixture(); await f.run(consumer); expect(f.writes.length).toBeGreaterThan(0);
  });
  it.each(["row id", "entity type", "entity id", "action", "distinct charge", "count", "sum", "amount", "currency",
    "orderId", "eventId", "ticketInvoiceId", "invoiceId", "order amount", "order currency"])(`rejects %s in ${consumer} capture inventory`, async mode => {
    const f = fixture(), row = f.rows[1];
    if (mode === "row id") row.id = "foreign";
    else if (mode === "entity type") row.entityType = "Registration";
    else if (mode === "entity id") row.entityId = "pi_other";
    else if (mode === "action") row.action = "other";
    else if (mode === "distinct charge") row.diff.chargeId = f.capture.chargeId;
    else if (mode === "count") for (let n = 0; n < 19; n++) f.rows.push(f.receipt({ ...f.capture, paymentId: `pi_extra${n}`, chargeId: `ch_extra${n}`, amountCents: 0 }));
    else if (mode === "sum") row.diff.amountCents = 999;
    else if (mode === "amount") { row.diff.amountCents = -1; f.invoice.amountCents = f.invoice.ticketOrder.amountCents = 999; }
    else if (mode === "currency") row.diff.currency = "eur";
    else if (mode === "order amount") f.invoice.ticketOrder.amountCents++;
    else if (mode === "order currency") f.invoice.ticketOrder.currency = "eur";
    else Reflect.set(row.diff, mode, mode === "invoiceId" ? "in_foreign" : "foreign");
    await expect(f.run(consumer)).rejects.toThrow(); expect(f.writes).toEqual([]);
  });
}

it.each(["deleted", "mismatched", "unpaid"])("acknowledges positively owned disputes with %s seats for review", async mode => {
  const f = fixture();
  if (mode === "deleted") f.tx.registration.findMany.mockResolvedValue([]);
  if (mode === "mismatched") f.tx.registration.findMany.mockResolvedValue([{ id: "seat", stripePaymentId: "pi_later", status: "CONFIRMED" }]);
  if (mode === "unpaid") f.invoice.status = "VOID";
  expect(await f.run("dispute")).toEqual({ handled: true, replayed: false, transitions: [], audits: 3 });
  expect(f.writes).toContainEqual({ data: { id: "invoice-dispute-delivery:evt_owned", actorType: "SYSTEM", actorId: "stripe",
    action: "invoice.dispute_opened", entityType: "TicketInvoice", entityId: "invoice", diff: { ...f.capture,
      disputeId: "dp_owned", status: "needs_response", disputeAmountCents: 1000, disputeCurrency: "usd" } } });
  expect(f.writes).toContainEqual({ data: { id: "invoice-dispute-review:invoice-dispute-delivery:evt_owned", actorType: "SYSTEM", actorId: "stripe",
    action: "invoice.dispute_review", entityType: "TicketInvoice", entityId: "invoice", diff: {
      disposition: "manual_review", reason: "dispute_seat_effects_blocked", historyId: "invoice-dispute-delivery:evt_owned" } } });
  expect(f.tx.registration.updateMany).not.toHaveBeenCalled();
});
it.each([0, 501])("keeps exact unknown dispute identifiers with %s candidate seats", async count => {
  const f = fixture(); f.tx.auditLog.findUnique.mockResolvedValue(null);
  f.tx.registration.findMany.mockResolvedValue(Array.from({ length: count }, () => ({ id: "seat", stripePaymentId: f.capture.paymentId, status: "CONFIRMED" })));
  expect(await f.run("dispute")).toEqual({ handled: true, replayed: false, transitions: [], audits: 1 });
  expect(f.writes).toEqual([{ where: { id: "invoice-dispute-unmapped:dp_owned" }, update: {}, create: {
    id: "invoice-dispute-unmapped:dp_owned", actorType: "SYSTEM", actorId: "stripe", action: "invoice.dispute_review",
    entityType: "StripeDispute", entityId: "dp_owned", diff: { reason: "dispute_ownership_unknown", disposition: "manual_review",
      disputeId: "dp_owned", chargeId: "ch_primary", paymentId: "pi_primary" } } }]);
  expect(f.tx.registration.findMany).toHaveBeenCalledWith({ where: { stripePaymentId: f.capture.paymentId }, select: { ticketOrderId: true, ticketOrder: { select: { stripeInvoiceId: true } } }, take: 501 });
});

it.each((["classify", "apply"] as const).flatMap(caller => ["row id", "action", "entity type", "entity id", "schema", "payment binding"].map(mode => ({ caller, mode }))))("rejects $mode at the $caller receipt boundary", async ({ caller, mode }) => {
  const f = fixture(), row = f.receipt({ ...f.capture });
  if (mode === "row id") row.id = "foreign";
  if (mode === "action") row.action = "other";
  if (mode === "entity type") row.entityType = "Registration";
  if (mode === "entity id") row.entityId = "pi_other";
  if (mode === "schema") row.diff.amountCents = -1;
  if (mode === "payment binding") { row.diff.paymentId = row.entityId = "pi_other"; row.id = captureId(row.entityId); }
  f.tx.auditLog.findUnique.mockImplementation(async ({ where }) => where.id === captureId(f.capture.paymentId) ? row : null);
  await expect(caller === "classify" ? createInvoiceDisputeStore(f.db).classify(f.capture.paymentId) : f.run("dispute")).rejects.toThrow();
  expect(f.writes).toEqual([]);
  expect(f.tx.$executeRaw).not.toHaveBeenCalled();
});
it("revalidates exact local receipt membership after the shared funding lock", async () => {
  const f = fixture();
  f.tx.$executeRaw.mockImplementation(async () => { f.rows[0] = { ...f.rows[0], diff: { ...f.rows[0].diff, capturedAt: 1700000001 } }; });
  await expect(f.run("dispute")).rejects.toThrow();
  expect(f.writes).toEqual([]);
});
