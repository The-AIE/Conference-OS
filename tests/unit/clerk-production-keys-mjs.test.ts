/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Smoke tests for the build-time .mjs twin (issue #120).
 * Keeps scripts/clerk-production-keys.mjs aligned with the TS module.
 */

import { describe, expect, it, vi } from "vitest";
import {
  assertClerkProductionKeys,
  formatClerkTestKeysOverrideWarning,
  isClerkTestKeysOverrideEnabled,
  isProductionAuthEnvironment,
  validateClerkProductionKeys,
} from "../../scripts/clerk-production-keys.mjs";

describe("scripts/clerk-production-keys.mjs", () => {
  it("mirrors production detection and test-key rejection", () => {
    expect(isProductionAuthEnvironment({ VERCEL_ENV: "production" })).toBe(
      true,
    );
    expect(isProductionAuthEnvironment({ VERCEL_ENV: "preview" })).toBe(
      false,
    );

    expect(
      validateClerkProductionKeys({
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toBeNull();

    expect(
      validateClerkProductionKeys({
        VERCEL_ENV: "production",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_live_unit",
      }),
    ).toMatch(/pk_test_/);

    expect(() =>
      assertClerkProductionKeys({
        VERCEL_ENV: "production",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_unit",
        CLERK_SECRET_KEY: "sk_test_unit",
      }),
    ).toThrow(/#120/);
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

    expect(isClerkTestKeysOverrideEnabled({ ALLOW_CLERK_TEST_KEYS: "1" })).toBe(
      true,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0] ?? "");
    expect(message).toMatch(/CRITICAL: PRODUCTION IS RUNNING CLERK DEVELOPMENT KEYS/);
    expect(message).toMatch(/#644/);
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

  it("formatClerkTestKeysOverrideWarning is multi-line and references #644", () => {
    const warning = formatClerkTestKeysOverrideWarning();
    expect(warning.split("\n").length).toBeGreaterThan(5);
    expect(warning).toMatch(/#644/);
    expect(warning).toMatch(/ALLOW_CLERK_TEST_KEYS=1/);
  });
});
