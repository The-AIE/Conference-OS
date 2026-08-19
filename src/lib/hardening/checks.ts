/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Declarative hardening check registry (issue #667).
 *
 * Each check wraps an existing pure validator — definitions live in the guard
 * modules, not here. This file only registers severity, self-fixability, and
 * remediation text so setup / admin / CLI / build share one surface.
 */

import {
  getCanonicalDatabaseUrl,
  hasDatabaseTlsEnforcement,
  isLocalDatabaseHost,
  extractDatabaseHostname,
  validateCanonicalDatabaseUrlSource,
  validateDatabaseUrlTls,
  validateNonProductionDatabaseIsolation,
} from "@/lib/database-url";
import { matchesProtectedDatabaseHost } from "@/lib/protected-database-hosts";
import {
  isClerkTestKey,
  isClerkTestKeysOverrideEnabled,
  isProductionAuthEnvironment,
  validateClerkProductionKeys,
} from "@/lib/clerk-production-keys";
import {
  decodeSecretsEncryptionKeyBytes,
  isProductionSecretsEnvironment,
  validateSecretsEncryptionKey,
} from "@/lib/secrets-encryption-key-guard";
import { buildSecurityHeaders } from "@/lib/security-headers";
import type {
  HardeningCheckDefinition,
  HardeningCheckResult,
  HardeningContext,
  HardeningEnv,
} from "./types";

const PRODUCTION_SETUP = "docs/runbooks/production-setup.md";

/** Headers every install must emit via next.config → buildSecurityHeaders(). */
export const REQUIRED_SECURITY_HEADER_KEYS = [
  "X-Content-Type-Options",
  "Referrer-Policy",
  "Permissions-Policy",
  "X-Frame-Options",
  "Strict-Transport-Security",
] as const;

function isProductionContext(ctx: HardeningContext): boolean {
  if (ctx.forceProduction) return true;
  return (
    ctx.env.VERCEL_ENV === "production" ||
    ctx.env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Env bag for production-gated validators when `--prod` / forceProduction is set.
 *
 * Must **overwrite** VERCEL_ENV (not `??`), otherwise `npm run harden -- --prod`
 * against a preview/dev env bag would keep VERCEL_ENV=preview and the pure
 * guards (`isProductionSecretsEnvironment`, `isProductionAuthEnvironment`)
 * would no-op — a silent security false pass.
 */
function envForProductionGate(ctx: HardeningContext): HardeningEnv {
  if (!ctx.forceProduction) return ctx.env;
  return { ...ctx.env, VERCEL_ENV: "production" };
}

function envFlag(env: HardeningEnv, key: string): boolean {
  return env[key] === "1";
}

function baseResult(
  check: Pick<
    HardeningCheckDefinition,
    "id" | "title" | "severity" | "selfFixable" | "remediation"
  >,
  status: HardeningCheckResult["status"],
  message: string,
  extras: Partial<HardeningCheckResult> = {},
): HardeningCheckResult {
  return {
    id: check.id,
    title: check.title,
    status,
    severity: check.severity,
    selfFixable: check.selfFixable,
    message,
    remediation:
      status === "pass" || status === "skipped" || status === "fixed"
        ? undefined
        : check.remediation,
    ...extras,
  };
}

/**
 * Append sslmode=require to a postgres URL when missing.
 * Never logs or returns credential material — callers redact.
 */
export function withDatabaseUrlTls(databaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return databaseUrl;
  }
  if (hasDatabaseTlsEnforcement(databaseUrl)) {
    return databaseUrl;
  }
  parsed.searchParams.set("sslmode", "require");
  return parsed.toString();
}

function checkCanonicalDatabaseUrl(
  ctx: HardeningContext,
): HardeningCheckResult {
  const meta = {
    id: "database-url-canonical",
    title: "Canonical DATABASE_URL source",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Set unprefixed DATABASE_URL; do not rely on Marketplace sidecar keys.",
      steps: [
        "Open the host console for this environment (Vercel Project → Settings → Environment Variables, or your platform equivalent).",
        "Set DATABASE_URL to the pooled Postgres connection string for this environment only.",
        "Remove or leave unused any conferenceos_* / POSTGRES_* aliases — the app never reads them as a substitute.",
        "Redeploy so the new value is live.",
      ],
      console: "Vercel → Project → Settings → Environment Variables",
      permission: "Project Developer or higher",
      runbook: "docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
    },
  };
  const error = validateCanonicalDatabaseUrlSource(ctx.env);
  if (!error) {
    const url = getCanonicalDatabaseUrl(ctx.env);
    if (!url) {
      return baseResult(
        meta,
        isProductionContext(ctx) ? "fail" : "skipped",
        isProductionContext(ctx)
          ? "DATABASE_URL is unset in a production-gated context."
          : "DATABASE_URL unset — skipped outside production gate.",
      );
    }
    // validateDatabaseUrlTls deliberately defers malformed-URL reporting to
    // "other validators" (bootstrap/Prisma) — this hardening report is one
    // of those other validators, so it must not report "pass" on a value
    // that is not even a parseable postgres URL.
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
        return baseResult(
          meta,
          "fail",
          `DATABASE_URL scheme must be postgres:// or postgresql://, got "${parsed.protocol}".`,
        );
      }
    } catch {
      return baseResult(
        meta,
        "fail",
        "DATABASE_URL is not a parseable connection string.",
      );
    }
    return baseResult(meta, "pass", "DATABASE_URL is set via the canonical key.");
  }
  return baseResult(meta, "fail", error);
}

