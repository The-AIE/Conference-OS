/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for Clerk production test-key hard-assert (issue #120).
 * Pure validation — no Clerk API, no real secrets.
 */

import { describe, expect, it, vi } from "vitest";
import {
  assertClerkProductionKeys,
  formatClerkTestKeysOverrideWarning,
  isClerkTestKey,
  isClerkTestKeysOverrideEnabled,
  isProductionAuthEnvironment,
  validateClerkProductionKeys,
} from "@/lib/clerk-production-keys";

describe("isProductionAuthEnvironment", () => {
  it("is true for VERCEL_ENV=production", () => {
    expect(
      isProductionAuthEnvironment({ VERCEL_ENV: "production" }),
    ).toBe(true);
  });

  it("is true for NEXT_PUBLIC_APP_ENV=production", () => {
    expect(
      isProductionAuthEnvironment({ NEXT_PUBLIC_APP_ENV: "production" }),
    ).toBe(true);
  });

  it("is false for preview, development, staging, and empty", () => {
    expect(isProductionAuthEnvironment({ VERCEL_ENV: "preview" })).toBe(
      false,
    );
    expect(isProductionAuthEnvironment({ VERCEL_ENV: "development" })).toBe(
      false,
    );
    expect(
      isProductionAuthEnvironment({ NEXT_PUBLIC_APP_ENV: "staging" }),
    ).toBe(false);
    expect(isProductionAuthEnvironment({})).toBe(false);
  });

  it("does not treat NODE_ENV as production auth (local next build)", () => {
    // NODE_ENV is intentionally absent from ClerkKeyEnv — local `next build`
    // sets NODE_ENV=production while still using test keys.
    const envWithNodeProd = {
      NODE_ENV: "production",
    } as Record<string, string | undefined>;
    expect(
      isProductionAuthEnvironment(envWithNodeProd),
    ).toBe(false);
  });
});

describe("isClerkTestKey", () => {
  it("detects pk_test_ and sk_test_ prefixes only", () => {
    expect(isClerkTestKey("pk_test_abc", "publishable")).toBe(true);
    expect(isClerkTestKey("sk_test_abc", "secret")).toBe(true);
    expect(isClerkTestKey("pk_live_abc", "publishable")).toBe(false);
    expect(isClerkTestKey("sk_live_abc", "secret")).toBe(false);
    expect(isClerkTestKey("sk_placeholder", "secret")).toBe(false);
    expect(isClerkTestKey(undefined, "publishable")).toBe(false);
    expect(isClerkTestKey("  ", "secret")).toBe(false);
  });
});

describe("isClerkTestKeysOverrideEnabled", () => {
  it("is true only for ALLOW_CLERK_TEST_KEYS=1", () => {
    expect(isClerkTestKeysOverrideEnabled({ ALLOW_CLERK_TEST_KEYS: "1" })).toBe(
      true,
    );
    expect(isClerkTestKeysOverrideEnabled({ ALLOW_CLERK_TEST_KEYS: "true" })).toBe(
      false,
    );
    expect(isClerkTestKeysOverrideEnabled({ ALLOW_CLERK_TEST_KEYS: "0" })).toBe(
      false,
    );
    expect(isClerkTestKeysOverrideEnabled({})).toBe(false);
  });
});

describe("validateClerkProductionKeys", () => {
  const live = {
    VERCEL_ENV: "production",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_unit",
    CLERK_SECRET_KEY: "sk_live_unit",
  } as const;

  it("accepts live keys in production", () => {
    expect(validateClerkProductionKeys(live)).toBeNull();
  });

  it("accepts test keys outside production (local / preview / staging)", () => {
    expect(
      validateClerkProductionKeys({
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toBeNull();
    expect(
      validateClerkProductionKeys({
        NEXT_PUBLIC_APP_ENV: "staging",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toBeNull();
    expect(
      validateClerkProductionKeys({
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toBeNull();
  });

  it("accepts unset keys in production (fail-closed is separate)", () => {
    expect(
      validateClerkProductionKeys({ VERCEL_ENV: "production" }),
    ).toBeNull();
  });

  it("rejects pk_test_ publishable in production", () => {
    const err = validateClerkProductionKeys({
      ...live,
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
    });
    expect(err).toMatch(/pk_test_/);
    expect(err).toMatch(/#120/);
    expect(err).not.toMatch(/pk_test_unit/);
  });

  it("rejects sk_test_ secret in production", () => {
    const err = validateClerkProductionKeys({
      ...live,
      CLERK_SECRET_KEY: "sk_test_unit",
    });
    expect(err).toMatch(/sk_test_/);
    expect(err).not.toMatch(/sk_test_unit/);
  });

  it("rejects when either key is a test prefix", () => {
    const err = validateClerkProductionKeys({
      VERCEL_ENV: "production",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_a",
      CLERK_SECRET_KEY: "sk_test_b",
    });
    expect(err).toMatch(/pk_test_/);
    expect(err).toMatch(/sk_test_/);
  });

  it("also triggers on NEXT_PUBLIC_APP_ENV=production", () => {
    const err = validateClerkProductionKeys({
      NEXT_PUBLIC_APP_ENV: "production",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
      CLERK_SECRET_KEY: "sk_live_unit",
    });
    expect(err).toMatch(/pk_test_/);
  });

  it("override set + test keys in prod => validate returns null (no throw path)", () => {
    expect(
      validateClerkProductionKeys({
        VERCEL_ENV: "production",
        ALLOW_CLERK_TEST_KEYS: "1",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toBeNull();
  });
});

describe("assertClerkProductionKeys", () => {
  it("throws on production test keys and is silent otherwise", () => {
    expect(() =>
      assertClerkProductionKeys({
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).not.toThrow();

    expect(() =>
      assertClerkProductionKeys({
        VERCEL_ENV: "production",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_unit",
        CLERK_SECRET_KEY: "sk_live_unit",
      }),
    ).not.toThrow();

    expect(() =>
      assertClerkProductionKeys({
        VERCEL_ENV: "production",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_live_unit",
      }),
    ).toThrow(/Production refuses Clerk development keys/);
  });

  it("override unset + test keys in prod => throws", () => {
    expect(() =>
      assertClerkProductionKeys({
        VERCEL_ENV: "production",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toThrow(/Production refuses Clerk development keys/);
  });

  it("override set + test keys in prod => no throw, warning emitted", () => {
    const warn = vi.fn();
    expect(() =>
      assertClerkProductionKeys(
        {
          VERCEL_ENV: "production",
          ALLOW_CLERK_TEST_KEYS: "1",
          NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
          CLERK_SECRET_KEY: "sk_test_unit",
        },
        warn,
      ),
    ).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0] ?? "");
    expect(message).toMatch(/CRITICAL: PRODUCTION IS RUNNING CLERK DEVELOPMENT KEYS/);
    expect(message).toMatch(/ALLOW_CLERK_TEST_KEYS=1/);
    expect(message).toMatch(/#644/);
    // Multi-line banner may split "NOT" / "production-grade" across lines
    expect(message).toMatch(/auth is NOT/i);
    expect(message).toMatch(/production-grade/i);
    expect(message).toMatch(/pk_test_/);
    expect(message).toMatch(/sk_test_/);
    // Never log key material — only prefixes
    expect(message).not.toMatch(/pk_test_unit/);
    expect(message).not.toMatch(/sk_test_unit/);
  });

  it("override set + LIVE keys in prod => no throw, NO warning", () => {
    const warn = vi.fn();
    expect(() =>
      assertClerkProductionKeys(
        {
          VERCEL_ENV: "production",
          ALLOW_CLERK_TEST_KEYS: "1",
          NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_unit",
          CLERK_SECRET_KEY: "sk_live_unit",
        },
        warn,
      ),
    ).not.toThrow();

    expect(warn).not.toHaveBeenCalled();
  });

  it("override set outside production => no warning spam", () => {
    const warn = vi.fn();
    expect(() =>
      assertClerkProductionKeys(
        {
          VERCEL_ENV: "preview",
          ALLOW_CLERK_TEST_KEYS: "1",
          NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
          CLERK_SECRET_KEY: "sk_test_unit",
        },
        warn,
      ),
    ).not.toThrow();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("formatClerkTestKeysOverrideWarning", () => {
  it("is multi-line, references #644, and never embeds key material", () => {
    const warning = formatClerkTestKeysOverrideWarning();
    expect(warning.split("\n").length).toBeGreaterThan(5);
    expect(warning).toMatch(/#644/);
    expect(warning).toMatch(/CRITICAL/);
    expect(warning).not.toMatch(/pk_test_[a-zA-Z0-9]/);
    expect(warning).not.toMatch(/sk_test_[a-zA-Z0-9]/);
  });
});
