/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import * as Audit from "@/lib/payments/payment-audit";
vi.mock("@/lib/payments/payment-audit", async original => {
  const actual = await original<typeof Audit>();
  return { ...actual, paymentAuditData: vi.fn(actual.paymentAuditData), disputeReviewId: vi.fn(actual.disputeReviewId) };
});
import { createInvoiceDisputeStore } from "@/lib/payments/dispute-state";
import { createInvoiceRefundStore } from "@/lib/payments/invoice-refund-store";

it("pins the shared payment audit row and canonical dispute review ID without altering its diff", () => {
  const diff = { eventId: "event", disposition: "manual_review", historyId: "invoice-dispute-delivery:evt_contract" };
  const id = Audit.disputeReviewId(diff.historyId);
  expect(id).toBe("invoice-dispute-review:invoice-dispute-delivery:evt_contract");
  const expected = { id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.dispute_review", entityType: "TicketInvoice", entityId: "invoice", diff };
  expect(Audit.paymentAuditData(id, expected.action, "invoice", diff)).toEqual(expected);
  expect(Audit.paymentAuditData(id, expected.action, { ticketInvoiceId: "invoice" }, diff)).toEqual(expected);
});
it.each(["refund", "dispute"])("constructs %s review rows through the shared factory with unchanged identity and scope", async consumer => {
  vi.mocked(Audit.paymentAuditData).mockClear();
  const rows: unknown[] = [];
  const tx = { auditLog: { findMany: vi.fn(async () => []), createMany: vi.fn(async ({ data }) => { rows.push(...data); return { count: data.length }; }), findUnique: vi.fn(async () => null), upsert: vi.fn(async ({ create }) => { rows.push(create); return create; }) },
    registration: { findMany: vi.fn(async () => []) } };
  const db = { ...tx, $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  if (consumer === "refund") await createInvoiceRefundStore(db).review("contract", "refund_capture_missing");
  else await createInvoiceDisputeStore(db).apply({ id: "dp_contract", status: "won", amount: 100, currency: "usd", charge: "ch_contract" },
    { id: "ch_contract", payment_intent: "pi_contract" }, "evt_contract", "charge.dispute.closed", null);
  const expected = { id: consumer === "refund" ? `invoice-refund-review:${createHash("sha256").update("contract").digest("hex")}` : "invoice-dispute-unmapped:dp_contract",
    actorType: "SYSTEM", actorId: "stripe", action: `invoice.${consumer}_review`, entityType: consumer === "refund" ? "TicketInvoice" : "StripeDispute", entityId: consumer === "refund" ? "unmapped" : "dp_contract",
    diff: consumer === "refund" ? { reason: "refund_capture_missing", disposition: "manual_review", candidateRegistrationIds: [] } : {
      reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: "dp_contract", chargeId: "ch_contract", paymentId: "pi_contract" } };
  expect(rows).toEqual([expected]);
  expect(Audit.paymentAuditData).toHaveBeenCalledExactlyOnceWith(expected.id, expected.action, expected.entityId, expected.diff);
  if (consumer === "refund") expect(tx.auditLog.upsert).toHaveBeenCalledExactlyOnceWith({ where: { id: expected.id }, update: {}, create: expected });
  else expect(tx.auditLog.upsert).toHaveBeenCalledExactlyOnceWith({ where: { id: expected.id }, update: {}, create: expected });
});
it.each(["dispute_terminal_reopen", "dispute_seat_effects_blocked", "dispute_restoration_blocked"])("uses the canonical review ID and invoice scope for %s", async reason => {
  vi.mocked(Audit.paymentAuditData).mockClear(); vi.mocked(Audit.disputeReviewId).mockClear();
  const capture = { invoiceId: "in_contract", paymentId: "pi_contract", chargeId: "ch_contract", ticketInvoiceId: "invoice",
    orderId: "order", eventId: "event", amountCents: 100, currency: "usd", capturedAt: 1700000000 };
  const previous = { ...capture, disputeId: "dp_contract", status: "won", disputeAmountCents: 100 };
  const receipt = { id: "stripe-invoice-capture:pi_contract", action: "invoice.capture", entityType: "StripeCapture", entityId: "pi_contract", diff: capture };
  const state = { id: "invoice-dispute-state:dp_contract", action: "invoice.dispute_state", entityType: "TicketInvoice", entityId: "invoice", diff: previous };
  const rows: unknown[] = [];
  const tx = { $executeRaw: vi.fn(), auditLog: {
    findUnique: vi.fn(async ({ where }) => where.id === receipt.id ? receipt : reason === "dispute_terminal_reopen" && where.id === state.id ? state : null),
    findMany: vi.fn(async ({ where }) => where.action === "invoice.capture" ? [receipt] : reason === "dispute_terminal_reopen" ? [state] : []),
    create: vi.fn(async ({ data }) => { rows.push(data); }), upsert: vi.fn(async ({ create }) => { rows.push(create); return create; }),
  }, ticketInvoice: { findUnique: vi.fn(async () => ({ ticketOrderId: "order", amountCents: 100, currency: "usd", status: "PAID",
    ticketOrder: { eventId: "event", stripeInvoiceId: "in_contract", amountCents: 100, currency: "usd", paymentStatus: "PAID" } })) },
  registration: { findMany: vi.fn(async () => reason === "dispute_seat_effects_blocked" ? [] : [{ id: "seat", status: "CANCELLED", stripePaymentId: "pi_contract" }]) } };
  const db = { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  await createInvoiceDisputeStore(db).apply({ id: "dp_contract", charge: "ch_contract", amount: 100, currency: "usd",
    status: reason === "dispute_terminal_reopen" ? "needs_response" : "won" }, { id: "ch_contract", payment_intent: "pi_contract",
    amount: 100, amount_captured: 100, currency: "usd", paid: true, captured: true, amount_refunded: 0, refunded: false },
  "evt_contract", "charge.dispute.closed", { has_more: false, data: [{ id: "inpay_contract", object: "invoice_payment", invoice: "in_contract",
    payment: { type: "payment_intent", payment_intent: "pi_contract" }, status: "paid", amount_paid: 100, currency: "usd" }] });
  const historyId = "invoice-dispute-delivery:evt_contract", id = `invoice-dispute-review:${historyId}`;
  const diff = { disposition: "manual_review", reason, historyId, ...(reason === "dispute_restoration_blocked" ? {
    ticketInvoiceId: "invoice", orderId: "order", eventId: "event", registrationIds: ["seat"] } : {}) };
  expect(Audit.disputeReviewId).toHaveBeenCalledExactlyOnceWith(historyId);
  expect(Audit.paymentAuditData).toHaveBeenCalledWith(id, "invoice.dispute_review", capture, diff);
  expect(rows).toContainEqual({ id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.dispute_review", entityType: "TicketInvoice", entityId: "invoice", diff });
});
it("preserves refund review capture scoping and candidate evidence through the shared helper", async () => {
  const capture = { invoiceId: "in_contract", paymentId: "pi_contract", chargeId: "ch_contract", ticketInvoiceId: "invoice",
    orderId: "order", eventId: "event", amountCents: 100, currency: "usd", capturedAt: 1700000000 };
  const upsert = vi.fn(), db = { auditLog: { upsert } } as unknown as PrismaClient;
  await createInvoiceRefundStore(db).review("contract", "refund_application_failed", capture, ["seat"]);
  const id = `invoice-refund-review:${createHash("sha256").update("contract").digest("hex")}`;
  expect(upsert).toHaveBeenCalledExactlyOnceWith({ where: { id }, update: {}, create: { id, actorType: "SYSTEM", actorId: "stripe",
    action: "invoice.refund_review", entityType: "TicketInvoice", entityId: "invoice", diff: { reason: "refund_application_failed",
      disposition: "manual_review", candidateRegistrationIds: ["seat"], ticketInvoiceId: "invoice", orderId: "order", eventId: "event" } } });
});
