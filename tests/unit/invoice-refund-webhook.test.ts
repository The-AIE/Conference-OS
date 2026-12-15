/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Logger from "@/lib/logger";
const seam = vi.hoisted(() => ({ event: vi.fn(), refund: vi.fn(), review: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { upsert: seam.review } } }));
vi.mock("@/lib/stripe", () => ({ stripe: { webhooks: { constructEvent: seam.event }, refunds: { retrieve: seam.refund } } }));
vi.mock("@/lib/logger", async original => ({ ...await original<typeof Logger>(),
  createLogger: () => ({ info: seam.log, warn: seam.log, error: seam.log, debug: seam.log }) }));
import { POST } from "@/app/api/webhooks/stripe/route";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "unit-webhook-placeholder");
  seam.event.mockReturnValue({ id: "evt_fixture", type: "refund.updated", data: { object: { id: "re_fixture" } } });
});
afterEach(() => vi.unstubAllEnvs());
it.each(["provider", "parsing", "persistence"])("returns retryable HTTP 500 for %s failure without provider diagnostics", async failure => {
  if (failure === "provider") seam.refund.mockRejectedValue(new Error("ProviderSecret private@example.com +15555550123"));
  if (failure === "parsing") seam.refund.mockResolvedValue({ id: "private@example.com ProviderSecret" });
  if (failure === "persistence") {
    seam.event.mockReturnValue({ id: "evt_fixture", type: "refund.updated", data: { object: { id: "bad" } } });
    seam.review.mockRejectedValue(new Error("ProviderSecret private@example.com"));
  }
  const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": "unit-signature-placeholder" }, body: "{}",
  }));
  expect(response.status).toBe(500);
  const logs = JSON.stringify(seam.log.mock.calls);
  for (const value of ["ProviderSecret", "private@example.com", "+15555550123", "evt_fixture", "re_fixture"]) expect(logs).not.toContain(value);
  expect(seam.log).toHaveBeenCalledWith("Failed to apply Stripe payment lifecycle event", undefined,
    { code: "PAY_INVOICE_REFUND_FAILED", eventType: "refund.updated" });
  expect(await response.json()).toMatchObject({ error: "Failed to apply payment lifecycle event" });
});
