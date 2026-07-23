/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for DATABASE_URL TLS enforcement (issue #503).
 * Pure validation — no database required.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  assertDatabaseUrlTls,
  hasDatabaseTlsEnforcement,
  isLocalDatabaseHost,
  validateDatabaseUrlTls,
} from "@/lib/database-url";

const NEON_WITH_TLS =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb?sslmode=require";
const NEON_WITHOUT_TLS =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb";
const LOCAL_NO_TLS = "postgresql://user:pass@localhost:5432/conference_os";
const LOCAL_IP_NO_TLS = "postgresql://user:pass@127.0.0.1:5432/conference_os";

const originalAllowInsecure = process.env.ALLOW_INSECURE_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;

afterEach(() => {
  if (originalAllowInsecure === undefined) {
    delete process.env.ALLOW_INSECURE_DATABASE_URL;
  } else {
    process.env.ALLOW_INSECURE_DATABASE_URL = originalAllowInsecure;
  }
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

describe("isLocalDatabaseHost", () => {
  it.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["127.0.0.1", true],
    ["::1", true],
    ["0.0.0.0", true],
    ["db.localhost", true],
    ["ep-dev.us-east-1.aws.neon.tech", false],
    ["db.example.com", false],
    ["", false],
  ])("%s → %s", (host, expected) => {
    expect(isLocalDatabaseHost(host)).toBe(expected);
  });
});

describe("hasDatabaseTlsEnforcement", () => {
  it.each([
    ["sslmode=require", NEON_WITH_TLS, true],
    [
      "sslmode=verify-full",
      "postgresql://u:p@db.example.com/db?sslmode=verify-full",
      true,
    ],
    [
      "sslmode=verify-ca",
      "postgresql://u:p@db.example.com/db?sslmode=verify-ca",
      true,
    ],
    ["ssl=true", "postgresql://u:p@db.example.com/db?ssl=true", true],
    ["ssl=require", "postgresql://u:p@db.example.com/db?ssl=require", true],
    ["missing sslmode", NEON_WITHOUT_TLS, false],
    [
      "sslmode=prefer (not required)",
      "postgresql://u:p@db.example.com/db?sslmode=prefer",
      false,
    ],
    [
      "sslmode=disable",
      "postgresql://u:p@db.example.com/db?sslmode=disable",
      false,
    ],
    ["malformed URL", "not-a-url", false],
  ])("%s", (_label, url, expected) => {
    expect(hasDatabaseTlsEnforcement(url)).toBe(expected);
  });
});

describe("validateDatabaseUrlTls", () => {
  it("accepts remote Neon URLs with sslmode=require", () => {
    expect(validateDatabaseUrlTls(NEON_WITH_TLS)).toBeNull();
  });

  it("rejects remote URLs without TLS enforcement", () => {
    const err = validateDatabaseUrlTls(NEON_WITHOUT_TLS);
    expect(err).toMatch(/sslmode=require/);
    expect(err).toMatch(/non-localhost/);
  });

  it("allows localhost without sslmode", () => {
    expect(validateDatabaseUrlTls(LOCAL_NO_TLS)).toBeNull();
    expect(validateDatabaseUrlTls(LOCAL_IP_NO_TLS)).toBeNull();
  });

  it("allows remote without TLS when allowInsecure is true", () => {
    expect(
      validateDatabaseUrlTls(NEON_WITHOUT_TLS, { allowInsecure: true }),
    ).toBeNull();
  });

  it("tolerates malformed URLs (other validators own that failure)", () => {
    expect(validateDatabaseUrlTls("not-a-url")).toBeNull();
  });

  it("accepts postgres:// scheme with sslmode=require", () => {
    expect(
      validateDatabaseUrlTls(
        "postgres://u:p@ep-x.neon.tech/neondb?sslmode=require",
      ),
    ).toBeNull();
  });
});

describe("assertDatabaseUrlTls", () => {
  it("no-ops when DATABASE_URL is unset", () => {
    expect(() => assertDatabaseUrlTls(undefined)).not.toThrow();
    expect(() => assertDatabaseUrlTls("")).not.toThrow();
  });

  it("throws for remote URLs without TLS", () => {
    expect(() => assertDatabaseUrlTls(NEON_WITHOUT_TLS)).toThrow(
      /DATABASE_URL.*sslmode=require/,
    );
  });

  it("does not throw for remote URLs with sslmode=require", () => {
    expect(() => assertDatabaseUrlTls(NEON_WITH_TLS)).not.toThrow();
  });

  it("does not throw for localhost without TLS", () => {
    expect(() => assertDatabaseUrlTls(LOCAL_NO_TLS)).not.toThrow();
  });

  it("respects ALLOW_INSECURE_DATABASE_URL=1", () => {
    expect(() =>
      assertDatabaseUrlTls(NEON_WITHOUT_TLS, true),
    ).not.toThrow();
  });
});
