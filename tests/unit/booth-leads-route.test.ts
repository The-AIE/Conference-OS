/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as BoothLeadCapture from "@/lib/booth-lead-capture";

const mocks = vi.hoisted(() => ({
  captureBoothLead: vi.fn(),
  tokenFindUnique: vi.fn(),
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));

vi.mock("@/lib/booth-lead-capture", async (importOriginal) => {
  const actual = await importOriginal<typeof BoothLeadCapture>();
  return {
    BADGE_CONSENT_REQUIRED: "consent required",
    BOOTH_AUTH_FAILURE: { error: "auth failed" },
    captureBoothLead: mocks.captureBoothLead,
    isBadgeCodeShape: actual.isBadgeCodeShape,
  };
});
vi.mock("@/lib/db", () => ({
  prisma: { boothStaffToken: { findUnique: mocks.tokenFindUnique } },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: mocks.rateLimitResponse,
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

const BADGE_CODE = "cmrppqzc0001abcd1234efgh";

const MANUAL = {
  deviceFingerprint: "device-a",
  idempotencyKey: "key-1",
  firstName: "Ada",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimitResponse.mockImplementation(() => new Response(null, { status: 429 }));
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

    // A badge scan sends the code alone: no contact fields.
    const response = await post({ deviceFingerprint: "device-a", idempotencyKey: "key-1", badgeCode: BADGE_CODE });

    expect(response.status).toBe(409);
    expect(mocks.captureBoothLead).toHaveBeenCalledWith(
      expect.objectContaining({
        badgeCode: BADGE_CODE,
        contact: { firstName: null, lastName: null, email: null, companyName: null, jobTitle: null },
      })
    );
  });

  it("answers a scan that saved nothing with 200 and success: false, never a lead", async () => {
    mocks.captureBoothLead.mockResolvedValue({ ok: false, consentRequired: true, error: "consent required" });

    const response = await post({ deviceFingerprint: "device-a", idempotencyKey: "key-1", badgeCode: BADGE_CODE });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: false,
      created: false,
      lead: null,
      consentRequired: true,
      message: "consent required",
    });
  });

  it("rejects a badge code without a badge code's shape, naming the field", async () => {
    // An email address, a code too short to be a badge, and a JSON payload.
    for (const badgeCode of ["ada@example.com", "abc", '{"name":"Ada"}']) {
      const response = await post({ deviceFingerprint: "device-a", idempotencyKey: "key-1", badgeCode });

      expect(response.status, badgeCode).toBe(422);
      expect(JSON.stringify(await response.json()), badgeCode).toMatch(/badgeCode/);
    }
    expect(mocks.tokenFindUnique).not.toHaveBeenCalled();
    expect(mocks.captureBoothLead).not.toHaveBeenCalled();
  });

  it("counts a malformed body against the token's rate, without any database read", async () => {
    const response = await post({ ...MANUAL, badgeCode: "BEGIN:VCARD\nFN:Ada Lovelace\nEND:VCARD" });

    expect(response.status).toBe(422);
    // Counted by a 64-bit prefix of the token's hash, so no token lookup was
    // needed and the full hash (the token's lookup key) is never stored.
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: "booth:lead-capture", key: expect.stringMatching(/^token:[0-9a-f]{16}$/) })
    );
    expect(mocks.tokenFindUnique).not.toHaveBeenCalled();
    expect(mocks.captureBoothLead).not.toHaveBeenCalled();
  });

  it("throttles a token over its rate before reading the body", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, limit: 30, remaining: 0 });

    const response = await post({ ...MANUAL, badgeCode: "BEGIN:VCARD\nFN:Ada Lovelace\nEND:VCARD" });

    expect(response.status).toBe(429);
    expect(mocks.captureBoothLead).not.toHaveBeenCalled();
  });

  it("rate-limits a well-formed request from a token over its scan rate", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, limit: 30, remaining: 0 });

    const response = await post({ deviceFingerprint: "device-a", idempotencyKey: "key-1", badgeCode: BADGE_CODE });

    expect(response.status).toBe(429);
    expect(mocks.captureBoothLead).not.toHaveBeenCalled();
  });

  it("rejects a malformed token before anything else", async () => {
    const response = await POST(
      new Request("http://localhost/api/booth/leads", {
        method: "POST",
        headers: { "content-type": "application/json", "x-booth-staff-token": "short" },
        body: JSON.stringify({ badgeCode: "not a badge" }),
      }) as never
    );

    expect(response.status).toBe(401);
    expect(mocks.tokenFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });
});
