/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Require a valid encryption key in every production runtime, including self-hosted Node.
 * Production detection matches the script twin; errors never include key material.
 */

/** AES-256 key size in bytes (openssl rand -base64 32). */
export const KEY_LENGTH = 32;

export type SecretsEncryptionKeyDecodeResult =
  | { ok: true; byteLength: number }
  | {
      ok: false;
      reason: "missing" | "invalid_base64" | "wrong_length";
      byteLength?: number;
    };

type EnvLike = NodeJS.ProcessEnv | Record<string, string | undefined>;

/**
 * True for production deployment markers or a production Node runtime outside Vercel preview/development.
 */
export function isProductionSecretsEnvironment(env: EnvLike = process.env): boolean {
  if (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview" && env.VERCEL_ENV !== "development") return true;
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/** Production requires encryption; a configured key must also be valid in every environment. */
export function requiresSecretsEncryptionKey(env: EnvLike = process.env): boolean {
  return isProductionSecretsEnvironment(env) || Boolean(env.SECRETS_ENCRYPTION_KEY?.trim());
}

/** Decode a configured key once; callers must never log the returned bytes. */
export function decodeSecretsEncryptionKey(
  raw: string | undefined | null,
): { ok: true; key: Buffer } | Exclude<SecretsEncryptionKeyDecodeResult, { ok: true }> {
  if (raw == null || !String(raw).trim()) {
    return { ok: false, reason: "missing" };
  }

  const trimmed = String(raw).trim();

  // Reject characters outside standard base64 and base64url alphabets.
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(trimmed)) {
    return { ok: false, reason: "invalid_base64" };
  }

  let key: Buffer;
  try {
    key = Buffer.from(trimmed, "base64");
    if (key.length !== KEY_LENGTH) {
      key = Buffer.from(trimmed, "base64url");
    }
  } catch {
    return { ok: false, reason: "invalid_base64" };
  }

  if (key.length === KEY_LENGTH) {
    return { ok: true, key };
  }

  if (key.length === 0) {
    return { ok: false, reason: "invalid_base64" };
  }

  return { ok: false, reason: "wrong_length", byteLength: key.length };
}

/** Validate key material without returning it to diagnostics callers. */
export function decodeSecretsEncryptionKeyBytes(raw: string | undefined | null): SecretsEncryptionKeyDecodeResult {
  const decoded = decodeSecretsEncryptionKey(raw);
  return decoded.ok ? { ok: true, byteLength: KEY_LENGTH } : decoded;
}

/**
 * Returns an error message when production would run without a valid key,
 * or null when OK. Configured keys are validated in every environment.
 */
export function validateSecretsEncryptionKey(
  env: EnvLike = process.env,
): string | null {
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
 */
export function assertSecretsEncryptionKey(env: EnvLike = process.env): void {
  const error = validateSecretsEncryptionKey(env);
  if (error) {
    throw new Error(error);
  }
}
