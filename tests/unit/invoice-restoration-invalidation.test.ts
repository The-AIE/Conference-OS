/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Lifecycle from "@/lib/payments/payment-lifecycle";
import type * as Cache from "@/lib/public-ticket-remaining-cache";
const seam = vi.hoisted(() => ({ lifecycle: vi.fn(), invalidate: vi.fn(), event: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: { webhooks: { constructEvent: seam.event } } }));
vi.mock("@/lib/payments/payment-lifecycle", async original => ({ ...await original<typeof Lifecycle>(),
  handlePaymentLifecycleEvent: seam.lifecycle }));
vi.mock("@/lib/public-ticket-remaining-cache", async original => ({ ...await original<typeof Cache>(),
  invalidatePublicTicketRemainingCounts: seam.invalidate }));
import { POST } from "@/app/api/webhooks/stripe/route";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "unit-webhook-placeholder");
  seam.event.mockReturnValue({ id: "evt_fixture", type: "charge.refunded", data: { object: { id: "ch_fixture" } } });
});
afterEach(() => vi.unstubAllEnvs());
it("publishes a committed batch once when lifecycle also returns its transitions", async () => {
  const transitions = [{ registrationId: "fixture", from: "CANCELLED" as const, to: "CONFIRMED" as const }];
  seam.lifecycle.mockImplementation(async (input: Parameters<typeof Lifecycle.handlePaymentLifecycleEvent>[0]) => {
    await input.onTransitionsCommitted?.(transitions);
    return { handled: true, replayed: false, transitions, audits: 1 };
  });
  const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": "unit-signature-placeholder" }, body: "{}",
  }));
  expect(response.status).toBe(200);
  expect(seam.invalidate).toHaveBeenCalledTimes(1);
});
it.each([true, false])("invalidates committed restoration before later batch failure; committed=%s", async committed => {
  seam.lifecycle.mockImplementation(async (input: Parameters<typeof Lifecycle.handlePaymentLifecycleEvent>[0]) => {
    if (committed) {
      await input.onTransitionsCommitted?.([{ registrationId: "fixture", from: "CANCELLED", to: "CONFIRMED" }]);
      expect(seam.invalidate).toHaveBeenCalledTimes(1);
    }
    throw new Error("Invoice refund processing failed");
  });
  const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": "unit-signature-placeholder" }, body: "{}",
  }));
  expect(response.status).toBe(500);
  expect(seam.invalidate).toHaveBeenCalledTimes(committed ? 1 : 0);
});
