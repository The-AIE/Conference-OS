/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computeSignature,
  resolveSigningSecret,
  timingSafeCompare,
  verifySignature,
} from "@/lib/hmac-signing-secret";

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
        VERCEL_ENV: "development",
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

  it("rejects public fallback when NODE_ENV=production alone (#534)", () => {
    expect(() => resolveSigningSecret([...KEYS], DEV_FALLBACK, { NODE_ENV: "production" })).toThrow(/PRIMARY_SECRET/);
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

const SECRET = "test-signing-secret-#1329";
const PAYLOAD = '{"id":"evt_123","type":"charge.succeeded"}';

/** Independent reference digest, computed straight from node:crypto. */
function reference(
  payload: string,
  secret: string,
  algorithm: "sha256" | "sha1",
  encoding: "hex" | "base64" | "base64url",
): string {
  return createHmac(algorithm, secret).update(payload).digest(encoding);
}

describe("timingSafeCompare (#1329, Batch D)", () => {
  it("returns true for two identical strings", () => {
    const sig = reference(PAYLOAD, SECRET, "sha256", "hex");
    expect(timingSafeCompare(sig, sig)).toBe(true);
    // Distinct-but-equal string instances (not just reference identity).
    expect(timingSafeCompare(`${sig}`, sig.slice(0))).toBe(true);
  });

  it("returns false for equal-length but different strings", () => {
    const a = "a".repeat(64);
    const b = "a".repeat(63) + "b";
    expect(a.length).toBe(b.length);
    expect(timingSafeCompare(a, b)).toBe(false);
  });

  it("returns false — without throwing — on a length mismatch", () => {
    expect(() => timingSafeCompare("short", "a".repeat(64))).not.toThrow();
    expect(timingSafeCompare("short", "a".repeat(64))).toBe(false);
    expect(timingSafeCompare("a".repeat(64), "short")).toBe(false);
    // Empty vs non-empty is a length mismatch, still safe.
    expect(timingSafeCompare("", "x")).toBe(false);
  });

  it("returns false for null/undefined/non-string operands", () => {
    const sig = reference(PAYLOAD, SECRET, "sha256", "hex");
    expect(timingSafeCompare(null, sig)).toBe(false);
    expect(timingSafeCompare(sig, undefined)).toBe(false);
    expect(timingSafeCompare(undefined, undefined)).toBe(false);
    // Two empty strings are equal length and byte-identical → true.
    expect(timingSafeCompare("", "")).toBe(true);
  });
});

describe("computeSignature (#1329, Batch D)", () => {
  it("matches node:crypto for sha256/hex (Stripe-shaped)", () => {
    expect(computeSignature(PAYLOAD, SECRET)).toBe(
      reference(PAYLOAD, SECRET, "sha256", "hex"),
    );
  });

  it("honours algorithm and encoding (sha1/base64 — Twilio-shaped)", () => {
    expect(computeSignature(PAYLOAD, SECRET, "sha1", "base64")).toBe(
      reference(PAYLOAD, SECRET, "sha1", "base64"),
    );
  });

  it("honours base64url (confirmation-token-shaped)", () => {
    expect(computeSignature(PAYLOAD, SECRET, "sha256", "base64url")).toBe(
      reference(PAYLOAD, SECRET, "sha256", "base64url"),
    );
  });

  it("accepts a Buffer payload equivalently to its UTF-8 string", () => {
    expect(computeSignature(Buffer.from(PAYLOAD, "utf8"), SECRET)).toBe(
      computeSignature(PAYLOAD, SECRET),
    );
  });
});

describe("verifySignature (#1329, Batch D)", () => {
  it("verifies a valid signature (default sha256/hex)", () => {
    const signature = reference(PAYLOAD, SECRET, "sha256", "hex");
    expect(verifySignature({ payload: PAYLOAD, signature, secret: SECRET })).toBe(
      true,
    );
  });

  it("verifies across every supported algorithm/encoding pair", () => {
    const algos = ["sha256", "sha1"] as const;
    const encodings = ["hex", "base64", "base64url"] as const;
    for (const algorithm of algos) {
      for (const encoding of encodings) {
        const signature = reference(PAYLOAD, SECRET, algorithm, encoding);
        expect(
          verifySignature({
            payload: PAYLOAD,
            signature,
            secret: SECRET,
            algorithm,
            encoding,
          }),
        ).toBe(true);
      }
    }
  });

  it("rejects a tampered signature", () => {
    const good = reference(PAYLOAD, SECRET, "sha256", "hex");
    // Flip the last hex nibble; keeps the length identical.
    const lastChar = good.slice(-1);
    const flipped =
      good.slice(0, -1) + (lastChar === "0" ? "1" : "0");
    expect(flipped).not.toBe(good);
    expect(flipped.length).toBe(good.length);
    expect(
      verifySignature({ payload: PAYLOAD, signature: flipped, secret: SECRET }),
    ).toBe(false);
  });

  it("rejects when the payload was tampered (signature no longer matches)", () => {
    const signature = reference(PAYLOAD, SECRET, "sha256", "hex");
    expect(
      verifySignature({
        payload: PAYLOAD + " ",
        signature,
        secret: SECRET,
      }),
    ).toBe(false);
  });

  it("rejects when signed with a different secret", () => {
    const signature = reference(PAYLOAD, "attacker-secret", "sha256", "hex");
    expect(
      verifySignature({ payload: PAYLOAD, signature, secret: SECRET }),
    ).toBe(false);
  });

  it("fails closed on missing/empty signature without throwing", () => {
    for (const signature of ["", null, undefined]) {
      expect(() =>
        verifySignature({ payload: PAYLOAD, signature, secret: SECRET }),
      ).not.toThrow();
      expect(
        verifySignature({ payload: PAYLOAD, signature, secret: SECRET }),
      ).toBe(false);
    }
  });

  it("fails closed on missing/empty secret without throwing", () => {
    const signature = reference(PAYLOAD, SECRET, "sha256", "hex");
    for (const secret of ["", null, undefined]) {
      expect(() =>
        verifySignature({ payload: PAYLOAD, signature, secret }),
      ).not.toThrow();
      expect(verifySignature({ payload: PAYLOAD, signature, secret })).toBe(
        false,
      );
    }
  });

  it("fails closed on a whitespace-only secret even against its own HMAC", () => {
    // A blank/whitespace secret is unconfigured (resolveSigningSecret trims it
    // to empty). A signature computed WITH that whitespace key must still be
    // rejected — otherwise a blank config becomes a predictable signing key.
    for (const secret of [" ", "   ", "\t", "\n", " \t\n "]) {
      const forged = computeSignature(PAYLOAD, secret);
      expect(() =>
        verifySignature({ payload: PAYLOAD, signature: forged, secret }),
      ).not.toThrow();
      expect(
        verifySignature({ payload: PAYLOAD, signature: forged, secret }),
      ).toBe(false);
    }
  });

  it("fails closed — without throwing — on a non-string secret or signature", () => {
    const signature = reference(PAYLOAD, SECRET, "sha256", "hex");
    for (const badSecret of [7, {}, [], true]) {
      expect(() =>
        verifySignature({
          payload: PAYLOAD,
          signature,
          secret: badSecret as unknown as string,
        }),
      ).not.toThrow();
      expect(
        verifySignature({
          payload: PAYLOAD,
          signature,
          secret: badSecret as unknown as string,
        }),
      ).toBe(false);
    }
    for (const badSig of [7, {}, [], true]) {
      expect(() =>
        verifySignature({
          payload: PAYLOAD,
          signature: badSig as unknown as string,
          secret: SECRET,
        }),
      ).not.toThrow();
      expect(
        verifySignature({
          payload: PAYLOAD,
          signature: badSig as unknown as string,
          secret: SECRET,
        }),
      ).toBe(false);
    }
  });

  it("fails closed — without throwing — on a null/non-object input", () => {
    for (const bad of [null, undefined, "not-an-object", 42]) {
      expect(() =>
        verifySignature(bad as unknown as Parameters<typeof verifySignature>[0]),
      ).not.toThrow();
      expect(
        verifySignature(bad as unknown as Parameters<typeof verifySignature>[0]),
      ).toBe(false);
    }
  });

  it("rejects a wrong-length signature safely (no throw)", () => {
    expect(() =>
      verifySignature({ payload: PAYLOAD, signature: "deadbeef", secret: SECRET }),
    ).not.toThrow();
    expect(
      verifySignature({ payload: PAYLOAD, signature: "deadbeef", secret: SECRET }),
    ).toBe(false);
  });

  it("rejects a valid digest presented in the wrong encoding", () => {
    // Correct HMAC, but hex bytes checked against a base64-expecting verify.
    const hexSig = reference(PAYLOAD, SECRET, "sha256", "hex");
    expect(
      verifySignature({
        payload: PAYLOAD,
        signature: hexSig,
        secret: SECRET,
        encoding: "base64",
      }),
    ).toBe(false);
  });
});


it('rejects preview signing fallback with or without production app markers (#534)', () => {
  const env = { NODE_ENV: 'production', VERCEL_ENV: 'preview' };
  expect(() => resolveSigningSecret([...KEYS], DEV_FALLBACK, env)).toThrow(/PRIMARY_SECRET/);
  expect(() => resolveSigningSecret([...KEYS], DEV_FALLBACK, { ...env, NEXT_PUBLIC_APP_ENV: 'production' })).toThrow(/PRIMARY_SECRET/);
});
