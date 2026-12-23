/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InvoiceRefundStore } from "@/lib/payments/invoice-refund-store";
import type * as Lifecycle from "@/lib/registration-payment-state";
const seam = vi.hoisted(() => ({ legacy: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma(): never { throw new Error("Global store forbidden"); } }));
vi.mock("@/lib/stripe", () => ({ get stripe(): never { throw new Error("Global reader forbidden"); } }));
vi.mock("@/lib/registration-payment-state", async original => ({ ...await original<typeof Lifecycle>(), handlePaymentLifecycleEvent: seam.legacy }));
import { createMemoryPaymentStateStore } from "@/lib/registration-payment-state";
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";

beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); });
afterEach(() => vi.unstubAllEnvs());
function fixture(status = "succeeded") {
  const pending = { stripeRefundId: "re_tracked", subjectKind: "REGISTRATION" as const,
    subjectId: "subject", eventId: "event", status: "PENDING" as const };
  const store = createMemoryPaymentStateStore([], [pending]);
  const refund = { id: pending.stripeRefundId, amount: 1000, currency: "usd", status, charge: "ch_tracked", payment_intent: "pi_tracked" as string | null };
  const invoiceRefundStore = { findCapture: vi.fn().mockResolvedValue({ capture: null, historical: false, tracked: pending, candidateRegistrationIds: [] }),
    apply: vi.fn(), review: vi.fn() } satisfies InvoiceRefundStore;
  const stripe = { retrieveRefund: vi.fn(async () => refund), retrieveCharge: vi.fn(async () => ({ id: "ch_tracked", payment_intent: "pi_tracked" })) };
  const input = { event: { id: "evt_tracked", type: "refund.updated", data: { object: refund } }, store, invoiceRefundStore, stripe };
  return { input, refund, pending };
}
it("keeps committed observations successful when publication fails without a false application review", async () => {
  const { input } = fixture("failed");
  const capture = { invoiceId: "in_fixture", paymentId: "pi_tracked", chargeId: "ch_tracked", ticketInvoiceId: "invoice",
    orderId: "order", eventId: "event", amountCents: 1000, currency: "usd", capturedAt: 1700000000 };
  input.invoiceRefundStore.findCapture.mockResolvedValue({ capture, historical: false, candidateRegistrationIds: [] });
  input.stripe.retrieveCharge.mockResolvedValue({ id: capture.chargeId, payment_intent: capture.paymentId,
    ...{ amount: 1000, amount_captured: 1000, currency: "usd", paid: true, captured: true } });
  const transitions = [{ registrationId: "subject", from: "CANCELLED", to: "CONFIRMED" }];
  input.invoiceRefundStore.apply.mockResolvedValueOnce({ applied: true, transitions }).mockResolvedValue({ applied: false, transitions: [] });
  const onTransitionsCommitted = vi.fn().mockRejectedValue(new Error("private publication detail"));
  expect(await handlePaymentLifecycleEvent({ ...input, onTransitionsCommitted })).toMatchObject({ audits: 1, transitions, replayed: false });
  expect(input.invoiceRefundStore.review).not.toHaveBeenCalled();
  expect(await handlePaymentLifecycleEvent({ ...input, onTransitionsCommitted })).toMatchObject({ audits: 0, transitions: [], replayed: true });
  expect(onTransitionsCommitted).toHaveBeenCalledTimes(1);
});
it("publishes legacy transitions through the same single callback", async () => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "false");
  const { input } = fixture();
  const result = { handled: true, replayed: false, transitions: [{ registrationId: "subject", from: "CONFIRMED", to: "CANCELLED" }], audits: 1 };
  seam.legacy.mockResolvedValue(result);
  const onTransitionsCommitted = vi.fn();
  expect(await handlePaymentLifecycleEvent({ ...input, onTransitionsCommitted })).toBe(result);
  expect(onTransitionsCommitted).toHaveBeenCalledExactlyOnceWith(result.transitions);
});
it.each(["succeeded", "failed", "canceled", "pending", "requires_action"])("routes exact tracked %s only through the injected terminal resolver", async status => {
  const { input } = fixture(status);
  await handlePaymentLifecycleEvent(input);
  expect(input.store.pendingRefunds[0]).toMatchObject({ status: status === "succeeded" ? "SUCCEEDED" :
    ["failed", "canceled"].includes(status) ? "FAILED" : "PENDING" });
  expect(input.store.refundActivities).toHaveLength(["pending", "requires_action"].includes(status) ? 0 : 1);
  expect(input.invoiceRefundStore.apply).not.toHaveBeenCalled();
  expect(seam.legacy).not.toHaveBeenCalled();
});
it("uses the validated charge PaymentIntent only when the refund identity is absent", async () => {
  const { input, refund } = fixture(); refund.payment_intent = null;
  await handlePaymentLifecycleEvent(input);
  expect(input.invoiceRefundStore.findCapture).toHaveBeenCalledWith({ paymentId: "pi_tracked", chargeId: "ch_tracked", refundId: "re_tracked", invoiceId: null });
  refund.payment_intent = "pi_other";
  await expect(handlePaymentLifecycleEvent(input)).rejects.toThrow("Invoice refund processing failed");
  expect(input.invoiceRefundStore.findCapture).toHaveBeenCalledTimes(1);
});
it.each(["missing", "foreign", "resolver"])("fails closed on %s injected lifecycle authority and permits a repaired retry", async failure => {
  const { input } = fixture();
  const resolver = vi.spyOn(input.store, "resolvePendingRefund");
  if (failure === "missing") vi.spyOn(input.store, "findPendingRefund").mockResolvedValueOnce(null);
  if (failure === "foreign") vi.spyOn(input.store, "findPendingRefund").mockResolvedValueOnce({ ...input.store.pendingRefunds[0], subjectId: "foreign" });
  if (failure === "resolver") resolver.mockRejectedValueOnce(new Error("private provider detail"));
  await expect(handlePaymentLifecycleEvent(input)).rejects.toThrow("Invoice refund processing failed");
  expect(input.store.pendingRefunds[0].status).toBe("PENDING");
  expect(input.store.refundActivities).toEqual([]);
  await handlePaymentLifecycleEvent(input);
  expect(input.store.pendingRefunds[0].status).toBe("SUCCEEDED");
  expect(input.store.refundActivities).toHaveLength(1);
  expect(seam.legacy).not.toHaveBeenCalled();
});
it("rejects a foreign refund identity returned by the injected ownership store", async () => {
  const { input, pending } = fixture();
  input.invoiceRefundStore.findCapture.mockResolvedValueOnce({ capture: null, historical: false,
    tracked: { ...pending, stripeRefundId: "re_foreign" }, candidateRegistrationIds: [] });
  await expect(handlePaymentLifecycleEvent(input)).rejects.toThrow("Invoice refund processing failed");
  expect(input.store.pendingRefunds[0].status).toBe("PENDING");
  expect(input.store.refundActivities).toEqual([]);
});
it("refuses a partial store injection on the tracked route", async () => {
  const { input } = fixture();
  await expect(handlePaymentLifecycleEvent({ ...input, store: undefined })).rejects.toThrow("Invoice refund processing failed");
  expect(input.store.pendingRefunds[0].status).toBe("PENDING");
  expect(seam.legacy).not.toHaveBeenCalled();
});
it.each([undefined, "false", "TRUE"])("delegates the original flag-off input untouched for %s", async flag => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
  const { input } = fixture(); const result = { handled: true, replayed: false, transitions: [], audits: 0 };
  seam.legacy.mockResolvedValue(result);
  expect(await handlePaymentLifecycleEvent(input)).toBe(result);
  expect(seam.legacy).toHaveBeenCalledExactlyOnceWith(input);
  expect(input.stripe.retrieveRefund).not.toHaveBeenCalled();
  expect(input.invoiceRefundStore.findCapture).not.toHaveBeenCalled();
});

it("keeps closed-inventory restoration outside the production payment exports", async () => {
  expect(await import("@/lib/payments/invoice-refund-store")).not.toHaveProperty("createClosedInventoryRefundStore");
  expect(await import("@/lib/payments/invoice-seat-restoration")).not.toHaveProperty("restoreInvoiceSeats");
});
