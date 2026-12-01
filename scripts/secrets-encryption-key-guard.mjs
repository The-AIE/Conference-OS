#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Require a valid encryption key in every production runtime, including self-hosted Node. */
export const KEY_LENGTH = 32;

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isProductionSecretsEnvironment(env = process.env) {
  if (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview" && env.VERCEL_ENV !== "development") return true;
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env] */
export function requiresSecretsEncryptionKey(env = process.env) {
  return isProductionSecretsEnvironment(env) || Boolean(env.SECRETS_ENCRYPTION_KEY?.trim());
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
  if (!requiresSecretsEncryptionKey(env)) {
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
      "For local development only, use NODE_ENV=development with npm run dev. Production has no missing-key bypass."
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
 * Configured keys are validated in every environment.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function assertSecretsEncryptionKey(env = process.env) {
  const error = validateSecretsEncryptionKey(env);
  if (error) {
    throw new Error(error);
  }
}
