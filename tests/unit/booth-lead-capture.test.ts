/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Integration coverage for the DB-backed half of #1249 F-39: issuance,
 * revocation, and — most importantly — captureBoothLead's atomic
 * device-binding race closure and idempotent offline-replay path. The
 * pure state-machine (evaluateBoothStaffToken) already has direct
 * coverage in booth-staff-tokens.test.ts; this file exercises the parts
 * that only exist as live Prisma calls, mocked here.
 */

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

const mocks = vi.hoisted(() => ({
  eventSponsorFindFirst: vi.fn(),
  boothStaffTokenCreate: vi.fn(),
  boothStaffTokenFindFirst: vi.fn(),
  boothStaffTokenFindUnique: vi.fn(),
  boothStaffTokenUpdate: vi.fn(),
  boothStaffTokenUpdateMany: vi.fn(),
  boothStaffTokenFindMany: vi.fn(),
  leadCreate: vi.fn(),
  // Which client wrote the lead: both delegate to leadCreate, so tests
  // configure leadCreate once, and these say whether a write ran on the root
  // client or inside the transaction (CodeRabbit r4684772485).
  rootLeadCreate: vi.fn(),
  txLeadCreate: vi.fn(),
  leadFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  attendeeConsentFindMany: vi.fn(),
  // Separate spies for the root client and the transaction client, so a test
  // fails if the disclosure audit ever moves outside the lead's transaction.
  rootAuditLogCreate: vi.fn(),
  auditLogCreate: vi.fn(),
  auditLogFindFirst: vi.fn(),
  transactionOptions: vi.fn(),
  txExecuteRaw: vi.fn(),
  txQueryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: {
      findFirst: mocks.eventSponsorFindFirst,
    },
    boothStaffToken: {
      create: mocks.boothStaffTokenCreate,
      findFirst: mocks.boothStaffTokenFindFirst,
      findUnique: mocks.boothStaffTokenFindUnique,
      update: mocks.boothStaffTokenUpdate,
      updateMany: mocks.boothStaffTokenUpdateMany,
      findMany: mocks.boothStaffTokenFindMany,
    },
    lead: {
      create: mocks.rootLeadCreate,
      findUnique: mocks.leadFindUnique,
    },
    registration: {
      findFirst: mocks.registrationFindFirst,
    },
    attendeeConsent: {
      findMany: mocks.attendeeConsentFindMany,
    },
    auditLog: {
      create: mocks.rootAuditLogCreate,
      findFirst: mocks.auditLogFindFirst,
    },
    // Interactive transaction: the callback runs against the same mocks; a
    // throw inside it rejects the whole call, as a rolled-back tx would.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      mocks.transactionOptions(options);
      return fn({
        $executeRaw: mocks.txExecuteRaw,
        $queryRaw: mocks.txQueryRaw,
        lead: { create: mocks.txLeadCreate },
        auditLog: { create: mocks.auditLogCreate },
        attendeeConsent: { findMany: mocks.attendeeConsentFindMany },
      });
    },
  },
}));

const logMocks = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => logMocks,
}));

import {
  captureBoothLead,
  issueBoothStaffToken,
  revokeBoothStaffToken,
  BADGE_CAPTURE_RETRY,
  BADGE_SHARING_OFF,
  BADGE_NOT_RECOGNIZED,
  BADGE_REPLAY_CONFLICT,
  BOOTH_AUTH_FAILURE,
} from "@/lib/booth-lead-capture";

const NOW = new Date("2026-08-09T12:00:00.000Z");
const FUTURE = new Date("2026-08-10T12:00:00.000Z");
const PAST = new Date("2026-08-08T12:00:00.000Z");
// Valid shape per RAW_TOKEN_SHAPE (43-char base64url).
const RAW_TOKEN = "A".repeat(43);
const DEVICE_A = "device-fingerprint-aaaa";
const DEVICE_B = "device-fingerprint-bbbb";
const IDEMPOTENCY_KEY = "550e8400-e29b-41d4-a716-446655440000";

function baseTokenRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "tok_1",
    eventSponsorId: "sponsor_1",
    deviceFingerprint: null,
    expiresAt: FUTURE,
    revokedAt: null,
    eventSponsor: { eventId: "event_1" },
    ...overrides,
  };
}

const originalSecretsKey = process.env.SECRETS_ENCRYPTION_KEY;
const originalPlaintextDev = process.env.ALLOW_PLAINTEXT_PII_DEV;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rootLeadCreate.mockImplementation((...args: unknown[]) => mocks.leadCreate(...args));
  mocks.txLeadCreate.mockImplementation((...args: unknown[]) => mocks.leadCreate(...args));
  // Finding 3: PII writes throw without a key unless this explicit
  // local/dev flag is set. These tests cover capture/auth, not encryption
  // (that's lead-contact-encryption.test.ts).
  delete process.env.SECRETS_ENCRYPTION_KEY;
  process.env.ALLOW_PLAINTEXT_PII_DEV = "1";
});

