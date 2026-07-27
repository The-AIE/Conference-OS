/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  HARDENING_CHECKS,
  REQUIRED_SECURITY_HEADER_KEYS,
  assertHardeningReport,
  formatHardeningReportJson,
  formatHardeningReportText,
  runHardeningPass,
  withDatabaseUrlTls,
} from "@/lib/hardening";
import { KEY_LENGTH } from "@/lib/secrets-encryption-key-guard";

function validKeyB64(): string {
  return randomBytes(KEY_LENGTH).toString("base64");
}

const FIXED_NOW = () => new Date("2026-07-26T12:00:00.000Z");

describe("hardening registry (#667)", () => {
  it("registers required check ids with severity and selfFixable", () => {
    const ids = HARDENING_CHECKS.map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "database-url-canonical",
        "database-url-tls",
        "database-env-isolation",
        "secrets-encryption-key",
        "clerk-production-keys",
        "security-headers",
        "app-url-https",
      ]),
    );
    for (const check of HARDENING_CHECKS) {
      expect(check.severity).toMatch(/^(fail|warn|info)$/);
      expect(typeof check.selfFixable).toBe("boolean");
      expect(check.remediation.summary.length).toBeGreaterThan(0);
      expect(check.remediation.steps.length).toBeGreaterThan(0);
    }
    expect(
      HARDENING_CHECKS.find((c) => c.id === "database-url-tls")?.selfFixable,
    ).toBe(true);
  });

  it("required security header keys match production posture", () => {
    expect([...REQUIRED_SECURITY_HEADER_KEYS]).toEqual([
      "X-Content-Type-Options",
      "Referrer-Policy",
      "Permissions-Policy",
      "X-Frame-Options",
      "Strict-Transport-Security",
    ]);
  });

  it("withDatabaseUrlTls appends sslmode without logging credentials", () => {
    const input =
      "postgresql://user:s3cret@db.example.com:5432/neondb?connect_timeout=10";
    const fixed = withDatabaseUrlTls(input);
    expect(fixed).toContain("sslmode=require");
    expect(fixed).toContain("user:s3cret@");
    expect(withDatabaseUrlTls(fixed)).toBe(fixed);
  });

  it("local/dev pass skips production-only gates", async () => {
    const report = await runHardeningPass({
      env: {
        DATABASE_URL: "postgresql://postgres@localhost:5432/cos",
      },
      applyFixes: false,
      forceProduction: false,
      now: FIXED_NOW,
    });
    expect(report.generatedAt).toBe("2026-07-26T12:00:00.000Z");
    expect(report.environment.isProduction).toBe(false);
    expect(report.hasFailures).toBe(false);

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId["secrets-encryption-key"]?.status).toBe("skipped");
    expect(byId["clerk-production-keys"]?.status).toBe("skipped");
    expect(byId["security-headers"]?.status).toBe("pass");
    expect(byId["database-url-tls"]?.status).toBe("pass");
  });

  it("production missing SECRETS_ENCRYPTION_KEY fails closed", async () => {
    const report = await runHardeningPass({
      env: {
        VERCEL_ENV: "production",
        DATABASE_URL:
          "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example",
        CLERK_SECRET_KEY: "sk_live_example",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      },
      now: FIXED_NOW,
    });
    expect(report.hasFailures).toBe(true);
    const secrets = report.checks.find((c) => c.id === "secrets-encryption-key");
    expect(secrets?.status).toBe("fail");
    expect(secrets?.message).toMatch(/SECRETS_ENCRYPTION_KEY/);
    // Guard messages must never echo key material (base64 blobs).
    expect(secrets?.message).not.toMatch(/[A-Za-z0-9+/]{40,}={0,2}/);
    expect(secrets?.remediation?.runbook).toMatch(/field-encryption/);
    expect(() => assertHardeningReport(report)).toThrow(/Site hardening failed/);
  });

  it("forceProduction grades secrets/clerk even when VERCEL_ENV is preview", async () => {
    // Regression: forceProduction used `VERCEL_ENV ?? "production"`, which
    // kept preview and let pure guards no-op (silent false pass for --prod).
    const report = await runHardeningPass({
      env: {
        VERCEL_ENV: "preview",
        DATABASE_URL:
          "postgresql://u:p@ep-other-host.example.com/db?sslmode=require",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_preview",
        CLERK_SECRET_KEY: "sk_test_preview",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      },
      forceProduction: true,
      now: FIXED_NOW,
    });
    expect(report.environment.isProduction).toBe(true);
    const secrets = report.checks.find((c) => c.id === "secrets-encryption-key");
    const clerk = report.checks.find((c) => c.id === "clerk-production-keys");
    expect(secrets?.status).toBe("fail");
    expect(clerk?.status).toBe("fail");
    expect(report.hasFailures).toBe(true);
  });

  it("production Clerk test keys fail; override is warn", async () => {
    const base = {
      VERCEL_ENV: "production",
      DATABASE_URL:
        "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require",
      SECRETS_ENCRYPTION_KEY: validKeyB64(),
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_abc",
      CLERK_SECRET_KEY: "sk_test_abc",
      NEXT_PUBLIC_APP_URL: "https://example.com",
    };

    const failReport = await runHardeningPass({ env: base, now: FIXED_NOW });
    expect(
      failReport.checks.find((c) => c.id === "clerk-production-keys")?.status,
    ).toBe("fail");
    expect(failReport.hasFailures).toBe(true);

    const warnReport = await runHardeningPass({
      env: { ...base, ALLOW_CLERK_TEST_KEYS: "1" },
      now: FIXED_NOW,
    });
    expect(
      warnReport.checks.find((c) => c.id === "clerk-production-keys")?.status,
    ).toBe("warn");
    expect(warnReport.hasFailures).toBe(false);
  });

  it("non-production pointing at protected host fails isolation", async () => {
    const report = await runHardeningPass({
      env: {
        VERCEL_ENV: "preview",
        DATABASE_URL:
          "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require",
      },
      now: FIXED_NOW,
    });
    const isolation = report.checks.find(
      (c) => c.id === "database-env-isolation",
    );
    expect(isolation?.status).toBe("fail");
    expect(isolation?.message).not.toContain("u:p@");
    expect(report.hasFailures).toBe(true);
  });

  it("self-fix appends sslmode to process-local env bag", async () => {
    const env: Record<string, string | undefined> = {
      DATABASE_URL: "postgresql://u:p@db.example.com:5432/app",
    };
    const report = await runHardeningPass({
      env,
      applyFixes: true,
      forceProduction: false,
      now: FIXED_NOW,
    });
    const tls = report.checks.find((c) => c.id === "database-url-tls");
    expect(tls?.status).toBe("fixed");
    expect(env.DATABASE_URL).toContain("sslmode=require");
    expect(report.fixLogs).toHaveLength(1);
    expect(report.fixLogs[0]?.revert).toMatch(/Restore/);
    // Never put the raw URL in the fix log.
    expect(report.fixLogs[0]?.changed).not.toContain("u:p@");
  });

  it("formats human and JSON reports without secret values", async () => {
    const report = await runHardeningPass({
      env: {
        VERCEL_ENV: "production",
        DATABASE_URL:
          "postgresql://user:super-secret-password@db.example.com/db?sslmode=require",
        SECRETS_ENCRYPTION_KEY: validKeyB64(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_ok",
        CLERK_SECRET_KEY: "sk_live_ok",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      },
      now: FIXED_NOW,
    });
    const text = formatHardeningReportText(report);
    const json = formatHardeningReportJson(report);
    expect(text).toContain("site hardening");
    expect(text).not.toContain("super-secret-password");
    expect(json).not.toContain("super-secret-password");
    expect(JSON.parse(json).summary).toBeDefined();
  });

  it("self-hosted without Vercel does not crash", async () => {
    const report = await runHardeningPass({
      env: {},
      now: FIXED_NOW,
    });
    expect(report.environment.isVercel).toBe(false);
    expect(report.checks.length).toBe(HARDENING_CHECKS.length);
  });
});
