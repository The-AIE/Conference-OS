/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureBoothLead: vi.fn(),
  tokenFindUnique: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock("@/lib/booth-lead-capture", () => ({
  BADGE_CONSENT_REQUIRED: "consent required",
  BOOTH_AUTH_FAILURE: { error: "auth failed" },
  captureBoothLead: mocks.captureBoothLead,
}));
vi.mock("@/lib/db", () => ({
  prisma: { boothStaffToken: { findUnique: mocks.tokenFindUnique } },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

import { POST } from "../../src/app/api/booth/leads/route";

const TOKEN = "A".repeat(43);

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/booth/leads", {
      method: "POST",
      headers: { "content-type": "application/json", "x-booth-staff-token": TOKEN },
      body: JSON.stringify(body),
    }) as never
  );
}

const MANUAL = {
  deviceFingerprint: "device-a",
  idempotencyKey: "key-1",
  firstName: "Ada",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tokenFindUnique.mockResolvedValue({ id: "tok_1" });
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, limit: 30, remaining: 29 });
  mocks.captureBoothLead.mockResolvedValue({
    ok: true,
    created: true,
    lead: {
      id: "lead_1",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: new Date("2026-11-23T00:00:00Z"),
      firstName: "Ada",
      lastName: null,
      email: null,
      companyName: null,
      jobTitle: null,
    },
  });
});

describe("POST /api/booth/leads", () => {
  it("treats badgeCode: null as manual entry", async () => {
    const response = await post({ ...MANUAL, badgeCode: null });

    expect(response.status).toBe(201);
    expect(mocks.captureBoothLead).toHaveBeenCalledWith(
      expect.objectContaining({ badgeCode: null })
    );
  });

  it("names the field when a badge code is an empty string", async () => {
    const response = await post({ ...MANUAL, badgeCode: "   " });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(JSON.stringify(body)).toMatch(/badgeCode/);
    expect(mocks.captureBoothLead).not.toHaveBeenCalled();
  });

  it("returns 409 when the badge changed mid-save, so a device rescans instead of dropping it", async () => {
    mocks.captureBoothLead.mockResolvedValue({ ok: false, status: 409, error: "Scan again." });

    const response = await post({ ...MANUAL, badgeCode: "cmrppqzc0001abcd1234efgh" });

    expect(response.status).toBe(409);
  });
});