afterEach(() => {
  if (originalSecretsKey === undefined) {
    delete process.env.SECRETS_ENCRYPTION_KEY;
  } else {
    process.env.SECRETS_ENCRYPTION_KEY = originalSecretsKey;
  }
  if (originalPlaintextDev === undefined) {
    delete process.env.ALLOW_PLAINTEXT_PII_DEV;
  } else {
    process.env.ALLOW_PLAINTEXT_PII_DEV = originalPlaintextDev;
  }
});

describe("issueBoothStaffToken", () => {
  it("rejects issuance when the sponsor does not belong to the given event", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(null);

    const result = await issueBoothStaffToken({
      eventSponsorId: "sponsor_1",
      eventId: "evt_1",
      issuedByUserId: "user_1",
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      error: "Event sponsor not found for this event.",
    });
    expect(mocks.boothStaffTokenCreate).not.toHaveBeenCalled();
    // Pin the actual event-scoping predicate, not just that the mock
    // returned null -- a regression that drops the eventId filter would
    // still pass this test without this assertion.
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: "sponsor_1", eventId: "evt_1" },
      select: { id: true },
    });
  });

  it("mints a token scoped to the verified sponsor and returns the raw secret once", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: "sponsor_1" });
    mocks.boothStaffTokenCreate.mockResolvedValue({
      id: "tok_1",
      eventSponsorId: "sponsor_1",
      issuedAt: NOW,
      expiresAt: FUTURE,
      // Deliberately not hex/high-entropy -- a plausible-looking mock hash
      // here previously tripped gitleaks' generic-api-key heuristic even
      // though it's an obviously fake fixture value, not a real secret.
      tokenHash: "fixture-token-hash-not-a-real-secret",
    });

    const result = await issueBoothStaffToken({
      eventSponsorId: "sponsor_1",
      eventId: "evt_1",
      issuedByUserId: "user_1",
      now: NOW,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(typeof result.rawToken).toBe("string");
    expect(result.rawToken.length).toBeGreaterThan(0);
    expect(mocks.boothStaffTokenCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventSponsorId: "sponsor_1",
          issuedByUserId: "user_1",
          // Never persists the raw token -- only a hash.
          tokenHash: expect.any(String),
        }),
      })
    );
    const createArg = mocks.boothStaffTokenCreate.mock.calls[0][0];
    expect(createArg.data.tokenHash).not.toBe(result.rawToken);
    expect(createArg.data).not.toHaveProperty("rawToken");
  });
});

describe("revokeBoothStaffToken", () => {
  it("scopes revocation to the token's own event -- not found for a different event", async () => {
    mocks.boothStaffTokenFindFirst.mockResolvedValue(null);

    const result = await revokeBoothStaffToken({
      tokenId: "tok_1",
      eventId: "evt_other",
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      error: "Token not found for this event.",
    });
    expect(mocks.boothStaffTokenUpdate).not.toHaveBeenCalled();
    // Pin the actual event-scoping predicate for the same reason as above.
    expect(mocks.boothStaffTokenFindFirst).toHaveBeenCalledWith({
      where: {
        id: "tok_1",
        eventSponsor: { eventId: "evt_other" },
      },
      select: { id: true, revokedAt: true, eventSponsorId: true },
    });
  });

  it("is idempotent -- revoking an already-revoked token reports alreadyRevoked without a second write", async () => {
    mocks.boothStaffTokenFindFirst.mockResolvedValue({
      id: "tok_1",
      revokedAt: PAST,
      eventSponsorId: "sponsor_1",
    });

    const result = await revokeBoothStaffToken({
      tokenId: "tok_1",
      eventId: "evt_1",
      now: NOW,
    });

    expect(result).toEqual({ ok: true, alreadyRevoked: true });
    expect(mocks.boothStaffTokenUpdate).not.toHaveBeenCalled();
  });

  it("revokes an active token", async () => {
    mocks.boothStaffTokenFindFirst.mockResolvedValue({
      id: "tok_1",
      revokedAt: null,
      eventSponsorId: "sponsor_1",
    });
    mocks.boothStaffTokenUpdate.mockResolvedValue({});

    const result = await revokeBoothStaffToken({
      tokenId: "tok_1",
      eventId: "evt_1",
      now: NOW,
    });

    expect(result).toEqual({ ok: true, alreadyRevoked: false });
    expect(mocks.boothStaffTokenUpdate).toHaveBeenCalledWith({
      where: { id: "tok_1" },
      data: { revokedAt: NOW },
    });
  });
});

