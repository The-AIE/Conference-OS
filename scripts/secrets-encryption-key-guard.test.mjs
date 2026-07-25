#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import {
  KEY_LENGTH,
  assertSecretsEncryptionKey,
  decodeSecretsEncryptionKeyBytes,
  isProductionSecretsEnvironment,
  validateSecretsEncryptionKey,
} from "./secrets-encryption-key-guard.mjs";

function validKeyB64() {
  return randomBytes(KEY_LENGTH).toString("base64");
}

describe("secrets-encryption-key-guard (#637)", () => {
  it("exports KEY_LENGTH = 32", () => {
    assert.equal(KEY_LENGTH, 32);
  });

  it("key present+valid in production → validate null; assert does not throw", () => {
    const key = validKeyB64();
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: key,
    };
    assert.equal(validateSecretsEncryptionKey(env), null);
    assert.doesNotThrow(() => assertSecretsEncryptionKey(env));
    assert.equal(decodeSecretsEncryptionKeyBytes(key).ok, true);
  });

  it("key absent in production (VERCEL_ENV=production) → throws / matches SECRETS_ENCRYPTION_KEY", () => {
    const env = { VERCEL_ENV: "production" };
    const err = validateSecretsEncryptionKey(env);
    assert.notEqual(err, null);
    assert.match(err ?? "", /SECRETS_ENCRYPTION_KEY/);
    assert.throws(
      () => assertSecretsEncryptionKey(env),
      /SECRETS_ENCRYPTION_KEY/,
    );
  });

  it("key absent in dev (empty env or VERCEL_ENV=preview) → passes", () => {
    assert.equal(validateSecretsEncryptionKey({}), null);
    assert.doesNotThrow(() => assertSecretsEncryptionKey({}));
    assert.equal(
      validateSecretsEncryptionKey({ VERCEL_ENV: "preview" }),
      null,
    );
    assert.doesNotThrow(() =>
      assertSecretsEncryptionKey({ VERCEL_ENV: "preview" }),
    );
  });

  it("key present but wrong byte length in production → wrong length", () => {
    const shortKey = Buffer.from("too-short").toString("base64");
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: shortKey,
    };
    const err = validateSecretsEncryptionKey(env);
    assert.notEqual(err, null);
    assert.match(err ?? "", /32 bytes/);
    assert.match(err ?? "", /got \d+/);
    assert.throws(() => assertSecretsEncryptionKey(env), /32 bytes/);
    const decoded = decodeSecretsEncryptionKeyBytes(shortKey);
    assert.equal(decoded.ok, false);
    assert.equal(decoded.reason, "wrong_length");
  });

  it("escape hatch ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 allows missing key in production", () => {
    const env = {
      VERCEL_ENV: "production",
      ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: "1",
    };
    assert.equal(validateSecretsEncryptionKey(env), null);
    assert.doesNotThrow(() => assertSecretsEncryptionKey(env));
  });

  it("NODE_ENV=production alone does NOT trigger assert when key missing", () => {
    const env = { NODE_ENV: "production" };
    assert.equal(isProductionSecretsEnvironment(env), false);
    assert.equal(validateSecretsEncryptionKey(env), null);
    assert.doesNotThrow(() => assertSecretsEncryptionKey(env));
  });

  it("NEXT_PUBLIC_APP_ENV=production also triggers", () => {
    const env = { NEXT_PUBLIC_APP_ENV: "production" };
    assert.equal(isProductionSecretsEnvironment(env), true);
    const err = validateSecretsEncryptionKey(env);
    assert.notEqual(err, null);
    assert.match(err ?? "", /SECRETS_ENCRYPTION_KEY/);
    assert.throws(
      () => assertSecretsEncryptionKey(env),
      /SECRETS_ENCRYPTION_KEY/,
    );
  });

  it("error messages must not contain the actual key string when a bad key is provided", () => {
    const badKey = Buffer.from("too-short").toString("base64");
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: badKey,
    };
    const err = validateSecretsEncryptionKey(env);
    assert.notEqual(err, null);
    assert.ok(!err.includes(badKey), "error must not echo key material");

    const invalidKey = "!!!not-valid-base64!!!";
    const envInvalid = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: invalidKey,
    };
    const errInvalid = validateSecretsEncryptionKey(envInvalid);
    assert.notEqual(errInvalid, null);
    assert.ok(
      !errInvalid.includes(invalidKey),
      "error must not echo invalid key material",
    );
  });

  it("accepts base64url-encoded 32-byte keys", () => {
    const key = randomBytes(KEY_LENGTH).toString("base64url");
    const env = {
      VERCEL_ENV: "production",
      SECRETS_ENCRYPTION_KEY: key,
    };
    assert.equal(validateSecretsEncryptionKey(env), null);
    assert.equal(decodeSecretsEncryptionKeyBytes(key).ok, true);
  });
});
