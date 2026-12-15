/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";

afterEach(() => vi.unstubAllEnvs());
it.each([undefined, "", "false", "1", "TRUE", "true"])("requires exact opt-in for capture ownership: %s", value => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", value);
  expect(invoiceDueDateHoldsEnabled()).toBe(value === "true");
});
it("pins the complete organizer capture/refund contract", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Invoice capture ownership remains disabled by default and requires the exact opt-in `STRIPE_INVOICE_DUE_DATE_HOLDS=true`. Newly settled captures record their invoice, order, payment, charge, amount, currency, and capture time together. Already-paid invoices without capture ownership keep the historical refund path after opt-in. Charge refund totals never establish refund success: only the exact current refund can do so. A full succeeded refund cancels eligible capture-owned seats once; an exact failed or canceled status restores only seats still owned by that cancellation, once. Checked-in, disputed, and independently cancelled seats remain protected. Pending, unknown, partial, or mismatched evidence cannot cancel capture-owned seats. Amount or currency drift requires manual review and never requests an automatic refund. Review reasons refresh as conditions change and resolve when corrected. Clean invoice redelivery retrieves up to 20 committed exact refund IDs after clearing capture drift; exceeding that bound requires manual review; applied cancellations and restorations invalidate public remaining-ticket counts without repeating that effect on replay. Unknown provider outcomes are acknowledged for manual review, not automatically retried. Dispute-history and refund-sweep improvements are deferred.");
});

it("pins concurrent drift review and terminal refund ordering policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Capture drift stays in manual review through concurrent refund reviews until a later clean invoice review clears it. For the same refund, a committed failed or canceled status cannot be replaced by a delayed success or pending observation, and a succeeded status cannot regress to pending. Exact failure and cancellation remain recorded during capture drift without changing seats; after a clean invoice review, a matching terminal observation can finish a deferred restoration once.");
});

it("pins first-capture refund reconciliation policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("After first recording capture ownership, invoice settlement rechecks the exact refund outside the settlement transaction. A refund webhook received before ownership exists does not establish that settlement is safe. A full succeeded refund cancels eligible owned seats once, and settlement with refund cancellation refreshes public remaining-ticket counts once. Replaying those refund webhooks or the paid invoice does not repeat seat transitions or count refreshes.");
});

it("pins fully refunded restoration and operational alert policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Failed or canceled refunds do not restore seats when the authoritative charge is fully refunded, including by another refund. Capture-owned restoration checks charge identity and refund totals outside the seat transaction; unavailable or mismatched evidence requires manual review. Failed pending refunds and opened disputes emit error-level operational alerts with the established reconciliation identifiers and no raw provider error text.");
});

it("pins reconciliation ownership and split-refund review policy", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Refund webhooks for rejected invoice or group payments retain pending-refund reconciliation even when no registration stores the payment identity. Succeeded sibling capture refunds share ownership of the original cancellation; restoration also checks their committed state inside the seat transaction. Seats restore once after the last covering refund fails or is canceled and charge evidence permits restoration. Historical payments use the fully refunded charge total to cancel seats even without a unique refund ID. Their audits record the aggregate charge amount without assigning it to an individual refund. Replays do not duplicate seat effects.");
});

it("pins exact refund retention, restoration capacity, and settlement ownership", () => {
  expect(readFileSync("docs/user/organizer.md", "utf8")).toContain("Every exact succeeded refund, including a partial refund observed during capture drift, retains durable status and capture cancellation ownership. Any succeeded sibling or positive provider-refunded amount prevents restoration. Allocation and identity review remain open while money is refunded. Restoration rechecks ticket and event capacity, group-seat revocation, and discount expiry and occupancy in the same serializable transaction; unavailable inventory leaves seats cancelled with a restoration_capacity review. An empty complete refund list with a validated zero-refunded charge is a normal no-op. Capture drift is tied to the settled payment identity, and settlement shares a payment lock with refund ownership selection.");
});