describe("captureBoothLead — auth rejection paths (all must return the SAME generic error)", () => {
  it("rejects a malformed raw token before touching the database", async () => {
    const result = await captureBoothLead({
      rawToken: "too-short",
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
  });

  it("rejects an unknown token hash with the generic auth error (never reveals 'no such token')", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(null);

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
    expect(mocks.boothStaffTokenUpdateMany).not.toHaveBeenCalled();
  });

  it("logs a scan-rate anomaly with the token id once the token resolves", async () => {
    const row = baseTokenRow();
    mocks.boothStaffTokenFindUnique.mockResolvedValue(row);
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });

    // Only the log is under test; the rest of this flow isn't primed here.
    await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      rateAnomaly: { hitsUsed: 25, threshold: 24, limit: 30 },
      now: NOW,
    }).catch(() => undefined);

    expect(logMocks.warn).toHaveBeenCalledWith("booth_lead_capture_rate_anomaly", {
      code: "BOOTH_CAPTURE_RATE_ANOMALY",
      tokenId: row.id,
      hitsUsed: 25,
      threshold: 24,
      limit: 30,
    });
  });

  it("logs no anomaly for an unknown token, which never resolves", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(null);

    await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      rateAnomaly: { hitsUsed: 25, threshold: 24, limit: 30 },
      now: NOW,
    });

    expect(logMocks.warn).not.toHaveBeenCalledWith("booth_lead_capture_rate_anomaly", expect.anything());
  });

  it("rejects a revoked token with the same generic error, not a distinct 'revoked' message", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(
      baseTokenRow({ revokedAt: PAST })
    );

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
  });

  it("rejects an expired token", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(
      baseTokenRow({ expiresAt: PAST })
    );

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
  });
});

describe("captureBoothLead — device binding", () => {
  it("binds an unbound token to the presenting device via the atomic updateMany guard", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    mocks.leadCreate.mockResolvedValue({
      id: "lead_1",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: NOW,
      firstName: null,
      lastName: null,
      email: null,
      companyName: null,
      jobTitle: null,
    });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result.ok).toBe(true);
    // The atomic guard must re-check revoked/expiry/device match in the
    // WHERE clause itself -- this is the actual race-closing enforcement,
    // not just the earlier evaluateBoothStaffToken pre-check.
    expect(mocks.boothStaffTokenUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "tok_1",
          revokedAt: null,
          expiresAt: { gt: NOW },
          // Without this branch asserted, a regression that drops the
          // unbound-or-same-device condition could make legitimate repeat
          // scans fail, or let a concurrent device silently overwrite the
          // binding -- neither would be caught by the fields above alone.
          OR: [{ deviceFingerprint: null }, { deviceFingerprint: DEVICE_A }],
        }),
        data: expect.objectContaining({
          deviceFingerprint: DEVICE_A,
        }),
      })
    );
  });

  it("rejects a device-binding race loser -- second concurrent device sees updateMany.count === 0", async () => {
    // Simulates: token was unbound when this request read it (findUnique),
    // but another device's request won the atomic bind first, so this
    // request's conditional updateMany matches zero rows.
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 0 });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_B,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("rejects a second device against an already-bound token", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(
      baseTokenRow({ deviceFingerprint: DEVICE_A })
    );

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_B,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      error: BOOTH_AUTH_FAILURE.error,
    });
    // evaluateBoothStaffToken's pre-check already rejects this case, so
    // the atomic updateMany is never reached.
    expect(mocks.boothStaffTokenUpdateMany).not.toHaveBeenCalled();
  });

  it("accepts the already-bound device on a repeat scan", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(
      baseTokenRow({ deviceFingerprint: DEVICE_A })
    );
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    mocks.leadCreate.mockResolvedValue({
      id: "lead_2",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: NOW,
      firstName: null,
      lastName: null,
      email: null,
      companyName: null,
      jobTitle: null,
    });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result.ok).toBe(true);
  });
});

