/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve signing keys in preference order, allowing a public development fallback only in
 * local development/test, failing closed in deployed environments (including preview).
 * Errors and logs never expose secret values.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { isProductionSecretsEnvironment } from "@/lib/secrets-encryption-key-guard";

/** Env bag for pure resolution — accepts process.env or a test fixture. */
export type SigningSecretEnv = Readonly<Record<string, string | undefined>>;

/**
 * Resolve an HMAC signing secret from an ordered list of env keys.
 *
 * @param envKeys - Preferred env var names, first match wins (trimmed, non-empty).
 * @param devFallback - Public literal for local/dev only; never used in deployed environments.
 * @param env - Env bag (defaults to process.env).
 * @returns The resolved secret string.
 * @param allowFallback - Set false to require configuration outside explicit development.
 * @throws When fallback is disabled or no key is set and requiresSigningSecret(env) is true.
 */
export function resolveSigningSecret(
  envKeys: string[],
  devFallback: string,
  env: SigningSecretEnv = process.env,
  allowFallback = true,
): string {
  for (const key of envKeys) {
    const value = env[key]?.trim();
    if (value) return value;
  }

  if (!allowFallback || requiresSigningSecret(env)) {
    const primary = envKeys[0] ?? "(none)";
    const fallbacks = envKeys.slice(1);
    const fallbackNote =
      fallbacks.length > 0
        ? ` (also checked: ${fallbacks.join(", ")})`
        : "";
    // Do not include secret values or the devFallback string content as "set"
    // secrets — only env key *names* so operators know what to configure.
    throw new Error(
      `Missing required HMAC signing secret: ${primary}${fallbackNote}. ` +
        `Set one of these env vars in deployed environments; public dev fallbacks must not be used.`,
    );
  }

  return devFallback;
}

/** Public fallback keys are confined to local development/test and Vercel development. */
export function requiresSigningSecret(env: SigningSecretEnv = process.env): boolean {
  return isProductionSecretsEnvironment(env) || Boolean(env.VERCEL_ENV && env.VERCEL_ENV !== "development");
}

/** Require a shared signing secret at boot; feature-specific overrides remain optional. */
export function assertSigningSecrets(env: SigningSecretEnv = process.env): void {
  resolveSigningSecret(['NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'], 'local-development-only', env);
}

/**
 * HMAC digest algorithm. Callers pick per provider:
 *   - "sha256" — Stripe, Svix/Resend, and this app's own capability tokens.
 *   - "sha1"   — Twilio request-validation signatures.
 */
export type HmacAlgorithm = "sha256" | "sha1";

/**
 * Text encoding of the signature digest, matching how the provider (or this
 * app) renders it: hex (Stripe, app tokens), base64 (Twilio), or base64url
 * (this app's confirmation tokens).
 */
export type SignatureEncoding = "hex" | "base64" | "base64url";

/**
 * Constant-time comparison of two already-computed signature strings.
 *
 * This is the ONE place the app hand-rolls a `timingSafeEqual` + length guard;
 * never re-implement it inline (CONVENTIONS §7).
 *
 * Both strings are compared as their UTF-8 bytes. Signature length is not a
 * secret — a fixed HMAC algorithm and encoding always yield a fixed-length
 * digest, so returning early on a length mismatch reveals nothing an attacker
 * does not already know (and is required because `crypto.timingSafeEqual`
 * throws on unequal-length buffers). The equal-length path is constant-time,
 * so a mismatch is not distinguishable byte-by-byte via timing. Never throws.
 *
 * @param provided - The untrusted, caller-supplied signature.
 * @param expected - The trusted, locally computed signature.
 * @returns true only when both are non-null strings of equal byte length whose
 *   bytes are identical; false otherwise.
 */
export function timingSafeCompare(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }

  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  // Length is public; short-circuit before the constant-time compare, which
  // requires equal-length buffers.
  if (providedBuf.length !== expectedBuf.length) return false;

  try {
    return timingSafeEqual(providedBuf, expectedBuf);
  } catch {
    // Defensive: timingSafeEqual only throws on length mismatch, guarded above.
    return false;
  }
}

/**
 * Compute `HMAC(secret, payload)` and render it in the given encoding.
 *
 * Thin, deterministic wrapper over `node:crypto` so signature computation is
 * expressed identically everywhere. Prefer {@link verifySignature} for the
 * verify path; use this directly only when you need the digest itself (e.g.
 * to issue/sign an outbound value).
 *
 * @param payload - The exact signed bytes (string is read as UTF-8).
 * @param secret - The HMAC key. Empty/whitespace secrets still compute a
 *   digest here; callers that must reject an unconfigured secret should use
 *   {@link verifySignature}, which fails closed.
 * @param algorithm - Digest algorithm (default "sha256").
 * @param encoding - Output encoding (default "hex").
 */
export function computeSignature(
  payload: string | Buffer,
  secret: string,
  algorithm: HmacAlgorithm = "sha256",
  encoding: SignatureEncoding = "hex",
): string {
  return createHmac(algorithm, secret).update(payload).digest(encoding);
}

/** Input to {@link verifySignature}. */
export interface VerifySignatureInput {
  /** The exact signed bytes (string is read as UTF-8). */
  payload: string | Buffer;
  /** The untrusted, caller-supplied signature to check. */
  signature: string | null | undefined;
  /** The HMAC key. A missing/empty/whitespace-only secret fails closed. */
  secret: string | null | undefined;
  /** Digest algorithm (default "sha256"). */
  algorithm?: HmacAlgorithm;
  /** Encoding of `signature` and of the computed digest (default "hex"). */
  encoding?: SignatureEncoding;
}

/**
 * Verify an HMAC signature in constant time: fail closed.
 *
 * This is the canonical signature-verification helper (CONVENTIONS §7). It
 * computes `HMAC(secret, payload)` in `encoding` and constant-time compares it
 * to `signature`. It NEVER throws and returns false for every failure mode —
 * missing signature, missing/empty secret, algorithm/encoding error, or a
 * genuine mismatch — so callers can treat a false return as "reject" without a
 * try/catch. Length mismatches are safe (see {@link timingSafeCompare}).
 *
 * Note: this verifies the signature only. Replay/timestamp-window and payload
 * schema checks remain the caller's responsibility.
 *
 * @returns true only when the computed HMAC matches `signature`.
 */
export function verifySignature(input: VerifySignatureInput): boolean {
  // Fail closed on a malformed argument before destructuring, so the
  // "never throws" guarantee holds even for null/non-object input.
  if (!input || typeof input !== "object") return false;

  const {
    payload,
    signature,
    secret,
    algorithm = "sha256",
    encoding = "hex",
  } = input;

  // Fail closed: an unconfigured secret or absent signature can never verify.
  // Require real strings (so a non-string secret can't throw on `.trim()`
  // below), reject an empty signature, and reject a whitespace-only secret —
  // `resolveSigningSecret` treats blank as unset, so accepting it here would
  // turn a blank config into a predictable HMAC key that verifies forgeries.
  if (
    typeof signature !== "string" ||
    typeof secret !== "string" ||
    signature.length === 0 ||
    secret.trim().length === 0
  ) {
    return false;
  }

  try {
    const expected = computeSignature(payload, secret, algorithm, encoding);
    return timingSafeCompare(signature, expected);
  } catch {
    return false;
  }
}
