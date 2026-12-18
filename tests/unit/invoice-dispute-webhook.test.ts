/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const seam = vi.hoisted(() => ({ event: vi.fn(), dispute: vi.fn(), charge: vi.fn(), receipt: vi.fn(), transaction: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { findUnique: seam.receipt }, $transaction: seam.transaction } }));
vi.mock("@/lib/stripe", () => ({ stripe: { webhooks: { constructEvent: seam.event }, disputes: { retrieve: seam.dispute }, charges: { retrieve: seam.charge } } }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: seam.log, debug: vi.fn() }) }));
import { POST } from "@/app/api/webhooks/stripe/route";
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
it.each(["provider_shape", "ownership_evidence", "transaction_conflict", "unexpected"])("preserves bounded %s markers across the service and public webhook", async category => {
  vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true"); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
  const canary = "private-canary-subject-and-stack";
  seam.event.mockReturnValue({ id: "evt_private", type: "charge.dispute.created", data: { object: { id: "dp_private" } } });
  seam.dispute.mockResolvedValue({ id: "dp_private", charge: "ch_private", payment_intent: "pi_private", amount: 1000, currency: "usd", status: "needs_response" });
  seam.charge.mockResolvedValue({ id: "ch_private", payment_intent: "pi_private" });
  seam.receipt.mockResolvedValue(null);
  if (category === "provider_shape") seam.dispute.mockResolvedValue({ id: "dp_private", status: canary });
  if (category === "ownership_evidence") seam.receipt.mockImplementation(async ({ where }) => where.id.startsWith("stripe-invoice-capture") ? { id: where.id, diff: { private: canary } } : null);
  if (category === "transaction_conflict") seam.transaction.mockRejectedValue(Object.assign(new Error(canary), { code: "P2034" }));
  if (category === "unexpected") seam.dispute.mockRejectedValue(new Error(canary));
  const response = await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "synthetic" } }));
  expect(response.status).toBe(500);
  expect(seam.log).toHaveBeenCalledWith("Invoice dispute processing failed", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category });
  expect(seam.log).toHaveBeenCalledWith("Failed to apply Stripe payment lifecycle event", undefined, { code: "PAY_INVOICE_DISPUTE_FAILED", category, eventType: "charge.dispute.created" });
  expect(JSON.stringify([seam.log.mock.calls, await response.json()])).not.toMatch(/private|evt_|dp_|ch_|pi_|stack/);
  if (category === "transaction_conflict") expect(seam.transaction.mock.calls.length).toBeGreaterThan(1);
});
