/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #1249 F-39 booth staff lead-capture tokens.
 *
 * Storage is one-way SHA-256 of the raw base64url secret — never sealField /
 * FIELD_AAD.BOOTH_STAFF_TOKEN reversible encryption. A leaked
 * SECRETS_ENCRYPTION_KEY must not recover live scanning credentials.
 * Free of Prisma so unit tests need no database.
 */

import { createHash, randomBytes } from "node:crypto";

/** Default token lifetime: event-day window (24h). Organizer may override. */
export const DEFAULT_BOOTH_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Capture rate ceiling per token per 60s window.
 *
 * Reasoning: a human badge scan on the expo floor is typically 5–15s of
 * conversation + one QR read. Sustained one-scan-every-2s (30/min) is already
 * faster than a realistic booth shift; it still allows legitimate bursty
 * re-sync after offline queue flush without feeling blocked. Matches the
 * F-39 schema-delta X.1 amendment (30 scans/min/token). Abuse above this is
 * rejected by the limiter; sustained approach triggers the anomaly WARN log.
 */
export const BOOTH_LEAD_CAPTURE_RATE_LIMIT = 30;
export const BOOTH_LEAD_CAPTURE_RATE_WINDOW_MS = 60_000;

/**
 * Anomaly signal threshold: WARN when a token's hit count in the current
 * window exceeds this (still under the hard ceiling). ~1 scan / 3s sustained
 * is already atypical for verbal-consent booth scanning.
 */
export const BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD = 20;

/** base64url(32 random bytes) → 43 chars, same shape as comp/invite claim tokens. */
const RAW_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Device fingerprint: client UUID (or similar), 8–128 chars. */
const DEVICE_FINGERPRINT_SHAPE = /^[A-Za-z0-9._:-]{8,128}$/;

/** Client idempotency key: UUID or similar, 8–128 chars. */
const IDEMPOTENCY_KEY_SHAPE = /^[A-Za-z0-9._:-]{8,128}$/;

export function hashBoothStaffToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function isBoothStaffTokenShape(rawToken: string): boolean {
  return RAW_TOKEN_SHAPE.test(rawToken);
}

export function isDeviceFingerprintShape(value: string): boolean {
  return DEVICE_FINGERPRINT_SHAPE.test(value);
}

export function isIdempotencyKeyShape(value: string): boolean {
  return IDEMPOTENCY_KEY_SHAPE.test(value);
}

/**
 * Mint a raw token + hash. Caller persists only tokenHash; raw is returned
 * EXACTLY ONCE in the issuance response and must never be logged.
 */
export function issueBoothStaffTokenMaterial(opts?: {
  expiresAt?: Date;
  ttlMs?: number;
  now?: Date;
}): { rawToken: string; tokenHash: string; expiresAt: Date } {
  const now = opts?.now ?? new Date();
  const expiresAt =
    opts?.expiresAt ??
    new Date(now.getTime() + (opts?.ttlMs ?? DEFAULT_BOOTH_TOKEN_TTL_MS));
  const rawToken = randomBytes(32).toString("base64url");
  return {
    rawToken,
    tokenHash: hashBoothStaffToken(rawToken),
    expiresAt,
  };
}

/**
 * Truncated hash-derived display value for organizer list UIs.
 * Never expose raw token after issuance; never log the full hash in free text
 * if avoidable — this short prefix is enough to tell tokens apart.
 */
export function boothTokenDisplayLabel(tokenHash: string): string {
  return tokenHash.slice(0, 8);
}

export type BoothTokenVerificationReason =
  | "ok"
  | "invalid_token"
  | "expired"
  | "revoked"
  | "device_mismatch";

/**
 * Pure verification of token row state + device binding.
 * Callers map every non-ok reason to the SAME generic auth failure response
 * (do not distinguish device mismatch from invalid token in HTTP responses).
 */
export function evaluateBoothStaffToken(input: {
  tokenHashMatch: boolean;
  revokedAt: Date | null;
  expiresAt: Date;
  deviceFingerprint: string | null;
  presentedDeviceFingerprint: string;
  now?: Date;
}): { ok: true } | { ok: false; reason: BoothTokenVerificationReason } {
  if (!input.tokenHashMatch) {
    return { ok: false, reason: "invalid_token" };
  }
  const now = input.now ?? new Date();
  if (input.revokedAt != null) {
    return { ok: false, reason: "revoked" };
  }
  if (input.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  if (
    input.deviceFingerprint != null &&
    input.deviceFingerprint !== input.presentedDeviceFingerprint
  ) {
    return { ok: false, reason: "device_mismatch" };
  }
  return { ok: true };
}

/** Clamp organizer-supplied TTL hours to a sane range (1h–7d). */
export function resolveBoothTokenTtlMs(hours?: number | null): number {
  if (hours == null || !Number.isFinite(hours)) {
    return DEFAULT_BOOTH_TOKEN_TTL_MS;
  }
  const h = Math.floor(hours);
  if (h < 1) return 60 * 60 * 1000;
  if (h > 168) return 168 * 60 * 60 * 1000; // 7 days max
  return h * 60 * 60 * 1000;
}