describe("captureBoothLead — idempotent offline replay", () => {
  it("creates a new lead on first submission", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    mocks.leadCreate.mockResolvedValue({
      id: "lead_1",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: NOW,
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      companyName: "Analytical Engines",
      jobTitle: "Engineer",
    });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "Ada@Example.com",
        companyName: "Analytical Engines",
        jobTitle: "Engineer",
      },
      now: NOW,
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: true, created: true })
    );
    // Email normalized to lowercase BEFORE persist. Finding 3: plaintext
    // persist is allowed only under ALLOW_PLAINTEXT_PII_DEV=1, not because
    // the key is missing. Sealed-at-rest coverage lives in
    // lead-contact-encryption.test.ts (#1120).
    expect(process.env.SECRETS_ENCRYPTION_KEY).toBeUndefined();
    expect(process.env.ALLOW_PLAINTEXT_PII_DEV).toBe("1");
    // Manual entry writes on the root client, outside any transaction.
    expect(mocks.rootLeadCreate).toHaveBeenCalledTimes(1);
    expect(mocks.txLeadCreate).not.toHaveBeenCalled();
    expect(mocks.leadCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: IDEMPOTENCY_KEY,
          email: "ada@example.com",
          source: "BOOTH_SCAN",
        }),
      })
    );
  });

  it("attributes the created lead to the TOKEN's sponsor, never a caller-supplied one -- proven with two different sponsors' tokens", async () => {
    // CaptureLeadInput has no eventSponsorId field at all, so this is IDOR-
    // safe by construction (there is no attacker-controlled input to spoof).
    // This test still proves the invariant behaviorally, at the actual
    // prisma.lead.create call boundary, rather than only by source-text
    // grep: two different tokens, bound to two different sponsors, must
    // each produce a lead connected to ITS OWN token's sponsor.
    for (const sponsorId of ["sponsor_1", "sponsor_2"]) {
      mocks.leadCreate.mockClear();
      mocks.boothStaffTokenFindUnique.mockResolvedValue(
        baseTokenRow({ eventSponsorId: sponsorId })
      );
      mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
      mocks.leadCreate.mockResolvedValue({
        id: `lead_${sponsorId}`,
        eventSponsorId: sponsorId,
        source: "BOOTH_SCAN",
        capturedAt: NOW,
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        companyName: "Analytical Engines",
        jobTitle: "Engineer",
      });

      const result = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: {
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@example.com",
          companyName: "Analytical Engines",
          jobTitle: "Engineer",
        },
        now: NOW,
      });

      expect(result).toEqual(expect.objectContaining({ ok: true }));
      if (result.ok) expect(result.lead.eventSponsorId).toBe(sponsorId);
      expect(mocks.leadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventSponsor: { connect: { id: sponsorId } },
          }),
        })
      );
    }
  });

  it("replaying the same (token, idempotencyKey) after a P2002 conflict returns the existing row, not a duplicate or an error", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    const uniqueViolation = Object.assign(new Error("Unique constraint"), {
      code: "P2002",
    });
    mocks.leadCreate.mockRejectedValue(uniqueViolation);
    mocks.leadFindUnique.mockResolvedValue({
      id: "lead_1",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: NOW,
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      companyName: "Analytical Engines",
      jobTitle: "Engineer",
    });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: { firstName: "Ada" },
      now: NOW,
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        created: false,
        lead: expect.objectContaining({ id: "lead_1" }),
      })
    );
    expect(mocks.leadFindUnique).toHaveBeenCalledWith({
      where: {
        capturedByTokenId_idempotencyKey: {
          capturedByTokenId: "tok_1",
          idempotencyKey: IDEMPOTENCY_KEY,
        },
      },
    });
  });

  it("propagates a non-idempotency database error rather than swallowing it", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    mocks.leadCreate.mockRejectedValue(new Error("connection reset"));

    await expect(
      captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: {},
        now: NOW,
      })
    ).rejects.toThrow("connection reset");
  });
});

describe("captureBoothLead — input validation", () => {
  it("rejects a malformed device fingerprint before any database call", async () => {
    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: "x",
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "Invalid device fingerprint.",
    });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a malformed idempotency key before any database call", async () => {
    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: "x",
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "Invalid idempotency key.",
    });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a submitted enc:v1: firstName and never decrypts it (finding 1)", async () => {
    const { randomBytes } = await import("node:crypto");
    const { sealLeadFirstName } = await import(
      "@/lib/lead-contact-encryption"
    );
    const secretsEncryption = await import("@/lib/secrets-encryption");

    process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    delete process.env.ALLOW_PLAINTEXT_PII_DEV;

    const victimPlain = "VictimSecretName";
    const leaked = sealLeadFirstName(victimPlain, "event_1")!;
    const decryptSpy = vi.spyOn(secretsEncryption, "decryptSecret");

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: { firstName: leaked },
      now: NOW,
    });

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "Invalid contact field.",
    });
    expect(decryptSpy).not.toHaveBeenCalled();
    decryptSpy.mockRestore();
    expect(JSON.stringify(result)).not.toContain(victimPlain);
    expect(JSON.stringify(result)).not.toContain(leaked);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
  });
});

