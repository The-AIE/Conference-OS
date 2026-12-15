/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryIdempotencyStore } from "@/lib/idempotency";
import { createMemoryPaymentStateStore, handlePaymentLifecycleEvent } from "@/lib/registration-payment-state";
import { safeLifecycleError } from "@/lib/payments/lifecycle-alerts";
import { handleInvoiceCaptureRefund } from "@/lib/payments/invoice-capture-refund";

const mocks = vi.hoisted(() => ({ pending: vi.fn(), group: vi.fn(), error: vi.fn(), capture: vi.fn(), list: vi.fn(), charge: vi.fn(), review: vi.fn() }));
vi.mock("@/lib/db", () => { const db = {
  auditLog: { findUnique: mocks.capture }, registration: { findFirst: async () => null },
  pendingRefund: { findFirst: mocks.pending }, groupOrder: { findFirst: mocks.group },
  $executeRaw: mocks.review,
  $queryRaw: async () => [{ historical: Boolean(await mocks.pending() || await mocks.group()) }],
}; return { prisma: { ...db, $transaction: (work: (tx: typeof db) => unknown) => work(db) } }; });
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ info: vi.fn(), error: mocks.error }) }));
vi.mock("@/lib/stripe", () => ({ stripe: { refunds: { list: mocks.list }, charges: { retrieve: mocks.charge } } }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it.each(["REGISTRATION", "GROUP_ORDER"].flatMap(subjectKind => ["succeeded", "failed", "canceled"].map(status => ({ subjectKind, status }))))
("reconciles absent registration capture for $subjectKind $status exactly once", async ({ subjectKind, status }) => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
  mocks.pending.mockResolvedValue({ stripeRefundId: "re_rejected" });
  mocks.group.mockResolvedValue(subjectKind === "GROUP_ORDER" ? { id: "group" } : null);
  const store = createMemoryPaymentStateStore([], [{ stripeRefundId: "re_rejected", subjectKind: subjectKind as "REGISTRATION" | "GROUP_ORDER",
    subjectId: "local_subject", eventId: "local_event", status: "PENDING" }]);
  const refund = { id: "re_rejected", status, amount: 2000, charge: null, payment_intent: "pi_rejected", failure_reason: "PrivateProviderText" };
  const stripe = { retrieveRefund: async () => refund, retrieveCharge: vi.fn(), retrieveDispute: vi.fn() };
  const idempotencyStore = createMemoryIdempotencyStore();
  for (const id of ["evt_first", "evt_first", "evt_replay"]) {
    const event = { id, type: status === "failed" ? "refund.failed" : "refund.updated", data: { object: refund } };
    const capture = await handleInvoiceCaptureRefund(event);
    if (capture === null) await handlePaymentLifecycleEvent({ event, store, stripe, idempotencyStore });
  }
  expect(await store.findPendingRefund(refund.id)).toMatchObject({ status: status === "succeeded" ? "SUCCEEDED" : "FAILED" });
  expect(store.refundActivities).toHaveLength(1);
  expect(mocks.error).toHaveBeenCalledTimes(status === "succeeded" ? 0 : 1);
  if (status !== "succeeded") expect(mocks.error).toHaveBeenCalledWith("Pending refund resolved: FAILED — manual reconciliation required", undefined, {
    code: "ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED", stripeEventId: "evt_first", stripeRefundId: refund.id,
    subjectKind, subjectId: "local_subject", eventId: "local_event", failureReason: "refund_failed",
  });
  expect(JSON.stringify(mocks.error.mock.calls)).not.toContain("PrivateProviderText");
});

it("returns group-owned payments without a pending row to the historical resolver", async () => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
  mocks.pending.mockResolvedValue(null); mocks.group.mockResolvedValue({ id: "group" });
  expect(await handleInvoiceCaptureRefund({ id: "evt_group", type: "refund.updated", data: { object: { id: "re_group", payment_intent: "pi_group" } } })).toBeNull();
});

it("accepts the ordinary zero-refund capture without creating review", async () => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
  mocks.capture.mockResolvedValue({ action: "invoice.capture", entityType: "StripeCapture", entityId: "pi_clean", diff: {
    invoiceId: "in_clean", ticketInvoiceId: "invoice", orderId: "order", eventId: "event", paymentId: "pi_clean",
    chargeId: "ch_clean", amountCents: 2000, currency: "usd", capturedAt: Math.floor(Date.now() / 1000),
  } });
  mocks.list.mockResolvedValue({ data: [], has_more: false });
  mocks.charge.mockResolvedValue({ id: "ch_clean", payment_intent: "pi_clean", amount: 2000, currency: "usd", amount_refunded: 0, refunded: false });
  expect(await handleInvoiceCaptureRefund({ id: "evt_clean", type: "charge.refunded", data: { object: {
    id: "ch_clean", payment_intent: "pi_clean",
  } } })).toMatchObject({ transitions: [], audits: 0 });
  expect(mocks.review).not.toHaveBeenCalled();
});

it.each(["Error", "PrismaClientKnownRequestError", "private-sentinel@example.com"])("allowlists diagnostic error class %s without error payloads", name => {
  expect(safeLifecycleError({ name, code: "P2003", message: "PrivateSentinel", stack: "PrivateStackSentinel", metadata: { email: "private-sentinel@example.com" } }))
    .toEqual({ errorName: name.includes("@") ? "UnknownError" : name, prismaCode: "P2003" });
});
