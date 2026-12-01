/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  SECRETS_ENCRYPTION_PREFIX,
  SECRET_AAD,
  SecretsEncryptionError,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openSecret,
  sealSecret,
  secretsEqual,
  resolveSecretsEncryptionKey,
} from '@/lib/secrets-encryption';

const PLAIN_WEBHOOK =
  'https://hooks.slack.com/services/T01234567/B01234567/abc_DEF-123';

function setTestKey(bytes = randomBytes(32)): string {
  const key = bytes.toString('base64');
  process.env.SECRETS_ENCRYPTION_KEY = key;
  return key;
}

describe('secrets-encryption', () => {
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

  it('seals caller ciphertext as literal input without decrypting it (#534)', () => {
    setTestKey();
    const stolen = encryptSecret('private original', SECRET_AAD.SLACK_WEBHOOK_URL);
    const written = sealSecret(stolen, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(openSecret(written, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(stolen);
    expect(openSecret(sealSecret('enc:v1:AAAA', 'other'), 'other')).toBe('enc:v1:AAAA');
  });

  it('explicitly re-seals trusted stored ciphertext under new AAD (#534)', () => {
    setTestKey();
    const stored = encryptSecret('private value', 'old-field');
    const resealed = encryptSecret(decryptSecret(stored, 'old-field'), 'new-field');
    expect(openSecret(resealed, 'new-field')).toBe('private value');
    expect(() => openSecret(resealed, 'old-field')).toThrow();
  });

  it('reports configured only when a valid 32-byte key is set', () => {
    expect(isSecretsEncryptionConfigured()).toBe(false);
    setTestKey();
    expect(isSecretsEncryptionConfigured()).toBe(true);
  });

  it('rejects keys that do not decode to 32 bytes', () => {
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.from('too-short').toString('base64');
    expect(() => encryptSecret('x')).toThrow(SecretsEncryptionError);
    expect(() => encryptSecret('x')).toThrow(/32 bytes/);
  });

  it('round-trips UTF-8 plaintext with AES-256-GCM', () => {
    setTestKey();
    const sealed = encryptSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(isEncryptedSecret(sealed)).toBe(true);
    expect(sealed.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(sealed).not.toContain(PLAIN_WEBHOOK);
    expect(sealed).not.toContain('hooks.slack.com');

    const opened = decryptSecret(sealed, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(opened).toBe(PLAIN_WEBHOOK);
  });

  it('produces different ciphertext on each encrypt (random IV)', () => {
    setTestKey();
    const a = encryptSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    const b = encryptSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(PLAIN_WEBHOOK);
    expect(decryptSecret(b, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(PLAIN_WEBHOOK);
  });

  it('binds AAD so ciphertext cannot be swapped across fields', () => {
    setTestKey();
    const sealed = encryptSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(() =>
      decryptSecret(sealed, 'OtherModel.otherField')
    ).toThrow(SecretsEncryptionError);
    expect(decryptSecret(sealed, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(
      PLAIN_WEBHOOK
    );
  });

  it('rejects tampered ciphertext', () => {
    setTestKey();
    const sealed = encryptSecret(PLAIN_WEBHOOK);
    const body = sealed.slice(SECRETS_ENCRYPTION_PREFIX.length);
    const buf = Buffer.from(body, 'base64url');
    buf[buf.length - 1] ^= 0xff;
    const tampered = `${SECRETS_ENCRYPTION_PREFIX}${buf.toString('base64url')}`;
    expect(() => decryptSecret(tampered)).toThrow(SecretsEncryptionError);
  });

  it('openSecret dual-reads legacy plaintext and sealed values', () => {
    setTestKey();
    expect(openSecret(null)).toBeNull();
    expect(openSecret(PLAIN_WEBHOOK)).toBe(PLAIN_WEBHOOK);
    const sealed = encryptSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(openSecret(sealed, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(PLAIN_WEBHOOK);
  });

  it('sealSecret encrypts when configured and passes through when not', () => {
    expect(sealSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(
      PLAIN_WEBHOOK
    );
    setTestKey();
    const sealed = sealSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(isEncryptedSecret(sealed)).toBe(true);
    expect(openSecret(sealed, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(PLAIN_WEBHOOK);
  });

  it('stored-at-rest value is not the plaintext webhook URL', () => {
    setTestKey();
    const atRest = sealSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    // Simulates what would land in SlackIntegration.webhookUrl
    expect(atRest).not.toEqual(PLAIN_WEBHOOK);
    expect(atRest.includes('hooks.slack.com')).toBe(false);
    expect(atRest.includes('T01234567')).toBe(false);
    expect(isEncryptedSecret(atRest)).toBe(true);
  });

  it('secretsEqual compares opened values', () => {
    setTestKey();
    const a = sealSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    const b = sealSecret(PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL);
    expect(secretsEqual(a, b, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(true);
    expect(
      secretsEqual(a, PLAIN_WEBHOOK, SECRET_AAD.SLACK_WEBHOOK_URL)
    ).toBe(true);
    expect(
      secretsEqual(
        a,
        sealSecret(PLAIN_WEBHOOK + 'x', SECRET_AAD.SLACK_WEBHOOK_URL),
        SECRET_AAD.SLACK_WEBHOOK_URL
      )
    ).toBe(false);
  });

  it('throws when encrypting without a key', () => {
    expect(() => encryptSecret('secret')).toThrow(/not set/);
  });
});

describe('sealSecret key resolution (#534)', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('resolves a configured key once per write', () => {
    const raw = randomBytes(32).toString('base64');
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', raw);
    const from = vi.spyOn(Buffer, 'from');
    let sealed: string;
    try {
      sealed = sealSecret('private value');
      expect(from.mock.calls.filter(args => args[0] === raw)).toHaveLength(1);
    } finally { from.mockRestore(); }
    expect(openSecret(sealed!)).toBe('private value');
  });
  it.each(['preview', 'development'])('rejects malformed keys consistently in Vercel %s', deployment => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', deployment);
    vi.stubEnv('NEXT_PUBLIC_APP_ENV', '');
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'short');
    expect(() => sealSecret('literal input')).toThrow(SecretsEncryptionError);
  });
  it('throws a typed missing-key error in self-hosted production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
    expect(() => sealSecret('private value')).toThrow(SecretsEncryptionError);
    expect(() => sealSecret('private value')).toThrow('SECRETS_ENCRYPTION_KEY is not set; cannot encrypt integration secrets');
  });
  it('rejects a malformed production key even if permissive base64 decoding would accept it', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64') + '!');
    expect(() => sealSecret('private value')).toThrow(SecretsEncryptionError);
  });
});

it.each(['preview', 'development', 'production'])('rejects non-base64 key characters in %s (#534)', deployment => {
  vi.stubEnv('VERCEL_ENV', deployment);
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64') + '!');
  try { expect(() => resolveSecretsEncryptionKey()).toThrow(SecretsEncryptionError); }
  finally { vi.unstubAllEnvs(); }
});
