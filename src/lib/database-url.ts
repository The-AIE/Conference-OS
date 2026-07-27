/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * DATABASE_URL safety helpers.
 *
 * 1. TLS enforcement (issue #503) — remote hosts must use sslmode=require
 *    (or stricter). Localhost / loopback may omit TLS for local dev.
 *    Escape hatch: `ALLOW_INSECURE_DATABASE_URL=1`.
 *
 * 2. Canonical source + Production isolation (issue #229) — the app reads
 *    only unprefixed `DATABASE_URL`. Legacy Marketplace aliases
 *    (`conferenceos_*`, unprefixed `POSTGRES_URL` / `POSTGRES_PRISMA_URL`)
 *    are never consulted. Non-Production Vercel environments must not
 *    point at the Production Neon host marker.
 *
 *    Escape hatch for deliberate Production doctor/bootstrap from a laptop:
 *    `ALLOW_PRODUCTION_DATABASE_URL=1` (never set on Vercel Preview/Dev).
 *
 * See docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md.
 */

import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts";

/** libpq / Prisma sslmode values that require an encrypted connection. */
const TLS_REQUIRED_SSLMODES = new Set([
  "require",
  "verify-ca",
  "verify-full",
]);

/** Hosts that may legitimately run Postgres without TLS (local dev). */
const LOCAL_DATABASE_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "0.0.0.0",
]);

/**
 * Primary protected database host fragment (docs/DEPLOYMENT.md).
 * Host identity only — not a credential.
 *
 * The value is no longer written here: it comes from
 * config/protected-database-hosts.json via `src/lib/protected-database-hosts`,
 * and each install may override the whole list with PROTECTED_DATABASE_HOSTS.
 * Re-exported so existing callers expecting a single marker keep working.
 */
export const PRODUCTION_DATABASE_HOST_MARKER: string =
  DEFAULT_PROTECTED_DATABASE_HOSTS[0];

/**
 * Env keys that Marketplace / older docs may set but that the application
 * must never use as a DATABASE_URL substitute (issue #229 / #88).
 * Presence without `DATABASE_URL` is a hard misconfiguration.
 */
export const LEGACY_DATABASE_URL_ENV_KEYS = [
  "conferenceos_DATABASE_URL",
  "conferenceos_POSTGRES_URL",
  "conferenceos_POSTGRES_PRISMA_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING",
  "DATABASE_URL_UNPOOLED",
] as const;

/**
 * True when the hostname is loopback / local-only and TLS may be omitted.
 * Pure — no side effects; unit-tested.
 */
export function isLocalDatabaseHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (LOCAL_DATABASE_HOSTS.has(host)) return true;
  // RFC 6761 special-use: *.localhost resolves to loopback.
  if (host.endsWith(".localhost")) return true;
  return false;
}

/**
 * Extract hostname from a Postgres URL. Returns null when the string is
 * not a valid URL (other validators own that failure).
 * Pure — no side effects; unit-tested.
 */
export function extractDatabaseHostname(
  databaseUrl: string | undefined,
): string | null {
  if (!databaseUrl || !databaseUrl.trim()) return null;
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return null;
  }
}

/**
 * True when the URL host is the documented Production Neon endpoint.
 * Pure — no side effects; unit-tested.
 */
export function isProductionDatabaseHost(
  databaseUrl: string | undefined,
  marker?: string,
): boolean {
  const host = extractDatabaseHostname(databaseUrl);
  if (!host) return false;
  const hosts =
    marker === undefined ? resolveProtectedDatabaseHosts() : [marker];
  return matchesProtectedDatabaseHost(host, hosts);
}

/**
 * Canonical application database URL — unprefixed `DATABASE_URL` only.
 * Never falls back to Marketplace sidecar or historical `conferenceos_*`
 * keys (issue #229). Pure given an env bag.
 */
