/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type * as Logger from "@/lib/logger";
import type * as Lifecycle from "@/lib/registration-payment-state";
const seam = vi.hoisted(() => ({ legacy: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma(): never { throw new Error("Root forbidden"); } }));
vi.mock("@/lib/stripe", () => ({ get stripe(): never { throw new Error("Provider forbidden"); } }));
vi.mock("@/lib/registration-payment-state", async original => ({ ...await original<typeof Lifecycle>(), handlePaymentLifecycleEvent: seam.legacy }));
vi.mock("@/lib/logger", async original => ({ ...await original<typeof Logger>(), createLogger: () => ({ error: seam.log }) }));
import { handlePaymentLifecycleEvent } from "@/lib/payments/payment-lifecycle";
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
function fixture() {
  const dispute = { id: "dp_exact", amount: 1000, currency: "usd", status: "won", payment_intent: "pi_exact", charge: "ch_exact" };
  const stripe = { retrieveDispute: vi.fn(async () => dispute), retrieveCharge: vi.fn(async () => ({ id: "ch_exact", payment_intent: "pi_exact" })), retrieveRefund: vi.fn() };
  const result = { handled: true, replayed: false, transitions: [], audits: 1 };
  const invoiceDisputeStore = { classify: vi.fn(async () => "capture" as "capture" | "legacy" | "unknown"), apply: vi.fn(async () => result) };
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
  expect(f.invoiceDisputeStore.classify).not.toHaveBeenCalled();
  expect(f.invoiceDisputeStore.apply).toHaveBeenLastCalledWith(f.dispute, { id: "ch_exact", payment_intent: "pi_exact" }, "evt_exact", "charge.dispute.closed", expect.any(Function));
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
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("With `STRIPE_INVOICE_DUE_DATE_HOLDS=true`, invoice dispute deliveries save exact capture-owned `invoice.dispute_opened` and `invoice.dispute_closed` history even when seats are already frozen or cancelled. A lost close cancels eligible seats even if the open delivery was missed. A won close while another recorded dispute remains open saves history and keeps seats frozen without creating that close's manual-review row. Once all recorded disputes are won, a close with blocked seats creates a bounded manual-review item: clean provider snapshots and absent local refund rows cannot prove every funding capture refund-safe through commit. No approved closure authority exists, so dispute webhooks never restore seats. Appeals freeze access unless local state is already won. Local won is terminal: later reopening observations, including appeals and prevention, save history and durable manual review without changing canonical state or refreezing seats. Prevention otherwise freezes access and records manual review. History actions follow the delivered event type while canonical provider status determines state and seat effects. Cancelled seats, checked-in predecessors, and ambiguous ownership remain manual-only. Refund evidence keeps access blocked for reconciliation even after a failed refund; no automatic refund-inventory restoration or retry worker is enabled. Check-in, transfer, workshop access, and group claims remain unavailable while the seat is frozen or cancelled.");
});

it("wraps asynchronous legacy failure without exposing diagnostics", async () => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); const f = fixture();
  f.invoiceDisputeStore.classify.mockResolvedValue("legacy");
  f.invoiceDisputeStore.apply.mockResolvedValue(null as never);
  f.stripe.retrieveCharge.mockResolvedValue({ id: "ch_exact", payment_intent: "pi_exact", amount: 1000, amount_captured: 1000,
    paid: true, captured: true, currency: "usd", amount_refunded: 0, refunded: false } as never);
  seam.legacy.mockRejectedValue(new Error("private database diagnostics"));
  await expect(handlePaymentLifecycleEvent(f)).rejects.toThrow(/^Invoice dispute processing failed$/);
  expect(seam.log).toHaveBeenCalledWith("Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category: "unexpected" });
  expect(JSON.stringify(seam.log.mock.calls)).not.toContain("private database diagnostics");
});

it("pins the uniform-worker rollout and shared funding-lock contract", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("The owner may enable or roll back the invoice due-date dark flag only when every webhook worker runs the same build. Enabling remains an owner step after Stripe test-mode verification. Capture settlement, refund application, and disputes share the transaction advisory lock on the Stripe invoice ID (namespace 665), with local ownership revalidation and Serializable retries.");
});

it("pins capture-owned ineligible history and unknown correlation policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Capture-owned dispute observations also retain history and a linked `dispute_seat_effects_blocked` manual-review item when registrations are missing, exceed the 500-seat bound, have mismatched payment identities, or the invoice or order is no longer paid. Those deliveries acknowledge replay without changing seats or order state. Ownership still requires valid durable capture and invoice funding evidence. Unknown ownership records one immutable manual-review item per dispute, attributed to `StripeDispute` with validated canonical dispute and available charge and PaymentIntent identifiers. Missing identifiers remain null; it does not assign invoice ownership. Later deliveries re-evaluate current exact capture evidence while preserving the original review. Capture settlement does not replay unknown disputes; automatic reconsideration requires an owner-approved retry or reconciliation boundary.");
});

it("pins exact audit counts and privacy-safe diagnostic policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain('Dispute results count newly created durable audit rows: delivery history, a new canonical state, registration or group evidence, and reviews. Updating an existing canonical state adds no row; exact committed replay returns zero before mutable funding checks. An actual group cancellation has exactly one attributable audit even when all its seats were already cancelled. Only the delivered dispute’s new validated loss can cancel seats or groups; another dispute’s historical loss cannot authorize those effects. Failure diagnostics use only the bounded categories `provider_shape`, `ownership_evidence`, `transaction_conflict`, and `unexpected`, without raw errors or provider identifiers.');
});

it("pins the legacy funding refusal contract", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("When the flag is enabled, receipt-less legacy registrations still use the legacy dispute handler. A won or warning-closed dispute can restore those registrations only with a validated, paid, fully captured Charge in the dispute currency, with zero refunded amount and a false refunded flag. Missing, malformed, unpaid, or incompletely captured funding produces a retryable failure without changing registration or group state or writing a success audit. Valid refunded funding or a currency mismatch records one immutable `restoration_evidence` manual-review item per dispute and acknowledges without restoring seats. A later explicit delivery re-evaluates funding while preserving that first observation. Existing transition-history and group restoration checks still apply. Every supplied non-null Charge invoice must be valid and agree with known legacy orders before routing or acknowledgement; an unknown-ownership invoice claim must resolve locally and must not conflict with a known group payment order. Null or missing invoices retain the legacy path. Exact committed replay also checks any supplied invoice against the original delivery invoice. A missing or null PaymentIntent on either object uses the other validated identity; supplied non-null identities must agree.");
});

it.each(["missing", "null", "expanded"])("passes validated legacy PaymentIntent snapshot for %s dispute identity", async mode => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); const f = fixture();
  if (mode === "missing") Reflect.deleteProperty(f.dispute, "payment_intent");
  if (mode === "null") Reflect.set(f.dispute, "payment_intent", null);
  if (mode === "expanded") Reflect.set(f.dispute, "payment_intent", { id: "pi_exact" });
  f.dispute.status = "needs_response"; f.invoiceDisputeStore.apply.mockResolvedValue(null as never);
  seam.legacy.mockImplementation(async input => {
    expect(await input.stripe.retrieveDispute()).toMatchObject({ payment_intent: "pi_exact" });
    return f.result;
  });
  expect(await handlePaymentLifecycleEvent(f)).toEqual(f.result);
});
