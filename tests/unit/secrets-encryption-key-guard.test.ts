/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import * as scriptGuard from "../../scripts/secrets-encryption-key-guard.mjs";
import { randomBytes } from "node:crypto";
import {
  KEY_LENGTH,
  assertSecretsEncryptionKey,
  decodeSecretsEncryptionKeyBytes,
  isProductionSecretsEnvironment,
  validateSecretsEncryptionKey,
} from "@/lib/secrets-encryption-key-guard";

function validKeyB64(): string {
  return randomBytes(KEY_LENGTH).toString("base64");
}

describe("secrets-encryption-key-guard (#637)", () => {
  it("valid 32-byte key in production → validate null; assert does not throw", () => {
    const key = validKeyB64();
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: key,
    };
    expect(validateSecretsEncryptionKey(env)).toBeNull();
    expect(() => assertSecretsEncryptionKey(env)).not.toThrow();
    expect(decodeSecretsEncryptionKeyBytes(key).ok).toBe(true);
  });

  it("absent key in production → throws / matches SECRETS_ENCRYPTION_KEY", () => {
    const env = { VERCEL_ENV: "production" };
    const err = validateSecretsEncryptionKey(env);
    expect(err).not.toBeNull();
    expect(err).toMatch(/SECRETS_ENCRYPTION_KEY/);
    expect(() => assertSecretsEncryptionKey(env)).toThrow(
      /SECRETS_ENCRYPTION_KEY/,
    );
  });

  it("absent key in dev → passes", () => {
    expect(validateSecretsEncryptionKey({})).toBeNull();
    expect(() => assertSecretsEncryptionKey({})).not.toThrow();
    expect(
      validateSecretsEncryptionKey({ VERCEL_ENV: "preview" }),
    ).toBeNull();
    expect(() =>
      assertSecretsEncryptionKey({ VERCEL_ENV: "preview" }),
    ).not.toThrow();
  });

  it("wrong byte length in production → throws with length info", () => {
    const shortKey = Buffer.from("too-short").toString("base64");
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: shortKey,
    };
    const err = validateSecretsEncryptionKey(env);
    expect(err).not.toBeNull();
    expect(err).toMatch(/32 bytes/);
    expect(err).toMatch(/got \d+/);
    expect(err).not.toContain(shortKey);
    expect(() => assertSecretsEncryptionKey(env)).toThrow(/32 bytes/);
    const decoded = decodeSecretsEncryptionKeyBytes(shortKey);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.reason).toBe("wrong_length");
    }
  });

  it("escape hatch cannot bypass a production key requirement (#534)", () => {
    const env = {
      VERCEL_ENV: "production",
      ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: "1",
    };
    expect(validateSecretsEncryptionKey(env)).toMatch(/SECRETS_ENCRYPTION_KEY/);
    expect(() => assertSecretsEncryptionKey(env)).toThrow(/SECRETS_ENCRYPTION_KEY/);
  });

  it("NODE_ENV=production alone requires an encryption key (#534)", () => {
    const env = { NODE_ENV: "production" };
    expect(isProductionSecretsEnvironment(env)).toBe(true);
    expect(validateSecretsEncryptionKey(env)).toMatch(/SECRETS_ENCRYPTION_KEY/);
    expect(() => assertSecretsEncryptionKey(env)).toThrow(/SECRETS_ENCRYPTION_KEY/);
  });

  it("NEXT_PUBLIC_APP_ENV=production also triggers", () => {
    const env = { NEXT_PUBLIC_APP_ENV: "production" };
    expect(isProductionSecretsEnvironment(env)).toBe(true);
    expect(validateSecretsEncryptionKey(env)).toMatch(/SECRETS_ENCRYPTION_KEY/);
    expect(() => assertSecretsEncryptionKey(env)).toThrow(
      /SECRETS_ENCRYPTION_KEY/,
    );
  });
});


it('pins the missing-key operator message and rejects all production bypasses (#534)', () => {
  const expected = 'Production refuses unset SECRETS_ENCRYPTION_KEY so PII encryption cannot silently fall back to plaintext (issue #637). Set it to the base64 encoding of 32 random bytes (openssl rand -base64 32). For local development only, use NODE_ENV=development with npm run dev. Production has no missing-key bypass.';
  for (const marker of ['NODE_ENV', 'VERCEL_ENV', 'NEXT_PUBLIC_APP_ENV']) {
    expect(validateSecretsEncryptionKey({ [marker]: 'production', ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: '1' })).toBe(expected);
  }
  expect(validateSecretsEncryptionKey({ NODE_ENV: 'development' })).toBeNull();
});


it('the build guard rejects the same production environments as the runtime guard (#534)', () => {
  for (const marker of ['NODE_ENV', 'VERCEL_ENV', 'NEXT_PUBLIC_APP_ENV']) {
    const missing = { [marker]: 'production', ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: '1' };
    expect(scriptGuard.isProductionSecretsEnvironment(missing)).toBe(true);
    expect(() => scriptGuard.assertSecretsEncryptionKey(missing)).toThrow(/SECRETS_ENCRYPTION_KEY/);
    expect(scriptGuard.validateSecretsEncryptionKey(missing)).toBe(validateSecretsEncryptionKey(missing));
    const configured = { ...missing, SECRETS_ENCRYPTION_KEY: validKeyB64() };
    expect(() => scriptGuard.assertSecretsEncryptionKey(configured)).not.toThrow();
  }
  expect(() => scriptGuard.assertSecretsEncryptionKey({ NODE_ENV: 'development' })).not.toThrow();
});


it('preserves exact Vercel non-production environments without weakening production (#534)', () => {
  for (const guard of [scriptGuard, { isProductionSecretsEnvironment, validateSecretsEncryptionKey }]) {
    for (const VERCEL_ENV of ['preview', 'development']) {
      const env = { NODE_ENV: 'production', VERCEL_ENV };
      expect(guard.isProductionSecretsEnvironment(env)).toBe(false);
      expect(guard.validateSecretsEncryptionKey(env)).toBeNull();
      expect(guard.validateSecretsEncryptionKey({ ...env, NEXT_PUBLIC_APP_ENV: 'production' })).toMatch(/SECRETS_ENCRYPTION_KEY/);
    }
    for (const VERCEL_ENV of [undefined, '', 'unknown', 'production']) {
      expect(guard.validateSecretsEncryptionKey({ NODE_ENV: 'production', VERCEL_ENV })).toMatch(/SECRETS_ENCRYPTION_KEY/);
    }
  }
});

it('both guards reject configured invalid keys outside production (#534)', () => {
  for (const VERCEL_ENV of ['development', 'preview']) for (const guard of [scriptGuard, { validateSecretsEncryptionKey }]) {
    expect(guard.validateSecretsEncryptionKey({ VERCEL_ENV, SECRETS_ENCRYPTION_KEY: 'short' })).toMatch(/32 bytes/);
  }
});
