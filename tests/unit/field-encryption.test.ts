/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  FIELD_AAD,
  SECRETS_ENCRYPTION_PREFIX,
  SecretsEncryptionError,
  decryptField,
  encryptField,
  isEncryptedSecret,
  isSealedJsonField,
  isSecretsEncryptionConfigured,
  openField,
  openJsonField,
  sealField,
  sealJsonField,
} from '@/lib/field-encryption';

const PLAIN_TOKEN = 'AQX-linkedin-oauth-token-example-not-real';
const PLAIN_DIETARY = { type: 'string', value: 'Severe peanut allergy; epinephrine' };

function setTestKey(bytes = randomBytes(32)): string {
  const key = bytes.toString('base64');
  process.env.SECRETS_ENCRYPTION_KEY = key;
  return key;
}

describe('field-encryption (#95)', () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;

  beforeEach(() => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
  });

  it('shares SECRETS_ENCRYPTION_KEY configuration with secrets-encryption', () => {
    expect(isSecretsEncryptionConfigured()).toBe(false);
    setTestKey();
    expect(isSecretsEncryptionConfigured()).toBe(true);
  });

  it('round-trips a sensitive string field (OAuth token AAD)', () => {
    setTestKey();
    const sealed = sealField(PLAIN_TOKEN, FIELD_AAD.LINKEDIN_ACCESS_TOKEN);
    expect(sealed).not.toBeNull();
    expect(isEncryptedSecret(sealed!)).toBe(true);
    expect(sealed!.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(sealed).not.toContain(PLAIN_TOKEN);
    expect(sealed).not.toContain('linkedin');

    expect(openField(sealed, FIELD_AAD.LINKEDIN_ACCESS_TOKEN)).toBe(PLAIN_TOKEN);
  });

  it('produces different ciphertext each seal (random IV)', () => {
    setTestKey();
    const a = sealField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)!;
    const b = sealField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)!;
    expect(a).not.toBe(b);
    expect(openField(a, FIELD_AAD.META_ACCESS_TOKEN)).toBe(PLAIN_TOKEN);
    expect(openField(b, FIELD_AAD.META_ACCESS_TOKEN)).toBe(PLAIN_TOKEN);
  });

  it('binds AAD so fields cannot be swapped', () => {
    setTestKey();
    const sealed = sealField(PLAIN_TOKEN, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN)!;
    expect(() =>
      openField(sealed, FIELD_AAD.LINKEDIN_ACCESS_TOKEN)
    ).toThrow(SecretsEncryptionError);
    expect(openField(sealed, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN)).toBe(
      PLAIN_TOKEN
    );
  });

  it('rejects tampered ciphertext', () => {
    setTestKey();
    const sealed = encryptField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN);
    const body = sealed.slice(SECRETS_ENCRYPTION_PREFIX.length);
    const buf = Buffer.from(body, 'base64url');
    buf[buf.length - 1] ^= 0xff;
    const tampered = `${SECRETS_ENCRYPTION_PREFIX}${buf.toString('base64url')}`;
    expect(() => decryptField(tampered, FIELD_AAD.META_ACCESS_TOKEN)).toThrow(
      SecretsEncryptionError
    );
  });

  it('never seals empty string or null (disconnect / truthiness safe)', () => {
    setTestKey();
    expect(sealField(null, FIELD_AAD.META_ACCESS_TOKEN)).toBeNull();
    expect(sealField(undefined, FIELD_AAD.META_ACCESS_TOKEN)).toBeNull();
    expect(sealField('', FIELD_AAD.META_ACCESS_TOKEN)).toBe('');
    expect(openField('', FIELD_AAD.META_ACCESS_TOKEN)).toBe('');
    expect(openField(null, FIELD_AAD.META_ACCESS_TOKEN)).toBeNull();
    expect(() => encryptField('', FIELD_AAD.META_ACCESS_TOKEN)).toThrow(
      /empty string/
    );
  });

  it('dual-reads legacy plaintext when key is set', () => {
    setTestKey();
    expect(openField(PLAIN_TOKEN, FIELD_AAD.LINKEDIN_ACCESS_TOKEN)).toBe(
      PLAIN_TOKEN
    );
  });

  it('passes through plaintext when key is unset (local/dev)', () => {
    expect(sealField(PLAIN_TOKEN, FIELD_AAD.LINKEDIN_ACCESS_TOKEN)).toBe(
      PLAIN_TOKEN
    );
    expect(openField(PLAIN_TOKEN, FIELD_AAD.LINKEDIN_ACCESS_TOKEN)).toBe(
      PLAIN_TOKEN
    );
  });

  it('throws when encryptField is used without a key', () => {
    expect(() =>
      encryptField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)
    ).toThrow(/not set/);
  });

  it('rejects invalid key length', () => {
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.from('short').toString('base64');
    expect(() =>
      encryptField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)
    ).toThrow(/32 bytes/);
  });

  it('round-trips JSON PII (dietary answer / license map shape)', () => {
    setTestKey();
    const sealed = sealJsonField(
      PLAIN_DIETARY,
      FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE
    );
    expect(isSealedJsonField(sealed)).toBe(true);
    expect(sealed).not.toContain('peanut');
    expect(sealed).not.toContain('allergy');

    const opened = openJsonField<typeof PLAIN_DIETARY>(
      sealed,
      FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE
    );
    expect(opened).toEqual(PLAIN_DIETARY);
  });

  it('openJsonField dual-reads legacy structured Json', () => {
    setTestKey();
    const legacyObject = { value: 'Vegetarian' };
    expect(
      openJsonField(legacyObject, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE)
    ).toEqual(legacyObject);

    const legacyStringAnswer = 'Gluten free';
    expect(
      openJsonField(legacyStringAnswer, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE)
    ).toBe(legacyStringAnswer);
  });

  it('openJsonField dual-reads legacy JSON text strings', () => {
    setTestKey();
    const asText = JSON.stringify({ a: 1 });
    expect(openJsonField(asText, FIELD_AAD.CE_LICENSE_IDS_JSON)).toEqual({
      a: 1,
    });
  });

  it('sealJsonField with key unset stores JSON text (not enc prefix)', () => {
    const sealed = sealJsonField(
      PLAIN_DIETARY,
      FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE
    );
    expect(isSealedJsonField(sealed)).toBe(false);
    expect(JSON.parse(sealed)).toEqual(PLAIN_DIETARY);
  });

  it('contract URL AAD round-trips', () => {
    setTestKey();
    const url = 'https://contracts.example.com/signed/abc-private-path';
    const sealed = sealField(url, FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL)!;
    expect(sealed).not.toContain('contracts.example.com');
    expect(openField(sealed, FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL)).toBe(url);
  });

  it('wrong key cannot decrypt', () => {
    setTestKey();
    const sealed = sealField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)!;
    setTestKey(); // rotate to a different key
    expect(() =>
      openField(sealed, FIELD_AAD.META_ACCESS_TOKEN)
    ).toThrow(SecretsEncryptionError);
  });
});