describe("captureBoothLead — badge scan (QR is an opaque pointer)", () => {
  const BADGE_CODE = "cmrppqzc0001abcd1234efgh";
  const REGISTRATION = {
    id: "reg_1",
    clerkUserId: "user_attendee",
    firstName: "Ada",
    lastName: "Lovelace",
    email: "Ada@Example.com",
    organization: "Analytical Engines",
    jobTitle: "Programmer",
  };
  const ACTIVE_CONSENT = {
    id: "consent_1",
    purpose: "sponsor_data_sharing",
    granted: true,
    withdrawnAt: null,
    grantedAt: PAST,
    createdAt: PAST,
  };
  /** The attendee turned badge-scan sharing off. */
  const SCAN_OFF = {
    id: "scan_choice_1",
    purpose: "sponsor_badge_scan",
    granted: false,
    withdrawnAt: null,
    grantedAt: PAST,
    createdAt: PAST,
  };

  function primeAuthorizedToken() {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(baseTokenRow());
    mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
    mocks.eventSponsorFindFirst.mockResolvedValue({ eventId: "event_1" });
    mocks.txExecuteRaw.mockResolvedValue(1);
  }

  /** The registration the badge resolves to, unchanged when re-read in the write. */
  function primeRegistration(registration: typeof REGISTRATION) {
    mocks.registrationFindFirst.mockResolvedValue(registration);
    const { id: _id, ...holder } = registration;
    mocks.txQueryRaw.mockResolvedValue([holder]);
  }

  function scan(overrides: Partial<Parameters<typeof captureBoothLead>[0]> = {}) {
    return captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      badgeCode: BADGE_CODE,
      now: NOW,
      ...overrides,
    });
  }

  it("resolves the code only inside the scanning sponsor's event, for scannable registrations", async () => {
    primeAuthorizedToken();
    mocks.registrationFindFirst.mockResolvedValue(null);

    const result = await scan();

    // Unknown code: same answer as an attendee who turned sharing off.
    expect(result).toEqual({
      ok: false,
      sharingOff: true,
      error: BADGE_SHARING_OFF,
    });
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: "sponsor_1" },
      select: { eventId: true },
    });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: "event_1",
          qrCode: BADGE_CODE,
          status: { in: ["CONFIRMED", "CHECKED_IN"] },
        },
      })
    );
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("stores nothing and returns no attendee data when the attendee turned badge-scan sharing off", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([SCAN_OFF]);

    const result = await scan();

    expect(result).toEqual({
      ok: false,
      sharingOff: true,
      error: BADGE_SHARING_OFF,
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  function primeLeadCreate() {
    mocks.leadCreate.mockImplementation(async ({ data }) => ({
      id: "lead_badge",
      eventSponsorId: "sponsor_1",
      source: data.source,
      capturedAt: NOW,
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      companyName: data.companyName,
      jobTitle: data.jobTitle,
    }));
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  }

  it("shares nothing for a holder never shown the disclosure: no consent rows at all", async () => {
    // Owner decision 2026-11-24 (#329 r4683956811, r4685402554): a transfer
    // recipient or an Eventbrite import has no rows, so a scan (an eb: code
    // included) saves nothing and returns none of their details.
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([]);
    primeLeadCreate();

    const result = await scan();

    expect(result).toMatchObject({ ok: false, sharingOff: true });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("returns nothing for an Eventbrite barcode whose holder was never shown the disclosure", async () => {
    // r4685402554: short eb: barcodes can be enumerated at 30/min; with no
    // consent rows the holder shares nothing, so a guessed code yields no PII.
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([]);
    primeLeadCreate();

    const result = await scan({ badgeCode: "eb:1042" });

    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ qrCode: "eb:1042" }) })
    );
    expect(result).toMatchObject({ ok: false, sharingOff: true });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com|Analytical|Programmer/i);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("keeps sharing off for an attendee who declined sponsor sharing and made no badge-scan choice", async () => {
    // They said no when sponsor sharing was the only choice offered.
    for (const declined of [
      { ...ACTIVE_CONSENT, withdrawnAt: NOW },
      { ...ACTIVE_CONSENT, granted: false },
    ]) {
      vi.clearAllMocks();
      primeAuthorizedToken();
      primeRegistration(REGISTRATION);
      mocks.attendeeConsentFindMany.mockResolvedValue([declined]);

      const result = await scan();

      expect(result).toMatchObject({ ok: false, sharingOff: true });
      expect(mocks.leadCreate).not.toHaveBeenCalled();
    }
  });

  it("lets the attendee's badge-scan choice outrank sponsor sharing, either way", async () => {
    // Turned scans back on after declining sponsor sharing: shares.
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([
      { ...ACTIVE_CONSENT, granted: false },
      { ...SCAN_OFF, granted: true, grantedAt: NOW, createdAt: NOW },
    ]);
    primeLeadCreate();
    await expect(scan()).resolves.toMatchObject({ ok: true, created: true });
    expect(mocks.auditLogCreate.mock.calls[0][0].data.diff).toMatchObject({ sharingBasis: "choice" });

    // Turned scans off while agreeing to share with every sponsor: nothing.
    vi.clearAllMocks();
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT, SCAN_OFF]);
    await expect(scan()).resolves.toMatchObject({ ok: false, sharingOff: true });
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("goes by the latest badge-scan choice", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([
      { ...SCAN_OFF, id: "on_earlier", granted: true, grantedAt: PAST, createdAt: PAST },
      { ...SCAN_OFF, id: "off_later", grantedAt: NOW, createdAt: NOW },
    ]);

    await expect(scan()).resolves.toMatchObject({ ok: false, sharingOff: true });
  });

  it("with active consent, fills the lead from the registration on the server and audits the disclosure", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    mocks.leadCreate.mockImplementation(async ({ data }) => ({
      id: "lead_badge",
      eventSponsorId: "sponsor_1",
      source: data.source,
      capturedAt: NOW,
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      companyName: data.companyName,
      jobTitle: data.jobTitle,
    }));
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });

    const result = await scan();

    expect(result).toMatchObject({
      ok: true,
      created: true,
      lead: {
        id: "lead_badge",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        companyName: "Analytical Engines",
        jobTitle: "Programmer",
      },
    });
    expect(mocks.attendeeConsentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: "event_1",
          attendeeEmail: "ada@example.com",
          purpose: { in: ["sponsor_data_sharing", "sponsor_badge_scan"] },
        },
      })
    );
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "sponsor_attendee.booth_scan_disclose",
        entityType: "Registration",
        entityId: "reg_1",
        actorId: "booth_token:tok_1",
      }),
    });
    const auditDiff = mocks.auditLogCreate.mock.calls[0][0].data.diff;
    expect(auditDiff).toMatchObject({
      leadId: "lead_badge",
      holderUserId: "user_attendee",
      basis: "badge_scan_consent",
      sharingBasis: "sponsor-sharing-granted",
    });
    expect(JSON.stringify(auditDiff)).not.toMatch(/Ada|Lovelace|example\.com/i);
    // Written on the transaction client, never the root client.
    expect(mocks.rootAuditLogCreate).not.toHaveBeenCalled();
  });

  it("gives an unknown code and an attendee who turned sharing off the identical response", async () => {
    primeAuthorizedToken();
    mocks.registrationFindFirst.mockResolvedValueOnce(null);
    const unknown = await scan();

    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValueOnce([SCAN_OFF]);
    const sharingOff = await scan();

    expect(unknown).toEqual(sharingOff);
  });

  it("returns nothing when the disclosure audit can't be written (lead and audit commit together)", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    mocks.leadCreate.mockResolvedValue({
      id: "lead_badge",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: NOW,
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      companyName: null,
      jobTitle: null,
    });
    mocks.auditLogCreate.mockRejectedValue(new Error("audit store down"));

    await expect(scan()).rejects.toThrow("audit store down");
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.rootAuditLogCreate).not.toHaveBeenCalled();
    // The badge lead was written inside the transaction the audit failure
    // rolls back, never on the root client where it would stay committed.
    expect(mocks.txLeadCreate).toHaveBeenCalledTimes(1);
    expect(mocks.rootLeadCreate).not.toHaveBeenCalled();
  });

  function primeReplayOf(lead: Record<string, unknown>) {
    mocks.leadCreate.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    mocks.leadFindUnique.mockResolvedValue({
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: PAST,
      companyName: null,
      jobTitle: null,
      ...lead,
    });
  }

  it("refuses a badge replay from a different registration, even one sharing the same email", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_earlier", firstName: "Ada", lastName: "Twin", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({ entityId: "reg_other_same_email" });

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_REPLAY_CONFLICT });
    expect(mocks.auditLogFindFirst).toHaveBeenCalledWith({
      where: {
        action: "sponsor_attendee.booth_scan_disclose",
        entityType: "Registration",
        // Narrowed to the scanned registration.
        entityId: "reg_1",
        diff: { path: ["leadId"], equals: "lead_earlier" },
      },
      select: { entityId: true, diff: true },
    });
  });

  it("refuses a manual-entry request that reuses a badge capture's key", async () => {
    primeAuthorizedToken();
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({ entityId: "reg_1" });

    const result = await captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE_A,
      idempotencyKey: IDEMPOTENCY_KEY,
      contact: {},
      now: NOW,
    });

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_REPLAY_CONFLICT });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace/);
  });

  it("refuses a badge request that reuses a manual capture's key", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_manual", firstName: "Typed", lastName: "In", email: "typed@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue(null);

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_REPLAY_CONFLICT });
  });

  it("takes the consent lock and re-reads the registration before checking sharing", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([SCAN_OFF]);

    const result = await scan();

    expect(result).toEqual({ ok: false, sharingOff: true, error: BADGE_SHARING_OFF });
    expect(mocks.leadCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    // This attendee's key (event + normalized email), taken SHARED: a
    // withdrawal of this attendee locks it exclusive; other attendees' scans
    // and withdrawals use other keys.
    expect(mocks.txExecuteRaw.mock.calls.map((call) => call[1])).toEqual(["sponsor-consent:event_1:ada@example.com"]);
    expect((mocks.txExecuteRaw.mock.calls[0][0] as string[]).join("?")).toMatch(/pg_advisory_xact_lock_shared\(/);
    const sql = (mocks.txQueryRaw.mock.calls[0][0] as string[]).join("?");
    expect(sql).toMatch(/FROM "Registration"/);
    expect(sql).toMatch(/FOR SHARE/);
    expect(mocks.txQueryRaw.mock.calls[0].slice(1)).toEqual([
      "reg_1",
      BADGE_CODE,
      ["CONFIRMED", "CHECKED_IN"],
    ]);
    const lastLock = Math.max(...mocks.txExecuteRaw.mock.invocationCallOrder);
    const reread = mocks.txQueryRaw.mock.invocationCallOrder[0];
    const consentRead = mocks.attendeeConsentFindMany.mock.invocationCallOrder[0];
    expect(reread).toBeGreaterThan(lastLock);
    expect(consentRead).toBeGreaterThan(reread);
  });

  it("asks for a rescan when the ticket changed hands before the write", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    // Transferred between the lookup and the locked re-read.
    mocks.txQueryRaw.mockResolvedValue([
      { ...REGISTRATION, clerkUserId: "user_new_holder", email: "grace@example.com" },
    ]);

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 409, error: BADGE_CAPTURE_RETRY });
    expect(mocks.leadCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("asks for a rescan when the badge stopped matching (code rotated or registration cancelled)", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    mocks.txQueryRaw.mockResolvedValue([]);

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 409, error: BADGE_CAPTURE_RETRY });
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("replays the same attendee's badge capture after re-checking their consent", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({ ok: true, created: false, lead: { id: "lead_badge" } });
    expect(mocks.attendeeConsentFindMany).toHaveBeenCalled();
  });

  it("refuses a badge replay after the ticket was transferred to a new holder", async () => {
    // Same registration id, new holder: the transfer replaced the name, email,
    // and badge. The replayed lead still holds the previous holder's details.
    primeAuthorizedToken();
    primeRegistration({
      ...REGISTRATION,
      clerkUserId: "user_new_holder",
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@example.com",
    });
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    // The transfer issued a new badge code, so the saved capture's hash is the old one.
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", badgeCodeHash: sha256("old-badge-code-before-transfer") },
    });

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_REPLAY_CONFLICT });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace/);
  });

  it("confirms a holder's retried scan after they edit their email, without the old address's details", async () => {
    // Same registration, same badge code: the same capture. Consent was
    // checked for the new address, so the old one isn't returned.
    primeAuthorizedToken();
    primeRegistration({ ...REGISTRATION, email: "ada.lovelace@example.com" });
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: { id: "lead_badge", firstName: null, lastName: null, email: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/Lovelace|example\.com/i);
  });

  it("never returns a colleague's details on a replay after the buyer's registration was edited to another colleague", async () => {
    // Ada's lead was captured from a registration the buyer bought, carrying
    // the buyer's Clerk id. The buyer then edited it, badge code unchanged,
    // to Grace, who shares. The replay is the same capture, but consent was
    // checked for Grace, so Ada's stored details stay out.
    primeAuthorizedToken();
    primeRegistration({
      ...REGISTRATION,
      clerkUserId: "user_buyer",
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@example.com",
    });
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_buyer", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({ ok: true, created: false, lead: { id: "lead_badge", email: null } });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|ada@/i);
    // Consent was read for the current holder's address only.
    expect(JSON.stringify(mocks.attendeeConsentFindMany.mock.calls)).toMatch(/grace@example\.com/);
    expect(JSON.stringify(mocks.attendeeConsentFindMany.mock.calls)).not.toMatch(/ada@example\.com|user_buyer/);
  });

  it("replays with details for the same badge code and address, whatever account is on the registration now", async () => {
    // A Clerk id is not the holder's identity; the address whose consent was
    // checked is, and it is the stored lead's.
    primeAuthorizedToken();
    primeRegistration({ ...REGISTRATION, clerkUserId: "user_other_account" });
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({ ok: true, created: false, lead: { id: "lead_badge", email: "ada@example.com" } });
  });

  it("refuses a replay recorded for a different badge code on the same registration", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", badgeCodeHash: sha256("some-other-badge-code") },
    });

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_REPLAY_CONFLICT });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace/);
  });

  it("says a retried scan was saved, without details, after the attendee stopped sharing", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([{ ...ACTIVE_CONSENT, withdrawnAt: NOW }]);
    mocks.leadFindUnique.mockResolvedValue({
      id: "lead_badge",
      eventSponsorId: "sponsor_1",
      source: "BOOTH_SCAN",
      capturedAt: PAST,
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      companyName: null,
      jobTitle: null,
    });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: {
        id: "lead_badge",
        firstName: null,
        lastName: null,
        email: null,
        companyName: null,
        jobTitle: null,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("re-checks consent under the lock before a replay returns contact details", async () => {
    // Sharing when the create transaction ran; withdrawn by the time the
    // replay looks the earlier lead up.
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany
      .mockResolvedValueOnce([ACTIVE_CONSENT])
      .mockResolvedValueOnce([{ ...ACTIVE_CONSENT, withdrawnAt: NOW }]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: { id: "lead_badge", firstName: null, lastName: null, email: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    // Two transactions, each taking the event lock, then re-reading the
    // registration, before reading consent.
    expect(mocks.txExecuteRaw).toHaveBeenCalledTimes(2);
    expect(mocks.txQueryRaw).toHaveBeenCalledTimes(2);
    expect(mocks.txQueryRaw.mock.invocationCallOrder[1]).toBeGreaterThan(
      mocks.txExecuteRaw.mock.invocationCallOrder[1]
    );
    expect(mocks.attendeeConsentFindMany.mock.invocationCallOrder[1]).toBeGreaterThan(
      mocks.txQueryRaw.mock.invocationCallOrder[1]
    );
  });

  it("returns 409 instead of contact details when the badge changed hands before a replay", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    const { id: _id, ...holder } = REGISTRATION;
    // Same holder when the create transaction ran; transferred by the replay.
    mocks.txQueryRaw
      .mockResolvedValueOnce([holder])
      .mockResolvedValueOnce([{ ...holder, clerkUserId: "user_grace", email: "grace@example.com" }]);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 409, error: BADGE_CAPTURE_RETRY });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
  });

  it("confirms an earlier save, without details, when a retried badge no longer resolves", async () => {
    // Saved earlier; the response was lost offline; the ticket was then
    // transferred (new code), so the queued retry's code resolves to nothing.
    primeAuthorizedToken();
    mocks.registrationFindFirst.mockResolvedValue(null);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    const result = await scan();

    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: { id: "lead_badge", firstName: null, lastName: null, email: null, companyName: null, jobTitle: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("answers 'not saved' when a reused key's earlier scan was a different badge", async () => {
    // A device reused a key for a second scan whose code resolves to nothing.
    primeAuthorizedToken();
    mocks.registrationFindFirst.mockResolvedValue(null);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", badgeCodeHash: sha256("some-other-badge-code") },
    });

    await expect(scan()).resolves.toEqual({ ok: false, sharingOff: true, error: BADGE_SHARING_OFF });
  });

  it("checks sharing for the badge holder's own email only, never a Clerk id the registration shares", async () => {
    // A buyer who registered this colleague stamped it with the buyer's id;
    // the buyer's own choice must not decide for the colleague.
    primeAuthorizedToken();
    primeRegistration({ ...REGISTRATION, clerkUserId: "user_buyer" });
    mocks.attendeeConsentFindMany.mockResolvedValue([SCAN_OFF]);
    mocks.leadFindUnique.mockResolvedValue(null);
    mocks.auditLogFindFirst.mockResolvedValue(null);

    await scan();

    const where = mocks.attendeeConsentFindMany.mock.calls[0][0].where;
    expect(where.attendeeEmail).toBe("ada@example.com");
    expect(JSON.stringify(where)).not.toMatch(/user_buyer|clerkUserId/);
  });

  it("records a hash of the scanned code in the disclosure audit, never the code", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    mocks.leadCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "lead_badge",
      capturedAt: NOW,
      ...data,
    }));
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });

    await scan();

    const diff = mocks.auditLogCreate.mock.calls[0][0].data.diff;
    expect(diff.badgeCodeHash).toBe(sha256(BADGE_CODE));
    expect(JSON.stringify(diff)).not.toContain(BADGE_CODE);
  });

  it("still answers 'not saved' for an unknown code reusing a manual entry's key", async () => {
    primeAuthorizedToken();
    mocks.registrationFindFirst.mockResolvedValue(null);
    primeReplayOf({ id: "lead_manual", firstName: "Typed", lastName: "In", email: "typed@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue(null);

    await expect(scan()).resolves.toEqual({ ok: false, sharingOff: true, error: BADGE_SHARING_OFF });
  });

  it("returns 409 when the badge no longer resolves at replay time", async () => {
    primeAuthorizedToken();
    primeRegistration(REGISTRATION);
    const { id: _id, ...holder } = REGISTRATION;
    mocks.txQueryRaw.mockResolvedValueOnce([holder]).mockResolvedValueOnce([]);
    mocks.attendeeConsentFindMany.mockResolvedValue([ACTIVE_CONSENT]);
    primeReplayOf({ id: "lead_badge", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    mocks.auditLogFindFirst.mockResolvedValue({
      entityId: "reg_1",
      diff: { leadId: "lead_badge", holderUserId: "user_attendee", badgeCodeHash: sha256(BADGE_CODE) },
    });

    await expect(scan()).resolves.toEqual({ ok: false, status: 409, error: BADGE_CAPTURE_RETRY });
  });

  it("treats a supplied but empty badge code as invalid, never as manual entry", async () => {
    const result = await scan({ badgeCode: "   " });

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_NOT_RECOGNIZED });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
    expect(mocks.leadCreate).not.toHaveBeenCalled();
  });

  it("refuses a request that sends both a badge code and contact fields", async () => {
    const result = await scan({ contact: { email: "someone@example.com" } });

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "Send either a badge code or contact fields, not both.",
    });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a malformed badge code before touching the database", async () => {
    const result = await scan({ badgeCode: "BEGIN:VCARD\nFN:Ada Lovelace" });

    expect(result).toEqual({ ok: false, status: 400, error: BADGE_NOT_RECOGNIZED });
    expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
  });

  it("still requires a valid booth token before resolving any badge", async () => {
    mocks.boothStaffTokenFindUnique.mockResolvedValue(null);

    const result = await scan();

    expect(result).toEqual({ ok: false, status: 401, error: BOOTH_AUTH_FAILURE.error });
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
  });
});
