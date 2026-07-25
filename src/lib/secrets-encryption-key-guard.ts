/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production hard-assert for SECRETS_ENCRYPTION_KEY (issue #637).
 *
 * TypeScript twin of scripts/secrets-encryption-key-guard.mjs. Used at
 * runtime boot (instrumentation.ts) so production fails loudly if the key
 * is missing or invalid — sealSecret/sealField must not silently store
 * plaintext in production.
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

export type SecretsEncryptionKeyDecodeResult =
  | { ok: true; byteLength: number }
  | {
      ok: false;
      reason: "missing" | "invalid_base64" | "wrong_length";
      byteLength?: number;
    };

type EnvLike = NodeJS.ProcessEnv | Record<string, string | undefined>;

/**
 * True when VERCEL_ENV or NEXT_PUBLIC_APP_ENV is production.
 * Does not treat NODE_ENV alone as production.
 */
export function isProductionSecretsEnvironment(env: EnvLike = process.env): boolean {
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Decode and length-check SECRETS_ENCRYPTION_KEY without returning key material.
 * Prefers standard base64 (openssl rand -base64 32), falls back to base64url
 * — same order as resolveSecretsEncryptionKey in secrets-encryption.ts.
 */
export function decodeSecretsEncryptionKeyBytes(
  raw: string | undefined | null,
): SecretsEncryptionKeyDecodeResult {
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
    return { ok: true, byteLength: KEY_LENGTH };
  }

  if (key.length === 0) {
    return { ok: false, reason: "invalid_base64" };
  }

  return { ok: false, reason: "wrong_length", byteLength: key.length };
}

/**
 * Returns an error message when production would run without a valid key,
 * or null when OK. No-ops outside production (and when the escape hatch is set).
 */
export function validateSecretsEncryptionKey(
  env: EnvLike = process.env,
): string | null {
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
 */
export function assertSecretsEncryptionKey(env: EnvLike = process.env): void {
  const error = validateSecretsEncryptionKey(env);
  if (error) {
    throw new Error(error);
  }
}
