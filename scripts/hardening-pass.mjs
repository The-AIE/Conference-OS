#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Build-time hardening pass (issue #667).
 *
 * Pure Node ESM twin of the TypeScript registry for the Vercel build path
 * (`scripts/build.mjs`). Check **ids**, severities, and validators match the
 * app registry in `src/lib/hardening/` — definitions stay in the guard modules
 * below; this file only orchestrates and grades.
 *
 * Does not apply auto-fixes (operators own host env vars). Fail-severity
 * findings throw so production deploy gates are not weakened.
 *
 * Self-hosted / non-Vercel: safe to import; checks no-op or skip when env is
 * not production rather than crashing on missing VERCEL_*.
 */

import {
  extractDatabaseHostname,
  validateNonProductionDatabaseIsolation,
} from "./database-env-guard.mjs";
import {
  isClerkTestKey,
  isClerkTestKeysOverrideEnabled,
  isProductionAuthEnvironment,
  validateClerkProductionKeys,
  formatClerkTestKeysOverrideWarning,
} from "./clerk-production-keys.mjs";
import {
  decodeSecretsEncryptionKeyBytes,
  isProductionSecretsEnvironment,
  validateSecretsEncryptionKey,
} from "./secrets-encryption-key-guard.mjs";
import { isCanonicalProductionDatabaseHost } from "./migrate-deploy-policy.mjs";

/**
 * @typedef {"pass" | "warn" | "fail" | "skipped"} HardeningStatus
 * @typedef {{
 *   id: string,
 *   title: string,
 *   status: HardeningStatus,
 *   severity: "fail" | "warn" | "info",
 *   selfFixable: boolean,
 *   message: string,
 *   remediation?: string,
 * }} HardeningCheckResult
 * @typedef {{
 *   generatedAt: string,
 *   environment: {
 *     vercelEnv: string | null,
 *     appEnv: string | null,
 *     isVercel: boolean,
 *     isProduction: boolean,
 *   },
 *   checks: HardeningCheckResult[],
 *   summary: { pass: number, warn: number, fail: number, fixed: number, skipped: number },
 *   hasFailures: boolean,
 * }} HardeningReport
 */

const PRODUCTION_DATABASE_BINDING_ID = "production-database-binding";
const PRODUCTION_DATABASE_BINDING_TITLE = "Declared database binding";
const PRODUCTION_DATABASE_BINDING_REMEDIATION =
  "Set EXPECTED_DATABASE_HOST on the Vercel project environment variables for this environment to the host marker this deploy is supposed to use. See docs/DEPLOYMENT.md.";

/**
 * Production means VERCEL_ENV (case-insensitive) === "production".
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {boolean}
 */
function isVercelProductionEnvironment(env) {
  return String(env.VERCEL_ENV ?? "").trim().toLowerCase() === "production";
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string}
 */
function declaredExpectedDatabaseHost(env) {
  const raw = env.EXPECTED_DATABASE_HOST;
  if (raw == null) return "";
  return String(raw).trim();
}

/**
 * Assert the resolved DATABASE_URL host matches the declared
 * EXPECTED_DATABASE_HOST (issue #1374). Does not read the protected-host
 * list — declaration is independent of database-env-isolation.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {HardeningCheckResult}
 */