function checkDatabaseUrlTls(ctx: HardeningContext): HardeningCheckResult {
  const meta = {
    id: "database-url-tls",
    title: "DATABASE_URL TLS (sslmode)",
    severity: "fail" as const,
    selfFixable: true,
    remediation: {
      summary:
        "Require TLS on remote Postgres URLs (sslmode=require or stricter).",
      steps: [
        "Edit DATABASE_URL for this environment and add sslmode=require (or verify-ca / verify-full).",
        "Or run `npm run harden -- --fix` locally to append sslmode=require to the process env for this shell only.",
        "Do not leave ALLOW_INSECURE_DATABASE_URL=1 set outside deliberate non-TLS lab targets.",
      ],
      console: "Vercel → Project → Settings → Environment Variables",
      permission: "Project Developer or higher",
      runbook: PRODUCTION_SETUP,
    },
  };

  const databaseUrl = getCanonicalDatabaseUrl(ctx.env);
  if (!databaseUrl) {
    return baseResult(
      meta,
      "skipped",
      "No DATABASE_URL to evaluate for TLS.",
    );
  }

  if (envFlag(ctx.env, "ALLOW_INSECURE_DATABASE_URL")) {
    return baseResult(
      meta,
      isProductionContext(ctx) ? "warn" : "pass",
      "ALLOW_INSECURE_DATABASE_URL=1 is set — TLS requirement suppressed.",
      {
        remediation: {
          ...meta.remediation,
          summary:
            "Unset ALLOW_INSECURE_DATABASE_URL unless this is a deliberate non-TLS lab target.",
        },
      },
    );
  }

  const error = validateDatabaseUrlTls(databaseUrl, { allowInsecure: false });
  if (!error) {
    return baseResult(meta, "pass", "DATABASE_URL enforces TLS (or is local-only).");
  }
  return baseResult(meta, "fail", error);
}

function fixDatabaseUrlTls(
  ctx: HardeningContext,
  prior: HardeningCheckResult,
): HardeningCheckResult {
  const meta = {
    id: "database-url-tls",
    title: "DATABASE_URL TLS (sslmode)",
    severity: "fail" as const,
    selfFixable: true,
    remediation: prior.remediation ?? {
      summary: "Require TLS on remote Postgres URLs.",
      steps: [],
      runbook: PRODUCTION_SETUP,
    },
  };

  // Never mutate env during a production Vercel build — fail closed instead.
  if (ctx.env.VERCEL === "1" && ctx.env.VERCEL_ENV === "production") {
    return prior;
  }

  const original = getCanonicalDatabaseUrl(ctx.env);
  if (!original) return prior;

  const host = extractDatabaseHostname(original);
  if (host && isLocalDatabaseHost(host)) {
    return prior;
  }

  const fixed = withDatabaseUrlTls(original);
  if (fixed === original) {
    return prior;
  }

  // Process-local only. Does not push to Vercel/Neon.
  if (ctx.env === process.env) {
    process.env.DATABASE_URL = fixed;
  } else {
    (ctx.env as Record<string, string | undefined>).DATABASE_URL = fixed;
  }

  return baseResult(
    meta,
    "fixed",
    "Appended sslmode=require to process DATABASE_URL for this run only.",
    {
      fixLog: {
        checkId: meta.id,
        changed:
          "process env DATABASE_URL now includes sslmode=require (value not logged).",
        revert:
          "Restore the previous DATABASE_URL in your shell or host env, or unset and re-export the original connection string. This fix does not change Vercel/Neon.",
      },
    },
  );
}

