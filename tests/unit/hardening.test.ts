/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import { evaluateBuildHardeningChecks } from "../../scripts/hardening-pass.mjs";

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
        "production-database-binding",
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
    expect(byId["production-database-binding"]?.status).toBe("skipped");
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
      EXPECTED_DATABASE_HOST: "ep-noisy-wildflower-amb4t05z",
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

  describe("production-database-binding (#1374)", () => {
    const NONPROD_URL =
      "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const CANONICAL_PROD_URL =
      "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const OVERRIDE_URL =
      "postgresql://u:p@ep-custom-override-host.example.com/db?sslmode=require";
    const NONPROD_HOST =
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech";

    function byId(env: Record<string, string | undefined>) {
      const checks = evaluateBuildHardeningChecks(env);
      return {
        binding: checks.find((c) => c.id === "production-database-binding"),
        isolation: checks.find((c) => c.id === "database-env-isolation"),
      };
    }

    function withProtectedHosts<T>(
      value: string,
      run: () => T,
    ): T {
      const previous = process.env.PROTECTED_DATABASE_HOSTS;
      process.env.PROTECTED_DATABASE_HOSTS = value;
      try {
        return run();
      } finally {
        if (previous === undefined) {
          delete process.env.PROTECTED_DATABASE_HOSTS;
        } else {
          process.env.PROTECTED_DATABASE_HOSTS = previous;
        }
      }
    }

    it("production + matching declared host passes", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "production",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-example-nonprod",
      });
      expect(binding?.status).toBe("pass");
      expect(isolation?.status).toBe("pass");
    });

    it("production + mismatched declared host fails and names the actual host", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "production",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-noisy-wildflower-amb4t05z",
      });
      expect(binding?.status).toBe("fail");
      expect(binding?.severity).toBe("fail");
      expect(binding?.message).toContain(NONPROD_HOST);
      expect(binding?.message).toContain("ep-noisy-wildflower-amb4t05z");
      expect(binding?.remediation).toMatch(/DEPLOYMENT\.md/);
      expect(isolation?.status).toBe("pass");
    });

    it("production + unset EXPECTED_DATABASE_HOST fails closed and names the actual host", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "PRODUCTION",
        DATABASE_URL: NONPROD_URL,
      });
      expect(binding?.status).toBe("fail");
      expect(binding?.severity).toBe("fail");
      expect(binding?.message).toMatch(/must declare EXPECTED_DATABASE_HOST/i);
      expect(binding?.message).toContain(NONPROD_HOST);
      expect(binding?.remediation).toMatch(/DEPLOYMENT\.md/);
      expect(isolation?.status).toBe("pass");
    });

    it("production + missing or unparseable DATABASE_URL fails", () => {
      const missing = byId({
        VERCEL_ENV: "production",
        EXPECTED_DATABASE_HOST: "ep-example-nonprod",
      });
      expect(missing.binding?.status).toBe("fail");
      expect(missing.binding?.severity).toBe("fail");
      expect(missing.binding?.remediation).toMatch(/DEPLOYMENT\.md/);
      expect(missing.isolation?.status).toBe("pass");

      const unparseable = byId({
        VERCEL_ENV: "production",
        DATABASE_URL: "not-a-url",
        EXPECTED_DATABASE_HOST: "ep-example-nonprod",
      });
      expect(unparseable.binding?.status).toBe("fail");
      expect(unparseable.binding?.message).toMatch(/missing or unparseable/i);
      expect(unparseable.isolation?.status).toBe("pass");
    });

    it("non-production + no declaration is skipped", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "preview",
        DATABASE_URL: NONPROD_URL,
      });
      expect(binding?.status).toBe("skipped");
      expect(isolation?.status).toBe("pass");
    });

    it("non-production + matching declaration passes", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "preview",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-example-nonprod",
      });
      expect(binding?.status).toBe("pass");
      expect(isolation?.status).toBe("pass");
    });

    it("non-production + mismatched declaration fails and names the actual host", () => {
      const { binding, isolation } = byId({
        VERCEL_ENV: "preview",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-noisy-wildflower-amb4t05z",
      });
      expect(binding?.status).toBe("fail");
      expect(binding?.severity).toBe("fail");
      expect(binding?.message).toContain(NONPROD_HOST);
      expect(binding?.message).toContain("ep-noisy-wildflower-amb4t05z");
      expect(binding?.remediation).toMatch(/DEPLOYMENT\.md/);
      expect(isolation?.status).toBe("pass");
    });

    it("PROTECTED_DATABASE_HOSTS override fully replaces the isolation list (match fails)", () => {
      const { isolation, binding } = withProtectedHosts(
        "ep-custom-override-host",
        () =>
          byId({
            VERCEL_ENV: "preview",
            DATABASE_URL: OVERRIDE_URL,
          }),
      );
      expect(isolation?.status).toBe("fail");
      expect(binding?.status).toBe("skipped");
    });

    it("PROTECTED_DATABASE_HOSTS override unions with the isolation list (built-ins never removed)", () => {
      const { isolation, binding } = withProtectedHosts(
        "ep-custom-override-host",
        () =>
          byId({
            VERCEL_ENV: "preview",
            DATABASE_URL: CANONICAL_PROD_URL,
          }),
      );
      expect(isolation?.status).toBe("fail");
      expect(binding?.status).toBe("skipped");
    });
  });

  describe("production-database-binding in-app registry (#1384)", () => {
    const NONPROD_URL =
      "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const NONPROD_HOST =
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech";

    async function inAppById(env: Record<string, string | undefined>) {
      const report = await runHardeningPass({ env, now: FIXED_NOW });
      return {
        report,
        binding: report.checks.find(
          (c) => c.id === "production-database-binding",
        ),
      };
    }

    it("production + matching declared host passes", async () => {
      const { binding, report } = await inAppById({
        VERCEL_ENV: "production",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-example-nonprod",
        SECRETS_ENCRYPTION_KEY: validKeyB64(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_ok",
        CLERK_SECRET_KEY: "sk_live_ok",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      });
      expect(binding?.status).toBe("pass");
      expect(binding?.message).toContain(NONPROD_HOST);
      expect(binding?.message).toContain("ep-example-nonprod");
      expect(report.hasFailures).toBe(false);
    });

    it("production + mismatched declared host fails and names both hosts", async () => {
      const { binding, report } = await inAppById({
        VERCEL_ENV: "production",
        DATABASE_URL: NONPROD_URL,
        EXPECTED_DATABASE_HOST: "ep-noisy-wildflower-amb4t05z",
        SECRETS_ENCRYPTION_KEY: validKeyB64(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_ok",
        CLERK_SECRET_KEY: "sk_live_ok",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      });
      expect(binding?.status).toBe("fail");
      expect(binding?.severity).toBe("fail");
      expect(binding?.message).toContain(NONPROD_HOST);
      expect(binding?.message).toContain("ep-noisy-wildflower-amb4t05z");
      expect(binding?.remediation?.runbook).toMatch(/DEPLOYMENT\.md/);
      expect(report.hasFailures).toBe(true);
    });

    it("production + no declaration fails closed and names the actual host", async () => {
      const { binding } = await inAppById({
        VERCEL_ENV: "PRODUCTION",
        DATABASE_URL: NONPROD_URL,
        SECRETS_ENCRYPTION_KEY: validKeyB64(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_ok",
        CLERK_SECRET_KEY: "sk_live_ok",
        NEXT_PUBLIC_APP_URL: "https://example.com",
      });
      expect(binding?.status).toBe("fail");
      expect(binding?.message).toMatch(/must declare EXPECTED_DATABASE_HOST/i);
      expect(binding?.message).toContain(NONPROD_HOST);
    });

    it("non-production + no declaration is skipped", async () => {
      const { binding, report } = await inAppById({
        VERCEL_ENV: "preview",
        DATABASE_URL: NONPROD_URL,
      });
      expect(binding?.status).toBe("skipped");
      expect(report.hasFailures).toBe(false);
    });
  });

  describe("hardening registry parity (#1384)", () => {
    /**
     * Checks that exist only in the in-app registry on purpose. The build
     * pass is the fail-closed deploy subset; these are doctor/dashboard
     * checks that are not (and need not be) Vercel-build throw gates.
     * Adding an id here is the documented way to keep a check one-sided —
     * do not change the comparison to ignore unknown drift.
     */
    const IN_APP_ONLY_CHECK_IDS: readonly string[] = [
      // Canonical key + TLS are runtime/setup doctor checks. The Vercel
      // build already consumes DATABASE_URL via Prisma; a missing/legacy
      // key fails there independently of this registry.
      "database-url-canonical",
      "database-url-tls",
      // In-repo next.config / middleware posture, not an env-var deploy gate.
      "security-headers",
      // Warn-only production URL hygiene; the build pass is fail-closed env gates.
      "app-url-https",
    ];

    /**
     * Checks that exist only in the build pass on purpose. Empty: every
     * build-pass check must appear on the admin dashboard (#1384).
     */
    const BUILD_ONLY_CHECK_IDS: readonly string[] = [];

    function buildRegistryIds(): string[] {
      // The build pass always emits every registered check. Snapshot from
      // both a production and a non-production bag so a future conditional
      // push still appears in the union.
      const preview = evaluateBuildHardeningChecks({
        VERCEL_ENV: "preview",
        DATABASE_URL:
          "postgresql://u:p@ep-other-host.example.com/db?sslmode=require",
      });
      const production = evaluateBuildHardeningChecks({
        VERCEL_ENV: "production",
        DATABASE_URL:
          "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require",
        EXPECTED_DATABASE_HOST: "ep-noisy-wildflower-amb4t05z",
      });
      return [
        ...new Set(
          [...preview, ...production].map((check) => check.id),
        ),
      ].sort();
    }

    it("fails when a check id exists in one registry and not the other", () => {
      const inAppIds = new Set(HARDENING_CHECKS.map((c) => c.id));
      const buildIds = new Set(buildRegistryIds());
      const inAppOnlyAllow = new Set(IN_APP_ONLY_CHECK_IDS);
      const buildOnlyAllow = new Set(BUILD_ONLY_CHECK_IDS);

      for (const id of IN_APP_ONLY_CHECK_IDS) {
        expect(
          inAppIds.has(id),
          `${id} is allowlisted as in-app-only but is not in HARDENING_CHECKS`,
        ).toBe(true);
        expect(
          buildIds.has(id),
          `${id} is allowlisted as in-app-only but now exists in the build pass — remove the allowlist entry`,
        ).toBe(false);
      }
      for (const id of BUILD_ONLY_CHECK_IDS) {
        expect(
          buildIds.has(id),
          `${id} is allowlisted as build-only but is not in the build pass`,
        ).toBe(true);
        expect(
          inAppIds.has(id),
          `${id} is allowlisted as build-only but now exists in the in-app registry — remove the allowlist entry`,
        ).toBe(false);
      }

      const missingFromInApp = [...buildIds].filter(
        (id) => !inAppIds.has(id) && !buildOnlyAllow.has(id),
      );
      const missingFromBuild = [...inAppIds].filter(
        (id) => !buildIds.has(id) && !inAppOnlyAllow.has(id),
      );

      expect(
        missingFromInApp,
        missingFromInApp.length > 0
          ? `check id(s) present in the build pass but missing from the in-app registry: ${missingFromInApp.join(", ")}`
          : undefined,
      ).toEqual([]);
      expect(
        missingFromBuild,
        missingFromBuild.length > 0
          ? `check id(s) present in the in-app registry but missing from the build pass: ${missingFromBuild.join(", ")}`
          : undefined,
      ).toEqual([]);
    });
  });
});


it('hardening reports a production failure even with the obsolete missing-key override (#534)', async () => {
  const report = await runHardeningPass({ env: { NODE_ENV: 'production', ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: '1' } });
  const check = report.checks.find(c => c.id === 'secrets-encryption-key');
  expect(check?.status).toBe('fail');
  expect(() => assertHardeningReport(report)).toThrow(/SECRETS_ENCRYPTION_KEY/);
});
