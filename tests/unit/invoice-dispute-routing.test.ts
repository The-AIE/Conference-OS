/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type * as Lifecycle from "@/lib/registration-payment-state";
const seam = vi.hoisted(() => ({ legacy: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma(): never { throw new Error("Root forbidden"); } }));
vi.mock("@/lib/stripe", () => ({ get stripe(): never { throw new Error("Provider forbidden"); } }));
vi.mock("@/lib/registration-payment-state", async original => ({ ...await original<typeof Lifecycle>(), handlePaymentLifecycleEvent: seam.legacy }));
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
function fixture() {
  const dispute = { id: "dp_exact", amount: 1000, status: "won", payment_intent: "pi_exact", charge: "ch_exact" };
  const stripe = { retrieveDispute: vi.fn(async () => dispute), retrieveCharge: vi.fn(async () => ({ id: "ch_exact" })), retrieveRefund: vi.fn() };
  const result = { handled: true, replayed: false, transitions: [], audits: 1 };
  const invoiceDisputeStore = { apply: vi.fn(async () => result) };
  return { dispute, stripe, result, invoiceDisputeStore,
    event: { id: "evt_exact", type: "charge.dispute.closed", data: { object: { id: dispute.id } } } };
}
it.each(["", "false", "TRUE"])("keeps the dispute opt-in off for %s", async flag => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", flag);
  const f = fixture(); seam.legacy.mockResolvedValue(f.result);
  expect(await handlePaymentLifecycleEvent(f)).toEqual(f.result);
  expect(seam.legacy).toHaveBeenCalledWith(f); expect(f.stripe.retrieveDispute).not.toHaveBeenCalled();
  expect(f.invoiceDisputeStore.apply).not.toHaveBeenCalled();
});
it("acknowledges an opted-in dispute only after its durable store completes", async () => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); const f = fixture();
  f.invoiceDisputeStore.apply.mockRejectedValueOnce(new Error("private provider detail"));
  await expect(handlePaymentLifecycleEvent(f)).rejects.toThrow("Invoice dispute processing failed");
  expect(seam.legacy).not.toHaveBeenCalled();
  expect(await handlePaymentLifecycleEvent(f)).toEqual(f.result);
  expect(f.invoiceDisputeStore.apply).toHaveBeenLastCalledWith(f.dispute, { id: "ch_exact" }, "evt_exact");
});
it.each(["dispute", "charge", "status", "reader"])("rejects %s evidence before writing history", async mode => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); const f = fixture();
  if (mode === "dispute") f.dispute.id = "dp_foreign";
  if (mode === "charge") f.dispute.charge = "private text";
  if (mode === "status") f.dispute.status = "private text";
  if (mode === "reader") f.stripe.retrieveDispute.mockRejectedValue(new Error("private text"));
  await expect(handlePaymentLifecycleEvent(f)).rejects.toThrow("Invoice dispute processing failed");
  expect(f.invoiceDisputeStore.apply).not.toHaveBeenCalled(); expect(seam.legacy).not.toHaveBeenCalled();
});
it("documents the exact default-off dispute and manual-restoration policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("With `STRIPE_INVOICE_DUE_DATE_HOLDS=true`, invoice dispute deliveries save exact capture-owned `invoice.dispute_opened` and `invoice.dispute_closed` history even when seats are already frozen or cancelled. A lost close cancels eligible seats even if the open delivery was missed. A won close remains recorded while another dispute blocks access. Frozen seats return to their audited confirmed or group-reserved status only after all recorded disputes are won, with no recorded refund or charge refund evidence and no later cancellation or group revocation. Cancelled seats, checked-in predecessors, and ambiguous ownership remain manual-only. Refund evidence keeps access blocked for reconciliation even after a failed refund; no automatic refund-inventory restoration or retry worker is enabled. Check-in, transfer, workshop access, and group claims remain unavailable while the seat is frozen or cancelled.");
});