function checkDatabaseIsolation(ctx: HardeningContext): HardeningCheckResult {
  const meta = {
    id: "database-env-isolation",
    title: "Non-production database isolation",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Preview/Development must not use the Production Neon host.",
      steps: [
        "Confirm VERCEL_ENV (or platform equivalent) for this deployment.",
        "Point non-production DATABASE_URL at the isolated nonprod resource only.",
        "If Marketplace resync reintroduced Production credentials into Preview/Development, remove them from those scopes and redeploy.",
        "Deliberate Production doctor from a laptop only: ALLOW_PRODUCTION_DATABASE_URL=1 (never on Vercel Preview/Dev).",
      ],
      console: "Vercel → Project → Settings → Environment Variables (per scope)",
      permission: "Project Developer or higher; Neon project access",
      runbook: "docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
    },
  };

  const databaseUrl = getCanonicalDatabaseUrl(ctx.env);
  if (envFlag(ctx.env, "ALLOW_PRODUCTION_DATABASE_URL")) {
    const vercelEnv = String(ctx.env.VERCEL_ENV ?? "")
      .trim()
      .toLowerCase();
    if (vercelEnv !== "production") {
      return baseResult(
        meta,
        "warn",
        "ALLOW_PRODUCTION_DATABASE_URL=1 is set outside Vercel production — isolation gate suppressed.",
      );
    }
  }

  // forceProduction for CLI: overwrite VERCEL_ENV so this does not no-op
  // when the real bag is preview/dev (see envForProductionGate).
  const error = validateNonProductionDatabaseIsolation(databaseUrl, {
    vercelEnv: envForProductionGate(ctx).VERCEL_ENV,
    allowProductionDatabaseUrl: envFlag(ctx.env, "ALLOW_PRODUCTION_DATABASE_URL"),
  });
  if (!error) {
    return baseResult(
      meta,
      "pass",
      "Non-production environments are not targeting a protected Production host.",
    );
  }
  return baseResult(meta, "fail", error);
}

/**
 * Production means VERCEL_ENV (case-insensitive) === "production", or the
 * in-app `--prod` / forceProduction doctor flag. Matches
 * scripts/hardening-pass.mjs plus the existing in-app doctor overlay.
 */
function isProductionDatabaseBindingContext(ctx: HardeningContext): boolean {
  if (ctx.forceProduction) return true;
  return String(ctx.env.VERCEL_ENV ?? "").trim().toLowerCase() === "production";
}

/**
 * Assert the resolved DATABASE_URL host matches the declared
 * EXPECTED_DATABASE_HOST (issue #1374 / #1384). Does not read the
 * protected-host list — declaration is independent of database-env-isolation.
 * Semantics match scripts/hardening-pass.mjs evaluateProductionDatabaseBinding.
 */
function checkProductionDatabaseBinding(
  ctx: HardeningContext,
): HardeningCheckResult {
  const meta = {
    id: "production-database-binding",
    title: "Declared database binding",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Set EXPECTED_DATABASE_HOST to the host marker this deploy is supposed to use.",
      steps: [
        "Set EXPECTED_DATABASE_HOST on the Vercel project environment variables for this environment to the host marker this deploy is supposed to use.",
        "Redeploy so the new value is live.",
      ],
      console: "Vercel → Project → Settings → Environment Variables",
      permission: "Project Developer or higher",
      runbook: "docs/DEPLOYMENT.md",
    },
  };

  const expected = String(ctx.env.EXPECTED_DATABASE_HOST ?? "").trim();
  const isProduction = isProductionDatabaseBindingContext(ctx);
  const host = extractDatabaseHostname(ctx.env.DATABASE_URL);
  const hostLabel = host ?? "(unparseable)";

  if (!isProduction && !expected) {
    return baseResult(
      meta,
      "skipped",
      "Non-production environment has no EXPECTED_DATABASE_HOST — covered by database-env-isolation.",
    );
  }

  if (!expected) {
    return baseResult(
      meta,
      "fail",
      `Production must declare EXPECTED_DATABASE_HOST; resolved DATABASE_URL host is ${hostLabel}.`,
    );
  }

  if (!host) {
    return baseResult(
      meta,
      "fail",
      `DATABASE_URL is missing or unparseable; cannot verify declared EXPECTED_DATABASE_HOST (${expected}).`,
    );
  }

  // Fingerprint match: case-insensitive substring, same helper as
  // migrate-deploy-policy.mjs / matchesProtectedDatabaseHost. The marker
  // is EXPECTED_DATABASE_HOST only.
  if (!matchesProtectedDatabaseHost(host, [expected])) {
    return baseResult(
      meta,
      "fail",
      `DATABASE_URL host (${host}) does not match declared EXPECTED_DATABASE_HOST (${expected}).`,
    );
  }

  return baseResult(
    meta,
    "pass",
    `DATABASE_URL host (${host}) matches declared EXPECTED_DATABASE_HOST (${expected}).`,
  );
}

