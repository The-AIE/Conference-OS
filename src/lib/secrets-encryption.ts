/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Encrypt integration secrets with AES-256-GCM using SECRETS_ENCRYPTION_KEY, a base64-encoded
 * 32-byte key required in production and optional in local development. The enc:v1 wire format
 * carries a 12-byte nonce and 16-byte authentication tag. Optional field AAD prevents ciphertext
 * swaps between columns. Read legacy unprefixed plaintext and always seal writes when
 * configured; field-encryption shares the same key and format.
 */

import { decodeSecretsEncryptionKey, KEY_LENGTH, requiresSecretsEncryptionKey } from '@/lib/secrets-encryption-key-guard';

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

import { SECRETS_ENCRYPTION_PREFIX, isEncryptedSecret } from '@/lib/ciphertext-format';
export { SECRETS_ENCRYPTION_PREFIX, isEncryptedSecret };
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export class SecretsEncryptionError extends Error {
  constructor(message: string, readonly reason?: "malformed" | "authentication" | "key") {
    super(message);
    this.name = 'SecretsEncryptionError';
  }
}

/** Validate configured keys identically in every environment; unset remains optional outside production. */
export function resolveSecretsEncryptionKey(): Buffer | null {
  const decoded = decodeSecretsEncryptionKey(process.env.SECRETS_ENCRYPTION_KEY);
  if (decoded.ok) return decoded.key;
  if (decoded.reason === 'missing') return null;
  if (decoded.reason === 'invalid_base64') {
    throw new SecretsEncryptionError('SECRETS_ENCRYPTION_KEY is not valid base64', 'key');
  }
  throw new SecretsEncryptionError(
    `SECRETS_ENCRYPTION_KEY must decode to ${KEY_LENGTH} bytes (got ${decoded.byteLength ?? 0}); generate with: openssl rand -base64 32`, 'key'
  );
}

export function isSecretsEncryptionConfigured(): boolean {
  try {
    return resolveSecretsEncryptionKey() !== null;
  } catch {
    return false;
  }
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

  return encryptWithKey(plaintext, key, aad);
}

function encryptWithKey(plaintext: string, key: Buffer, aad?: string): string {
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
      'SECRETS_ENCRYPTION_KEY is not set; cannot decrypt integration secrets', 'key'
    );
  }

  const packedB64 = sealed.slice(SECRETS_ENCRYPTION_PREFIX.length);
  const packed = Buffer.from(packedB64, 'base64url');
  // Our encoder emits canonical unpadded base64url; Buffer.from alone accepts junk.
  if (packed.toString('base64url') !== packedB64) {
    throw new SecretsEncryptionError('Ciphertext is not valid base64url', 'malformed');
  }
  if (packed.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new SecretsEncryptionError('Ciphertext blob is too short', 'malformed');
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
      'Failed to decrypt secret (wrong key, tampered ciphertext, or AAD mismatch)', 'authentication'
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
 * When unset outside production, stores plaintext for compatibility.
 * Production writes refuse missing or invalid keys even when startup was skipped.
 *
 * Caller input is always plaintext, including strings that resemble ciphertext.
 */
export function sealSecret(plaintext: string, aad?: string): string {
  const key = resolveSecretsEncryptionKey();
  if (!key) {
    if (requiresSecretsEncryptionKey()) {
      throw new SecretsEncryptionError('SECRETS_ENCRYPTION_KEY is not set; cannot encrypt integration secrets');
    }
    return plaintext;
  }
  return encryptWithKey(plaintext, key, aad);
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
