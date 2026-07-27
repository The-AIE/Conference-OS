/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { resolveSigningSecret } from "@/lib/hmac-signing-secret";

const KEYS = ["PRIMARY_SECRET", "NEXTAUTH_SECRET", "CLERK_SECRET_KEY"] as const;
const DEV_FALLBACK = "example-hmac-dev-only";

describe("resolveSigningSecret (#852)", () => {
  it("returns the first env key when set", () => {
    const env = {
      PRIMARY_SECRET: "  first-value  ",
      NEXTAUTH_SECRET: "second",
      CLERK_SECRET_KEY: "third",
    };
    expect(resolveSigningSecret([...KEYS], DEV_FALLBACK, env)).toBe(
      "first-value",
    );
  });

  it("returns a later key when earlier keys are missing or empty", () => {
    expect(
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        PRIMARY_SECRET: "",
        NEXTAUTH_SECRET: "  nextauth-val  ",
        CLERK_SECRET_KEY: "clerk",
      }),
    ).toBe("nextauth-val");

    expect(
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        PRIMARY_SECRET: "   ",
        NEXTAUTH_SECRET: undefined,
        CLERK_SECRET_KEY: "clerk-only",
      }),
    ).toBe("clerk-only");
  });

  it("returns devFallback when not production and no keys are set", () => {
    expect(resolveSigningSecret([...KEYS], DEV_FALLBACK, {})).toBe(
      DEV_FALLBACK,
    );
    expect(
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        VERCEL_ENV: "preview",
        NODE_ENV: "development",
      }),
    ).toBe(DEV_FALLBACK);
  });

  it("throws when VERCEL_ENV=production and no keys are set", () => {
    expect(() =>
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        VERCEL_ENV: "production",
      }),
    ).toThrow(/PRIMARY_SECRET/);
    expect(() =>
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        VERCEL_ENV: "production",
      }),
    ).toThrow(/also checked: NEXTAUTH_SECRET, CLERK_SECRET_KEY/);
  });

  it("throws when NEXT_PUBLIC_APP_ENV=production and no keys are set", () => {
    expect(() =>
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        NEXT_PUBLIC_APP_ENV: "production",
      }),
    ).toThrow(/PRIMARY_SECRET/);
  });

  it("does NOT throw when NODE_ENV=production alone (not auth production)", () => {
    expect(
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        NODE_ENV: "production",
      }),
    ).toBe(DEV_FALLBACK);
  });

  it("does not include secret material in the error message", () => {
    const secretValue = "super-secret-material-xyz";
    // Production with empty chain — error names keys only.
    try {
      resolveSigningSecret([...KEYS], DEV_FALLBACK, {
        VERCEL_ENV: "production",
        // Whitespace-only is treated as unset (trim → empty).
        PRIMARY_SECRET: "   ",
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toContain("PRIMARY_SECRET");
      expect(message).not.toContain(secretValue);
      // Dev fallback is a public string but must not be suggested as a value
      // to paste; still assert we never echo unrelated secret-like content.
      expect(message).not.toMatch(/super-secret/);
    }

    // Even if a later key has a real value, first non-empty wins — no throw path.
    // For throw path with a misconfigured partial env that has only blank keys,
    // confirm the error never embeds whatever was in the bag after trim fails.
    const bag = {
      VERCEL_ENV: "production",
      PRIMARY_SECRET: "\t",
      NEXTAUTH_SECRET: "  ",
      CLERK_SECRET_KEY: "",
      LEAK_PROBE: secretValue,
    };
    try {
      resolveSigningSecret([...KEYS], DEV_FALLBACK, bag);
      expect.unreachable("should have thrown");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain(secretValue);
      expect(message).not.toContain(DEV_FALLBACK);
      expect(message).toMatch(/NEXTAUTH_SECRET/);
      expect(message).toMatch(/CLERK_SECRET_KEY/);
    }
  });
});