function checkSecretsEncryptionKey(
  ctx: HardeningContext,
): HardeningCheckResult {
  const meta = {
    id: "secrets-encryption-key",
    title: "SECRETS_ENCRYPTION_KEY (production)",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Set a 32-byte base64 SECRETS_ENCRYPTION_KEY in production so PII encryption cannot no-op.",
      steps: [
        "Generate: openssl rand -base64 32",
        "Set SECRETS_ENCRYPTION_KEY in the Production environment scope only (and any other true production deploys).",
        "Redeploy Production.",
        "Do not leave ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 on a real production deploy.",
      ],
      console: "Vercel → Project → Settings → Environment Variables (Production)",
      permission: "Project Developer or higher",
      runbook: "docs/runbooks/field-encryption.md",
    },
  };

  const production =
    isProductionSecretsEnvironment(ctx.env) || ctx.forceProduction;
  if (!production) {
    return baseResult(
      meta,
      "skipped",
      "Not a production secrets environment — key optional for local/preview.",
    );
  }

  const missingKeyOverride = envFlag(
    ctx.env,
    "ALLOW_MISSING_SECRETS_ENCRYPTION_KEY",
  );
  if (missingKeyOverride) {
    const decoded = decodeSecretsEncryptionKeyBytes(
      ctx.env.SECRETS_ENCRYPTION_KEY,
    );
    if (!decoded.ok) {
      return baseResult(
        meta,
        "warn",
        "ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 is set and SECRETS_ENCRYPTION_KEY is missing or invalid — production hard-assert suppressed.",
      );
    }
  }

  // forceProduction for CLI: overwrite VERCEL_ENV so pure guards do not no-op
  // when the real bag is preview/dev (see envForProductionGate).
  const error = validateSecretsEncryptionKey(envForProductionGate(ctx));
  if (!error) {
    // The key is valid *right now*, but a live break-glass flag means a
    // future bad rotation would fail silently instead of hard-asserting.
    // A stale escape hatch is itself the risk — warn even though nothing
    // is broken yet.
    if (missingKeyOverride) {
      return baseResult(
        meta,
        "warn",
        "SECRETS_ENCRYPTION_KEY is currently valid, but ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1 " +
          "is still set — remove it so a future bad rotation fails closed instead of silently.",
      );
    }
    return baseResult(
      meta,
      "pass",
      "SECRETS_ENCRYPTION_KEY is present and decodes to 32 bytes.",
    );
  }
  return baseResult(meta, "fail", error);
}

