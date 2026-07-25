/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * AES-256-GCM encrypt-at-rest for per-tenant integration secrets (#502).
 *
 * Key: `SECRETS_ENCRYPTION_KEY` — base64-encoded 32-byte key
 * (`openssl rand -base64 32`). Required in production (bootstrap); optional
 * in local/dev so organizers can still save webhooks without the key.
 *
 * Broader sensitive-field encryption (#95 / I-14) reuses these primitives via
 * `src/lib/field-encryption.ts` (same key and wire format; field AAD catalog).
 *
 * Wire format (self-describing, versioned):
 *   enc:v1:<base64url(iv || ciphertext || authTag)>
 *   - iv: 12 bytes (NIST-recommended GCM nonce size)
 *   - authTag: 16 bytes (appended after ciphertext)
 *
 * Optional AAD (additional authenticated data) binds ciphertext to a field
 * context so a blob cannot be swapped between columns without detection.
 *
 * Dual-read: values that do not carry the `enc:v1:` prefix are treated as
 * legacy plaintext (pre-#502 rows). Always write sealed (encrypted) values
 * when the key is configured.
 */

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

export const SECRETS_ENCRYPTION_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export class SecretsEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretsEncryptionError';
  }
}

function trimKeyEnv(): string {
  return process.env.SECRETS_ENCRYPTION_KEY?.trim() ?? '';
}

/**
 * Decode and validate SECRETS_ENCRYPTION_KEY. Accepts standard or URL-safe
 * base64. Returns null when unset (non-prod local convenience).
 */
export function resolveSecretsEncryptionKey(): Buffer | null {
  const raw = trimKeyEnv();
  if (!raw) return null;

  let key: Buffer;
  try {
    // Prefer standard base64 (openssl rand -base64 32). Fall back to base64url.
    key = Buffer.from(raw, 'base64');
    if (key.length !== KEY_LENGTH) {
      key = Buffer.from(raw, 'base64url');
    }
  } catch {
    throw new SecretsEncryptionError(
      'SECRETS_ENCRYPTION_KEY is not valid base64'
    );
  }

  if (key.length !== KEY_LENGTH) {
    throw new SecretsEncryptionError(
      `SECRETS_ENCRYPTION_KEY must decode to ${KEY_LENGTH} bytes (got ${key.length}); generate with: openssl rand -base64 32`
    );
  }
  return key;
}

export function isSecretsEncryptionConfigured(): boolean {
  try {
    return resolveSecretsEncryptionKey() !== null;
  } catch {
    return false;
  }
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SECRETS_ENCRYPTION_PREFIX);
}

function aadBuffer(aad?: string): Buffer | undefined {
  if (!aad) return undefined;
  return Buffer.from(aad, 'utf8');
}

/**
 * Encrypt a UTF-8 secret. Throws if the key is missing or invalid.
 */
export function encryptSecret(plaintext: string, aad?: string): string {
  if (typeof plaintext !== 'string') {
    throw new SecretsEncryptionError('encryptSecret expects a string');
  }
  const key = resolveSecretsEncryptionKey();
  if (!key) {
    throw new SecretsEncryptionError(
      'SECRETS_ENCRYPTION_KEY is not set; cannot encrypt integration secrets'
    );
  }

  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const aadBytes = aadBuffer(aad);
  if (aadBytes) cipher.setAAD(aadBytes);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const packed = Buffer.concat([iv, ciphertext, tag]);
  return `${SECRETS_ENCRYPTION_PREFIX}${packed.toString('base64url')}`;
}

/**
 * Decrypt a sealed secret. Throws if the key is missing, the blob is
 * malformed, authentication fails, or AAD does not match.
 */
export function decryptSecret(sealed: string, aad?: string): string {
  if (!isEncryptedSecret(sealed)) {
    throw new SecretsEncryptionError(
      'decryptSecret expected an enc:v1: ciphertext blob'
    );
  }

  const key = resolveSecretsEncryptionKey();
  if (!key) {
    throw new SecretsEncryptionError(
      'SECRETS_ENCRYPTION_KEY is not set; cannot decrypt integration secrets'
    );
  }

  const packedB64 = sealed.slice(SECRETS_ENCRYPTION_PREFIX.length);
  let packed: Buffer;
  try {
    packed = Buffer.from(packedB64, 'base64url');
  } catch {
    throw new SecretsEncryptionError('Ciphertext is not valid base64url');
  }

  if (packed.length < IV_LENGTH + AUTH_TAG_LENGTH + 1) {
    throw new SecretsEncryptionError('Ciphertext blob is too short');
  }

  const iv = packed.subarray(0, IV_LENGTH);
  const tag = packed.subarray(packed.length - AUTH_TAG_LENGTH);
  const ciphertext = packed.subarray(IV_LENGTH, packed.length - AUTH_TAG_LENGTH);

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    const aadBytes = aadBuffer(aad);
    if (aadBytes) decipher.setAAD(aadBytes);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } catch (error) {
    if (error instanceof SecretsEncryptionError) throw error;
    throw new SecretsEncryptionError(
      'Failed to decrypt secret (wrong key, tampered ciphertext, or AAD mismatch)'
    );
  }
}

/**
 * Open a stored secret: decrypt when sealed, pass through legacy plaintext.
 * Use this on every read path that needs the live credential.
 */
export function openSecret(
  stored: string | null | undefined,
  aad?: string
): string | null {
  if (stored == null) return null;
  if (stored === '') return '';
  if (isEncryptedSecret(stored)) {
    return decryptSecret(stored, aad);
  }
  return stored;
}

/**
 * Seal a secret for persistence. When the key is configured, always encrypts.
 * When unset (local/dev), stores plaintext so non-prod still works; production
 * bootstrap requires the key so this branch should not ship live.
 *
 * Idempotent for already-sealed values with the same AAD: re-encrypts only
 * plaintext inputs so callers can pass either form safely.
 */
export function sealSecret(plaintext: string, aad?: string): string {
  if (isEncryptedSecret(plaintext)) {
    // Already sealed — re-open then re-seal so AAD/key rotation can be applied
    // by callers that intentionally pass ciphertext. For normal write paths
    // plaintext is the only expected input.
    const opened = decryptSecret(plaintext, aad);
    return encryptSecret(opened, aad);
  }

  if (!isSecretsEncryptionConfigured()) {
    return plaintext;
  }
  return encryptSecret(plaintext, aad);
}

/**
 * True when two sealed blobs decrypt to the same plaintext (constant-time on
 * the opened UTF-8 bytes). Used by tests and optional migration checks.
 */
export function secretsEqual(
  a: string,
  b: string,
  aad?: string
): boolean {
  const left = openSecret(a, aad) ?? '';
  const right = openSecret(b, aad) ?? '';
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

/** AAD constants for known encrypted fields. */
export const SECRET_AAD = {
  SLACK_WEBHOOK_URL: 'SlackIntegration.webhookUrl',
  DISCORD_WEBHOOK_URL: 'DiscordIntegration.webhookUrl',
} as const;
