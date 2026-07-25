#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production hard-assert for SECRETS_ENCRYPTION_KEY (issue #637).
 *
 * sealSecret / sealField intentionally store plaintext when the key is unset
 * (local-dev affordance). Production builds and boot must fail closed so PII
 * encryption cannot silently no-op.
 *
 * Production detection matches scripts/bootstrap.ts:
 *   VERCEL_ENV === "production" || NEXT_PUBLIC_APP_ENV === "production"
 * NODE_ENV alone is NOT production (local `next build` sets it).
 *
 * Escape hatch: ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 — emergency
 * break-glass only; never leave set on a real production deploy.
 *
 * NEVER return, log, or include key material in error messages.
 */

/** AES-256 key size in bytes (openssl rand -base64 32). */
export const KEY_LENGTH = 32;

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isProductionSecretsEnvironment(env = process.env) {
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Decode and length-check SECRETS_ENCRYPTION_KEY without returning key material.
 * Prefers standard base64 (openssl rand -base64 32), falls back to base64url
 * — same order as resolveSecretsEncryptionKey in secrets-encryption.ts.
 *
 * @param {string | undefined | null} raw
 * @returns {
 *   | { ok: true, byteLength: number }
 *   | { ok: false, reason: "missing" | "invalid_base64" | "wrong_length", byteLength?: number }
 * }
 */
export function decodeSecretsEncryptionKeyBytes(raw) {
  if (raw == null || !String(raw).trim()) {
    return { ok: false, reason: "missing" };
  }

  const trimmed = String(raw).trim();

  // Reject characters outside standard base64 and base64url alphabets.
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(trimmed)) {
    return { ok: false, reason: "invalid_base64" };
  }

  let key;
  try {
    key = Buffer.from(trimmed, "base64");
    if (key.length !== KEY_LENGTH) {
      key = Buffer.from(trimmed, "base64url");
    }
  } catch {
    return { ok: false, reason: "invalid_base64" };
  }

  if (key.length === KEY_LENGTH) {
    return { ok: true, byteLength: KEY_LENGTH };
  }

  if (key.length === 0) {
    return { ok: false, reason: "invalid_base64" };
  }

  return { ok: false, reason: "wrong_length", byteLength: key.length };
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string | null} error message or null when OK
 */
export function validateSecretsEncryptionKey(env = process.env) {
  if (!isProductionSecretsEnvironment(env)) {
    return null;
  }

  // Emergency break-glass only — do not leave set on real production deploys.
  if (env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY === "1") {
    return null;
  }

  const decoded = decodeSecretsEncryptionKeyBytes(env.SECRETS_ENCRYPTION_KEY);

  if (decoded.ok) {
    return null;
  }

  if (decoded.reason === "missing") {
    return (
      "Production refuses unset SECRETS_ENCRYPTION_KEY so PII encryption " +
      "cannot silently fall back to plaintext (issue #637). Set it to the " +
      "base64 encoding of 32 random bytes (openssl rand -base64 32). " +
      "Local/dev may omit the key; NODE_ENV alone is not treated as production."
    );
  }

  if (decoded.reason === "invalid_base64") {
    return (
      "SECRETS_ENCRYPTION_KEY is not valid base64 (or base64url). " +
      "Generate with: openssl rand -base64 32 (issue #637)."
    );
  }

  // wrong_length — report byte length only; never echo key material.
  return (
    `SECRETS_ENCRYPTION_KEY must decode to ${KEY_LENGTH} bytes ` +
    `(got ${decoded.byteLength ?? 0}); generate with: openssl rand -base64 32 ` +
    `(issue #637).`
  );
}

/**
 * Throw when production would run without a valid SECRETS_ENCRYPTION_KEY.
 * No-ops outside production (and when the escape hatch is set).
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function assertSecretsEncryptionKey(env = process.env) {
  const error = validateSecretsEncryptionKey(env);
  if (error) {
    throw new Error(error);
  }
}
