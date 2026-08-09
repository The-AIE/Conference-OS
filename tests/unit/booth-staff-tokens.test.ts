/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  boothTokenDisplayLabel,
  evaluateBoothStaffToken,
  hashBoothStaffToken,
  isBoothStaffTokenShape,
  isDeviceFingerprintShape,
  isIdempotencyKeyShape,
  issueBoothStaffTokenMaterial,
  resolveBoothTokenTtlMs,
  DEFAULT_BOOTH_TOKEN_TTL_MS,
  BOOTH_LEAD_CAPTURE_RATE_LIMIT,
} from "@/lib/booth-staff-tokens";

describe("issueBoothStaffTokenMaterial", () => {
  it("returns base64url raw token, sha256 hex hash, and default 24h expiry", () => {
    const now = new Date("2026-08-09T12:00:00.000Z");
    const material = issueBoothStaffTokenMaterial({ now });
    expect(isBoothStaffTokenShape(material.rawToken)).toBe(true);
    expect(material.tokenHash).toBe(hashBoothStaffToken(material.rawToken));
    expect(material.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(material.expiresAt.getTime()).toBe(
      now.getTime() + DEFAULT_BOOTH_TOKEN_TTL_MS
    );
    // Raw must not equal hash (one-way storage contract).
    expect(material.rawToken).not.toBe(material.tokenHash);
  });

  it("respects explicit expiresAt", () => {
    const now = new Date("2026-08-09T12:00:00.000Z");
    const expiresAt = new Date("2026-08-10T00:00:00.000Z");
    const material = issueBoothStaffTokenMaterial({ now, expiresAt });
    expect(material.expiresAt).toEqual(expiresAt);
  });
});

describe("evaluateBoothStaffToken", () => {
  const now = new Date("2026-08-09T12:00:00.000Z");
  const future = new Date("2026-08-10T12:00:00.000Z");
  const past = new Date("2026-08-08T12:00:00.000Z");

  it("accepts a valid unbound token on first use", () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: "device-uuid-1",
        now,
      })
    ).toEqual({ ok: true });
  });

  it("accepts matching device after bind", () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: "device-uuid-1",
        presentedDeviceFingerprint: "device-uuid-1",
        now,
      })
    ).toEqual({ ok: true });
  });

  it("rejects hash miss, revoked, expired, and device mismatch", () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: false,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: "d",
        now,
      }).ok
    ).toBe(false);

    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: now,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: "device-uuid-1",
        now,
      })
    ).toEqual({ ok: false, reason: "revoked" });

    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: past,
        deviceFingerprint: null,
        presentedDeviceFingerprint: "device-uuid-1",
        now,
      })
    ).toEqual({ ok: false, reason: "expired" });

    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: "device-a",
        presentedDeviceFingerprint: "device-b",
        now,
      })
    ).toEqual({ ok: false, reason: "device_mismatch" });
  });

  it("treats expiry at exactly now as expired (short-circuit same as revoke)", () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: now,
        deviceFingerprint: null,
        presentedDeviceFingerprint: "device-uuid-1",
        now,
      })
    ).toEqual({ ok: false, reason: "expired" });
  });
});

describe("shape helpers and display", () => {
  it("validates device fingerprint and idempotency key shapes", () => {
    expect(isDeviceFingerprintShape("a1b2c3d4-e5f6-7890")).toBe(true);
    expect(isDeviceFingerprintShape("short")).toBe(false);
    expect(isIdempotencyKeyShape("550e8400-e29b-41d4-a716-446655440000")).toBe(
      true
    );
    expect(isIdempotencyKeyShape("")).toBe(false);
  });

  it("display label is a short stable prefix of the hash", () => {
    const hash = "abcdef0123456789" + "0".repeat(48);
    expect(boothTokenDisplayLabel(hash)).toBe("abcdef01");
  });
});

describe("resolveBoothTokenTtlMs", () => {
  it("defaults to 24h and clamps range", () => {
    expect(resolveBoothTokenTtlMs(null)).toBe(DEFAULT_BOOTH_TOKEN_TTL_MS);
    expect(resolveBoothTokenTtlMs(undefined)).toBe(DEFAULT_BOOTH_TOKEN_TTL_MS);
    expect(resolveBoothTokenTtlMs(0)).toBe(60 * 60 * 1000);
    expect(resolveBoothTokenTtlMs(48)).toBe(48 * 60 * 60 * 1000);
    expect(resolveBoothTokenTtlMs(999)).toBe(168 * 60 * 60 * 1000);
  });
});

describe("rate limit constants", () => {
  it("documents the 30/min booth scan ceiling", () => {
    expect(BOOTH_LEAD_CAPTURE_RATE_LIMIT).toBe(30);
  });
});