export function getCanonicalDatabaseUrl(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string | undefined {
  const value = env.DATABASE_URL;
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * List legacy/sidecar DB URL keys that are set in the env bag.
 * Pure — no side effects; unit-tested.
 */
export function listPresentLegacyDatabaseUrlKeys(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  return LEGACY_DATABASE_URL_ENV_KEYS.filter((key) => {
    const value = env[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/**
 * When `DATABASE_URL` is missing but a legacy Marketplace alias is set,
 * return a loud error. Sidecar keys are never a silent substitute.
 * Pure — no side effects; unit-tested.
 */
export function validateCanonicalDatabaseUrlSource(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string | null {
  if (getCanonicalDatabaseUrl(env)) {
    return null;
  }
  const legacy = listPresentLegacyDatabaseUrlKeys(env);
  if (legacy.length === 0) {
    return null;
  }
  return (
    "is unset while legacy/sidecar database URL env key(s) are present: " +
    `${legacy.join(", ")}. ` +
    "ConferenceOS reads only unprefixed DATABASE_URL (issue #229). " +
    "Set DATABASE_URL for this environment; do not rely on conferenceos_* " +
    "or POSTGRES_URL fallbacks."
  );
}

export type ValidateDatabaseUrlTlsOptions = {
  /**
   * When true, skip the TLS requirement entirely.
   * Maps to `ALLOW_INSECURE_DATABASE_URL=1` at call sites.
   */
  allowInsecure?: boolean;
};

/**
 * True when `sslmode` (or equivalent) on the URL requires TLS.
 * Pure — no side effects; unit-tested.
 */
export function hasDatabaseTlsEnforcement(databaseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return false;
  }

  const sslmode = parsed.searchParams.get("sslmode")?.trim().toLowerCase();
  if (sslmode && TLS_REQUIRED_SSLMODES.has(sslmode)) {
    return true;
  }

  // Some tooling uses `ssl=true` / `ssl=require` instead of sslmode.
  const ssl = parsed.searchParams.get("ssl")?.trim().toLowerCase();
  if (ssl === "true" || ssl === "1" || ssl === "require") {
    return true;
  }

  return false;
}

/**
 * Validate that a DATABASE_URL enforces TLS for remote hosts.
 * Returns an error message string, or `null` when the URL is acceptable.
 * Pure — no side effects; unit-tested.
 */
export function validateDatabaseUrlTls(
  databaseUrl: string,
  options: ValidateDatabaseUrlTlsOptions = {},
): string | null {
  if (options.allowInsecure) {
    return null;
  }

  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname;
  } catch {
    // Malformed URL — other validators (bootstrap "postgres://" check,
    // Prisma) surface that; do not double-report here.
    return null;
  }

  if (isLocalDatabaseHost(hostname)) {
    return null;
  }

  if (hasDatabaseTlsEnforcement(databaseUrl)) {
    return null;
  }

  return (
    "must include sslmode=require (or verify-ca/verify-full) for non-localhost hosts; " +
    "set ALLOW_INSECURE_DATABASE_URL=1 only for deliberate local/non-TLS targets"
  );
}

export type ValidateNonProductionDatabaseIsolationOptions = {
  /**
   * Deployment environment. Prefer VERCEL_ENV when set
   * (`production` | `preview` | `development`).
   */
  vercelEnv?: string | undefined;
  /**
   * When true, allow Production host outside Production deployments
   * (Mark-only doctor / emergency). Maps to
   * `ALLOW_PRODUCTION_DATABASE_URL=1`. Never set on Vercel Preview/Dev.
   */
  allowProductionDatabaseUrl?: boolean;
  /** Override host marker (tests). */
  productionHostMarker?: string;
};

/**
 * Fail closed when a non-Production environment targets the Production
 * Neon host (issue #229 / #88). Prevents Marketplace resync from silently
 * pointing Preview or Development at live customer data.
 *
 * Returns an error message string, or `null` when acceptable.
 * Pure — no side effects; unit-tested.
 */
export function validateNonProductionDatabaseIsolation(
  databaseUrl: string | undefined,
  options: ValidateNonProductionDatabaseIsolationOptions = {},
): string | null {
  if (options.allowProductionDatabaseUrl) {
    return null;
  }
  if (!databaseUrl || !databaseUrl.trim()) {
    return null;
  }

  const vercelEnv = (options.vercelEnv ?? "").trim().toLowerCase();
  // Production deployments may (and should) use the Production host.
  if (vercelEnv === "production") {
    return null;
  }

  if (!isProductionDatabaseHost(databaseUrl, options.productionHostMarker)) {
    return null;
  }

  const host = extractDatabaseHostname(databaseUrl) ?? "(unparseable)";
  const envLabel = vercelEnv || "non-production (VERCEL_ENV unset)";
  return (
    `refuses Production Neon host (${host}) in ${envLabel}. ` +
    "Preview and Development must use conference-os-nonprod " +
    "(issue #88 / #229). If Marketplace resync reintroduced Production " +
    "credentials, remove them from nonprod scopes and redeploy. " +
    "Deliberate Production doctor from a laptop only: " +
    "ALLOW_PRODUCTION_DATABASE_URL=1."
  );
}

/**
 * Fail fast when DATABASE_URL is set and lacks TLS for a remote host.
 * No-op when unset (missing URL is a separate concern) or when the
 * operator opts out via ALLOW_INSECURE_DATABASE_URL=1.
 */
export function assertDatabaseUrlTls(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  allowInsecure: boolean = process.env.ALLOW_INSECURE_DATABASE_URL === "1",
): void {
  if (!databaseUrl || !databaseUrl.trim()) {
    return;
  }
  const error = validateDatabaseUrlTls(databaseUrl, { allowInsecure });
  if (error) {
    throw new Error(`DATABASE_URL ${error}`);
  }
}

/**
 * Fail fast when non-Production would use the Production Neon host.
 * Escape hatch: ALLOW_PRODUCTION_DATABASE_URL=1.
 */
export function assertNonProductionDatabaseIsolation(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  options: ValidateNonProductionDatabaseIsolationOptions = {},
): void {
  const error = validateNonProductionDatabaseIsolation(databaseUrl, {
    vercelEnv: options.vercelEnv ?? process.env.VERCEL_ENV,
    allowProductionDatabaseUrl:
      options.allowProductionDatabaseUrl ??
      process.env.ALLOW_PRODUCTION_DATABASE_URL === "1",
    productionHostMarker: options.productionHostMarker,
  });
  if (error) {
    throw new Error(`DATABASE_URL ${error}`);
  }
}

/**
 * Fail fast when DATABASE_URL is missing but a legacy alias is set.
 */
export function assertCanonicalDatabaseUrlSource(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): void {
  const error = validateCanonicalDatabaseUrlSource(env);
  if (error) {
    throw new Error(`DATABASE_URL ${error}`);
  }
}

/**
 * Combined startup guards for the app runtime (#503 + #229):
 * canonical source, TLS, and non-Production host isolation.
 *
 * Graded report form (no throw): `src/lib/hardening` check ids
 * `database-url-canonical`, `database-url-tls`, `database-env-isolation`
 * (issue #667). Keep validators above as the single definition.
 */
export function assertDatabaseUrlSafety(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): void {
  assertCanonicalDatabaseUrlSource(env);
  const databaseUrl = getCanonicalDatabaseUrl(env);
  assertDatabaseUrlTls(
    databaseUrl,
    env.ALLOW_INSECURE_DATABASE_URL === "1",
  );
  assertNonProductionDatabaseIsolation(databaseUrl, {
    vercelEnv: env.VERCEL_ENV,
    allowProductionDatabaseUrl: env.ALLOW_PRODUCTION_DATABASE_URL === "1",
  });
}

/**
 * Human-readable hint when a DB connection fails during or after credential
 * rotation. Safe for logs — no secret values.
 */
export function databaseAuthFailureHint(errorMessage: string): string | null {
  const lower = errorMessage.toLowerCase();
  const authLike =
    lower.includes("authentication failed") ||
    lower.includes("password authentication failed") ||
    lower.includes("28p01") ||
    lower.includes("p1000") ||
    lower.includes("credentials for") ||
    (lower.includes("denied") && lower.includes("password"));
  if (!authLike) return null;
  return (
    "Database authentication failed. If Neon credentials were just rotated " +
    "(#229), confirm Production DATABASE_URL was refreshed by the Marketplace " +
    "integration (or set manually), redeploy Production so the new value is " +
    "live, and never paste connection strings into chat. Runbook: " +
    "docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md"
  );
}