function evaluateProductionDatabaseBinding(env) {
  const id = PRODUCTION_DATABASE_BINDING_ID;
  const title = PRODUCTION_DATABASE_BINDING_TITLE;
  const expected = declaredExpectedDatabaseHost(env);
  const isProduction = isVercelProductionEnvironment(env);
  const host = extractDatabaseHostname(env.DATABASE_URL);
  const hostLabel = host ?? "(unparseable)";

  if (!isProduction && !expected) {
    return {
      id,
      title,
      status: "skipped",
      severity: "fail",
      selfFixable: false,
      message:
        "Non-production environment has no EXPECTED_DATABASE_HOST — covered by database-env-isolation.",
    };
  }

  if (!expected) {
    return {
      id,
      title,
      status: "fail",
      severity: "fail",
      selfFixable: false,
      message:
        `Production must declare EXPECTED_DATABASE_HOST; resolved DATABASE_URL host is ${hostLabel}.`,
      remediation: PRODUCTION_DATABASE_BINDING_REMEDIATION,
    };
  }

  if (!host) {
    return {
      id,
      title,
      status: "fail",
      severity: "fail",
      selfFixable: false,
      message:
        `DATABASE_URL is missing or unparseable; cannot verify declared EXPECTED_DATABASE_HOST (${expected}).`,
      remediation: PRODUCTION_DATABASE_BINDING_REMEDIATION,
    };
  }

  // Fingerprint match: case-insensitive substring, same helper as
  // migrate-deploy-policy.mjs. The marker is EXPECTED_DATABASE_HOST only.
  if (!isCanonicalProductionDatabaseHost(host, expected)) {
    return {
      id,
      title,
      status: "fail",
      severity: "fail",
      selfFixable: false,
      message:
        `DATABASE_URL host (${host}) does not match declared EXPECTED_DATABASE_HOST (${expected}).`,
      remediation: PRODUCTION_DATABASE_BINDING_REMEDIATION,
    };
  }

  return {
    id,
    title,
    status: "pass",
    severity: "fail",
    selfFixable: false,
    message:
      `DATABASE_URL host (${host}) matches declared EXPECTED_DATABASE_HOST (${expected}).`,
  };
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {HardeningCheckResult[]}
 */
export function evaluateBuildHardeningChecks(env = process.env) {
  /** @type {HardeningCheckResult[]} */
  const checks = [];

  // ── database-env-isolation (issue #229) ──────────────────────────────
  {
    const id = "database-env-isolation";
    const isolationError = validateNonProductionDatabaseIsolation(
      env.DATABASE_URL,
      {
        vercelEnv: env.VERCEL_ENV,
        allowProductionDatabaseUrl: env.ALLOW_PRODUCTION_DATABASE_URL === "1",
      },
    );
    if (
      env.ALLOW_PRODUCTION_DATABASE_URL === "1" &&
      String(env.VERCEL_ENV ?? "").toLowerCase() !== "production"
    ) {
      checks.push({
        id,
        title: "Non-production database isolation",
        status: "warn",
        severity: "fail",
        selfFixable: false,
        message:
          "ALLOW_PRODUCTION_DATABASE_URL=1 is set outside Vercel production — isolation gate suppressed.",
        remediation:
          "Unset ALLOW_PRODUCTION_DATABASE_URL on Preview/Development. Runbook: docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
      });
    } else if (isolationError) {
      checks.push({
        id,
        title: "Non-production database isolation",
        status: "fail",
        severity: "fail",
        selfFixable: false,
        message: isolationError,
        remediation:
          "Point non-production DATABASE_URL at conference-os-nonprod. Runbook: docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
      });
    } else {
      checks.push({
        id,
        title: "Non-production database isolation",
        status: "pass",
        severity: "fail",
        selfFixable: false,
        message:
          "Non-production environments are not targeting a protected Production host.",
      });
    }
  }

  // ── production-database-binding (issue #1374) ────────────────────────
  checks.push(evaluateProductionDatabaseBinding(env));

  // ── secrets-encryption-key (issue #637) ──────────────────────────────
  {
    const id = "secrets-encryption-key";
    if (!isProductionSecretsEnvironment(env)) {
      checks.push({
        id,
        title: "SECRETS_ENCRYPTION_KEY (production)",
        status: "skipped",
        severity: "fail",
        selfFixable: false,
        message:
          "Not a production secrets environment — key optional for local/preview.",
      });
    } else if (env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY === "1") {
      const decoded = decodeSecretsEncryptionKeyBytes(
        env.SECRETS_ENCRYPTION_KEY,
      );
      if (!decoded.ok) {
        checks.push({
          id,
          title: "SECRETS_ENCRYPTION_KEY (production)",
          status: "warn",
          severity: "fail",
          selfFixable: false,
          message:
            "ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 is set and SECRETS_ENCRYPTION_KEY is missing or invalid — production hard-assert suppressed.",
          remediation:
            "Set SECRETS_ENCRYPTION_KEY (openssl rand -base64 32) and remove the escape hatch. Runbook: docs/runbooks/field-encryption.md",
        });
      } else {
        checks.push({
          id,
          title: "SECRETS_ENCRYPTION_KEY (production)",
          status: "pass",
          severity: "fail",
          selfFixable: false,
          message:
            "SECRETS_ENCRYPTION_KEY is present and decodes to 32 bytes (escape hatch also set).",
        });
      }
    } else {
      const error = validateSecretsEncryptionKey(env);
      if (error) {
        checks.push({
          id,
          title: "SECRETS_ENCRYPTION_KEY (production)",
          status: "fail",
          severity: "fail",
          selfFixable: false,
          message: error,
          remediation:
            "Set SECRETS_ENCRYPTION_KEY in Production scope. Runbook: docs/runbooks/field-encryption.md",
        });
      } else {
        checks.push({
          id,
          title: "SECRETS_ENCRYPTION_KEY (production)",
          status: "pass",
          severity: "fail",
          selfFixable: false,
          message:
            "SECRETS_ENCRYPTION_KEY is present and decodes to 32 bytes.",
        });
      }
    }
  }

  // ── clerk-production-keys (issue #120) ───────────────────────────────
  {
    const id = "clerk-production-keys";
    if (!isProductionAuthEnvironment(env)) {
      checks.push({
        id,
        title: "Clerk production keys (no pk_test_/sk_test_)",
        status: "skipped",
        severity: "fail",
        selfFixable: false,
        message:
          "Not a production auth environment — development Clerk keys are allowed.",
      });
    } else {
      const hasTest =
        isClerkTestKey(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, "publishable") ||
        isClerkTestKey(env.CLERK_SECRET_KEY, "secret");

      if (hasTest && isClerkTestKeysOverrideEnabled(env)) {
        checks.push({
          id,
          title: "Clerk production keys (no pk_test_/sk_test_)",
          status: "warn",
          severity: "fail",
          selfFixable: false,
          message:
            "Production is using Clerk development key prefixes while ALLOW_CLERK_TEST_KEYS=1 is set.",
          remediation:
            "Install pk_live_/sk_live_ and remove ALLOW_CLERK_TEST_KEYS. Runbook: docs/runbooks/issue-120-clerk-production-keys.md",
        });
      } else {
        const error = validateClerkProductionKeys(env);
        if (error) {
          checks.push({
            id,
            title: "Clerk production keys (no pk_test_/sk_test_)",
            status: "fail",
            severity: "fail",
            selfFixable: false,
            message: error,
            remediation:
              "Set matched Production Clerk keys. Runbook: docs/runbooks/issue-120-clerk-production-keys.md",
          });
        } else {
          checks.push({
            id,
            title: "Clerk production keys (no pk_test_/sk_test_)",
            status: "pass",
            severity: "fail",
            selfFixable: false,
            message:
              "Clerk keys are not development prefixes in this production context.",
          });
        }
      }
    }
  }

  return checks;
}

/**
 * @param {HardeningCheckResult[]} checks
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {HardeningReport}
 */
export function buildHardeningReport(checks, env = process.env) {
  const summary = {
    pass: 0,
    warn: 0,
    fail: 0,
    fixed: 0,
    skipped: 0,
  };
  for (const check of checks) {
    if (check.status in summary) {
      summary[check.status] += 1;
    }
  }
  const vercelEnv = env.VERCEL_ENV?.trim() || null;
  const appEnv = env.NEXT_PUBLIC_APP_ENV?.trim() || null;
  return {
    generatedAt: new Date().toISOString(),
    environment: {
      vercelEnv,
      appEnv,
      isVercel: env.VERCEL === "1",
      isProduction:
        vercelEnv === "production" || appEnv === "production",
    },
    checks,
    summary,
    hasFailures: summary.fail > 0,
  };
}

/**
 * @param {HardeningReport} report
 * @returns {string}
 */
export function formatBuildHardeningReport(report) {
  const lines = [
    `[hardening] ${report.checks.length} check(s) — ` +
      `${report.summary.pass} pass, ${report.summary.warn} warn, ` +
      `${report.summary.fail} fail, ${report.summary.skipped} skipped`,
  ];
  for (const check of report.checks) {
    const glyph =
      check.status === "pass"
        ? "✓"
        : check.status === "warn"
          ? "△"
          : check.status === "fail"
            ? "✗"
            : "○";
    lines.push(`  ${glyph} [${check.id}] ${check.message}`);
    if (check.remediation && check.status !== "pass" && check.status !== "skipped") {
      lines.push(`      → ${check.remediation}`);
    }
  }
  return lines.join("\n");
}

/**
 * Run build hardening and throw on fail-severity findings.
 * Preserves prior build.mjs behaviour: isolation + secrets + clerk gates.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @param {{ warn?: (message: string) => void, log?: (message: string) => void }} [io]
 * @returns {HardeningReport}
 */
export function assertBuildHardeningPass(
  env = process.env,
  io = {
    warn: (message) => console.warn(message),
    log: (message) => console.log(message),
  },
) {
  const checks = evaluateBuildHardeningChecks(env);
  const report = buildHardeningReport(checks, env);
  io.log?.(formatBuildHardeningReport(report));

  // Loud Clerk override warning (same as assertClerkProductionKeys).
  if (
    isProductionAuthEnvironment(env) &&
    isClerkTestKeysOverrideEnabled(env) &&
    (isClerkTestKey(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, "publishable") ||
      isClerkTestKey(env.CLERK_SECRET_KEY, "secret"))
  ) {
    io.warn?.(formatClerkTestKeysOverrideWarning());
  }

  if (report.hasFailures) {
    const failures = report.checks.filter((c) => c.status === "fail");
    const detail = failures
      .map((f) => `- [${f.id}] ${f.message}`)
      .join("\n");
    throw new Error(
      `Site hardening failed (${failures.length} check(s)):\n${detail}`,
    );
  }

  return report;
}