function checkClerkProductionKeys(
  ctx: HardeningContext,
): HardeningCheckResult {
  const meta = {
    id: "clerk-production-keys",
    title: "Clerk production keys (no pk_test_/sk_test_)",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Install matched Clerk Production keys (pk_live_ + sk_live_) in the Production env scope.",
      steps: [
        "Open the Clerk dashboard for the Production instance.",
        "Copy publishable (pk_live_) and secret (sk_live_) API keys.",
        "Set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY in Vercel Production only.",
        "Redeploy. Remove ALLOW_CLERK_TEST_KEYS when live keys are in place (issue #644).",
      ],
      console: "Clerk Dashboard → API Keys; Vercel → Environment Variables (Production)",
      permission: "Clerk admin; Vercel Project Developer or higher",
      runbook: "docs/runbooks/issue-120-clerk-production-keys.md",
    },
  };

  const production =
    isProductionAuthEnvironment(ctx.env) || ctx.forceProduction;
  if (!production) {
    return baseResult(
      meta,
      "skipped",
      "Not a production auth environment — development Clerk keys are allowed.",
    );
  }

  const publishable = ctx.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secret = ctx.env.CLERK_SECRET_KEY;
  const hasTest =
    isClerkTestKey(publishable, "publishable") ||
    isClerkTestKey(secret, "secret");

  if (hasTest && isClerkTestKeysOverrideEnabled(ctx.env)) {
    return baseResult(
      meta,
      "warn",
      "Production is using Clerk development key prefixes while ALLOW_CLERK_TEST_KEYS=1 is set.",
    );
  }

  // forceProduction for CLI: overwrite VERCEL_ENV so pure guards do not no-op
  // when the real bag is preview/dev (see envForProductionGate).
  const error = validateClerkProductionKeys(envForProductionGate(ctx));
  if (error) {
    return baseResult(meta, "fail", error);
  }

  // validateClerkProductionKeys only rejects known pk_test_/sk_test_
  // prefixes — it was never a presence/liveness assertion, so an absent or
  // non-Clerk-shaped key currently returns null (pass) from it. This report
  // is the one place that must not call that "hardened".
  const hasLivePublishable = Boolean(
    publishable?.trim().startsWith("pk_live_"),
  );
  const hasLiveSecret = Boolean(secret?.trim().startsWith("sk_live_"));
  if (!hasLivePublishable || !hasLiveSecret) {
    return baseResult(
      meta,
      "fail",
      "Production requires both NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY (pk_live_...) " +
        "and CLERK_SECRET_KEY (sk_live_...) set; at least one is missing or not a live key.",
    );
  }

  // Keys are live *right now*, but a live break-glass flag means a future
  // regression to test keys would be silently suppressed instead of
  // hard-asserting. A stale escape hatch is itself the risk.
  if (isClerkTestKeysOverrideEnabled(ctx.env)) {
    return baseResult(
      meta,
      "warn",
      "Clerk keys are live, but ALLOW_CLERK_TEST_KEYS=1 is still set — " +
        "remove it (issue #644) so a future regression to test keys fails closed.",
    );
  }

  return baseResult(
    meta,
    "pass",
    "Clerk keys are not development prefixes in this production context.",
  );
}

function checkSecurityHeaders(
  _ctx: HardeningContext,
): HardeningCheckResult {
  const meta = {
    id: "security-headers",
    title: "Security response headers",
    severity: "fail" as const,
    selfFixable: false,
    remediation: {
      summary:
        "Restore buildSecurityHeaders() required headers in src/lib/security-headers.ts and next.config.ts.",
      steps: [
        "Ensure next.config.ts headers() spreads buildSecurityHeaders().",
        `Required keys: ${REQUIRED_SECURITY_HEADER_KEYS.join(", ")}.`,
        "CSP remains middleware-only (nonce) — do not dual-emit CSP from next.config.",
      ],
      console: "In-repo config (src/lib/security-headers.ts, next.config.ts)",
      permission: "Deploy access to ship the fix",
      runbook: PRODUCTION_SETUP,
    },
  };

  const headers = buildSecurityHeaders();
  const keys = new Set(headers.map((h) => h.key));
  const missing = REQUIRED_SECURITY_HEADER_KEYS.filter((k) => !keys.has(k));
  if (missing.length > 0) {
    return baseResult(
      meta,
      "fail",
      `buildSecurityHeaders() is missing required header(s): ${missing.join(", ")}.`,
    );
  }

  const hsts = headers.find((h) => h.key === "Strict-Transport-Security");
  if (!hsts?.value.includes("max-age=")) {
    return baseResult(
      meta,
      "fail",
      "Strict-Transport-Security is present but missing max-age.",
    );
  }

  // Dual CSP from next.config is forbidden (#505).
  if (keys.has("Content-Security-Policy")) {
    return baseResult(
      meta,
      "fail",
      "buildSecurityHeaders() must not emit Content-Security-Policy (middleware owns nonce CSP).",
    );
  }

  return baseResult(
    meta,
    "pass",
    "Required security headers are present in buildSecurityHeaders().",
  );
}

