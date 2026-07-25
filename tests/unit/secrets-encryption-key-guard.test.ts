/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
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

  it("escape hatch allows missing key in production", () => {
    const env = {
      VERCEL_ENV: "production",
      ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: "1",
    };
    expect(validateSecretsEncryptionKey(env)).toBeNull();
    expect(() => assertSecretsEncryptionKey(env)).not.toThrow();
  });

  it("NODE_ENV=production alone does not trigger assert", () => {
    const env = { NODE_ENV: "production" };
    expect(isProductionSecretsEnvironment(env)).toBe(false);
    expect(validateSecretsEncryptionKey(env)).toBeNull();
    expect(() => assertSecretsEncryptionKey(env)).not.toThrow();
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