function checkAppUrlHttps(ctx: HardeningContext): HardeningCheckResult {
  const meta = {
    id: "app-url-https",
    title: "NEXT_PUBLIC_APP_URL uses HTTPS in production",
    severity: "warn" as const,
    selfFixable: false,
    remediation: {
      summary: "Point NEXT_PUBLIC_APP_URL at the canonical https:// origin.",
      steps: [
        "Set NEXT_PUBLIC_APP_URL to https://your-domain (no trailing slash).",
        "Attach the domain on the host and redeploy.",
      ],
      console: "Vercel → Domains + Environment Variables",
      permission: "Project Developer or higher",
      runbook: PRODUCTION_SETUP,
    },
  };

  if (!isProductionContext(ctx)) {
    return baseResult(
      meta,
      "skipped",
      "HTTPS app URL check applies in production-gated contexts.",
    );
  }

  const raw = ctx.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw) {
    return baseResult(
      meta,
      "warn",
      "NEXT_PUBLIC_APP_URL is unset in a production-gated context.",
    );
  }
  if (raw.endsWith("/")) {
    return baseResult(
      meta,
      "warn",
      "NEXT_PUBLIC_APP_URL must not end with a trailing slash.",
    );
  }
  if (!raw.startsWith("https://")) {
    return baseResult(
      meta,
      "warn",
      "NEXT_PUBLIC_APP_URL should use https:// in production.",
    );
  }
  return baseResult(meta, "pass", "NEXT_PUBLIC_APP_URL is https without trailing slash.");
}

/**
 * Ordered registry. Build-time fail gates must remain registered here so
 * scripts/build.mjs and the app share one definition surface.
 */
export const HARDENING_CHECKS: readonly HardeningCheckDefinition[] = [
  {
    id: "database-url-canonical",
    title: "Canonical DATABASE_URL source",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary:
        "Set unprefixed DATABASE_URL; do not rely on Marketplace sidecar keys.",
      steps: [
        "Set DATABASE_URL for this environment.",
        "Do not rely on conferenceos_* or POSTGRES_* fallbacks.",
      ],
      runbook: "docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
    },
    run: checkCanonicalDatabaseUrl,
  },
  {
    id: "database-url-tls",
    title: "DATABASE_URL TLS (sslmode)",
    severity: "fail",
    selfFixable: true,
    remediation: {
      summary: "Require TLS on remote Postgres URLs.",
      steps: [
        "Add sslmode=require to DATABASE_URL, or run npm run harden -- --fix locally.",
      ],
      runbook: PRODUCTION_SETUP,
    },
    run: checkDatabaseUrlTls,
    fix: fixDatabaseUrlTls,
  },
  {
    id: "database-env-isolation",
    title: "Non-production database isolation",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary: "Preview/Development must not use the Production Neon host.",
      steps: [
        "Point non-production DATABASE_URL at conference-os-nonprod only.",
      ],
      runbook: "docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md",
    },
    run: checkDatabaseIsolation,
  },
  {
    id: "production-database-binding",
    title: "Declared database binding",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary:
        "Set EXPECTED_DATABASE_HOST to the host marker this deploy is supposed to use.",
      steps: [
        "Set EXPECTED_DATABASE_HOST on this environment to the host marker this deploy is supposed to use.",
      ],
      runbook: "docs/DEPLOYMENT.md",
    },
    run: checkProductionDatabaseBinding,
  },
  {
    id: "secrets-encryption-key",
    title: "SECRETS_ENCRYPTION_KEY (production)",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary: "Set openssl rand -base64 32 as SECRETS_ENCRYPTION_KEY in production.",
      steps: ["Generate key", "Set in Production env", "Redeploy"],
      runbook: "docs/runbooks/field-encryption.md",
    },
    run: checkSecretsEncryptionKey,
  },
  {
    id: "clerk-production-keys",
    title: "Clerk production keys (no pk_test_/sk_test_)",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary: "Use pk_live_ + sk_live_ in production.",
      steps: ["Install live Clerk keys in Production scope", "Redeploy"],
      runbook: "docs/runbooks/issue-120-clerk-production-keys.md",
    },
    run: checkClerkProductionKeys,
  },
  {
    id: "security-headers",
    title: "Security response headers",
    severity: "fail",
    selfFixable: false,
    remediation: {
      summary: "Keep buildSecurityHeaders() complete in-repo.",
      steps: ["Restore required headers in src/lib/security-headers.ts"],
      runbook: PRODUCTION_SETUP,
    },
    run: checkSecurityHeaders,
  },
  {
    id: "app-url-https",
    title: "NEXT_PUBLIC_APP_URL uses HTTPS in production",
    severity: "warn",
    selfFixable: false,
    remediation: {
      summary: "Use https:// canonical origin without trailing slash.",
      steps: ["Set NEXT_PUBLIC_APP_URL"],
      runbook: PRODUCTION_SETUP,
    },
    run: checkAppUrlHttps,
  },
];

export function getHardeningCheck(
  id: string,
): HardeningCheckDefinition | undefined {
  return HARDENING_CHECKS.find((c) => c.id === id);
}
