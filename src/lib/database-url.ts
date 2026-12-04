/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Read only DATABASE_URL, require TLS for remote hosts, and isolate non-production Vercel
 * environments from production Neon targets using driver-aware host, hostaddr, endpoint, and
 * project resolution. ALLOW_INSECURE_DATABASE_URL permits deliberate TLS exceptions and
 * ALLOW_PRODUCTION_DATABASE_URL permits deliberate local doctor/bootstrap access, never
 * Preview/Dev; see the Neon marketplace access-restriction and credential-rotation runbook.
 */

import { isIP } from "node:net";
import { parse as parsePgConnectionString } from "pg-connection-string";
import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  isLocalDatabaseHost,
  isProvenSafeDatabaseHost,
  matchesProtectedDatabaseHost,
  normalizeDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts";

export { isLocalDatabaseHost, PRODUCTION_DATABASE_HOST_MARKER };

/** libpq / Prisma sslmode values that require an encrypted connection. */
const TLS_REQUIRED_SSLMODES = new Set([
  "require",
  "verify-ca",
  "verify-full",
]);

/**
 * Never substitute legacy Marketplace or sidecar keys for DATABASE_URL. Their presence without the
 * canonical variable is a configuration error.
 */
const LEGACY_DATABASE_URL_ENV_KEYS = [
  "conferenceos_DATABASE_URL",
  "conferenceos_POSTGRES_URL",
  "conferenceos_POSTGRES_PRISMA_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING",
  "DATABASE_URL_UNPOOLED",
] as const;

/**
 * Inspect Neon endpoint and project selectors because the pooler authority can differ from the
 * actual compute target. Additional candidates only make the guard more restrictive.
 */
function extractNeonEndpointSelectors(options: unknown): string[] {
  if (options == null || !String(options).trim()) return [];
  const out: string[] = [];
  const re = /(?:endpoint|project)=([^\s,]+)/gi;
  let match = re.exec(String(options));
  while (match) {
    const value = String(match[1] ?? "").trim();
    if (value) out.push(value);
    match = re.exec(String(options));
  }
  return out;
}

export type DatabaseConnectionTargets = {
  authorityHost: string;
  driverHost: string;
  hostaddr: string;
  neonEndpoints: string[];
  parseError?: boolean;
};

/**
 * Connection-string targets the way the postgres driver resolves them.
 *
 * Host resolution follows `pg-connection-string` 2.14.0 (the library
 * `pg` uses): query-string `host` takes precedence over the URL
 * authority. See node-postgres
 * packages/pg-connection-string/index.js:40-56.
 *
 * Returns null for missing or non-URL strings (historical contract:
 * Prisma surfaces those). `new URL()` failure is NOT authoritative —
 * WHATWG rejects `postgresql://user:pass@/db?host=…` (userinfo + empty
 * host) while `pg-connection-string` accepts it and the driver
 * connects. A URL the driver parser rejects is a parseError so the
 * env guard can fail closed.
 */
export function extractDatabaseConnectionTargets(
  databaseUrl: string | undefined,
): DatabaseConnectionTargets | null {
  if (!databaseUrl || !String(databaseUrl).trim()) return null;
  const raw = String(databaseUrl);

  let authorityHost = "";
  let whatwgParsed = false;
  try {
    authorityHost = new URL(raw).hostname || "";
    whatwgParsed = true;
  } catch {
    authorityHost = "";
  }

  let parsed: ReturnType<typeof parsePgConnectionString>;
  try {
    parsed = parsePgConnectionString(raw);
  } catch {
    if (!whatwgParsed) return null;
    return {
      authorityHost,
      driverHost: "",
      hostaddr: "",
      neonEndpoints: [],
      parseError: true,
    };
  }

  let driverHost = parsed?.host != null ? String(parsed.host).trim() : "";
  const hostaddr =
    parsed?.hostaddr != null ? String(parsed.hostaddr).trim() : "";
  const neonEndpoints = extractNeonEndpointSelectors(parsed?.options);

  // pg-connection-string uses `new URL(str, 'postgres://base')` and
  // reports host "base" for arbitrary non-URI text. That is not a
  // connection string; keep the historical null contract.
  const looksLikePostgresUri = /^(postgres(ql)?):/i.test(raw.trim());
  if (!whatwgParsed && !looksLikePostgresUri && driverHost === "base") {
    driverHost = "";
  }

  if (!authorityHost && !driverHost && !hostaddr && neonEndpoints.length === 0) {
    if (!whatwgParsed && !looksLikePostgresUri) {
      return null;
    }
    // URL-shaped postgres string with no host-bearing field: return
    // empty targets so isProductionDatabaseHost fail-closes
    // (`candidates.length === 0`). Distinct from garbage text.
  }

  return {
    authorityHost,
    driverHost,
    hostaddr,
    neonEndpoints,
  };
}

/**
 * Driver-resolved hostname (`host=` query param wins over the URL
 * authority, matching `pg-connection-string`). Single-hostname view:
 * it does not surface `hostaddr=` or `options=endpoint=` /
 * `options=project=`. Production decisions must go through
 * `isProductionDatabaseHost` (and `isProtectedDatabaseUrl` inspects
 * every host-bearing field).
 */
export function extractDatabaseHostname(
  databaseUrl: string | undefined,
): string | null {
  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets || targets.parseError) return null;
  const driver = String(targets.driverHost ?? "").trim();
  if (driver) return driver;
  const authority = String(targets.authorityHost ?? "").trim();
  return authority || null;
}

/**
 * Deduped production fingerprints: every install production endpoint
 * (including pinBranch: null), the migrate-deploy protected set, plus
 * an optional extra marker.
 */
function productionFingerprintsForGuard(marker?: string): string[] {
  const combined = [
    ...ALL_PRODUCTION_ENDPOINT_FINGERPRINTS(),
    ...resolveProtectedDatabaseHosts(),
  ];
  if (marker !== undefined) combined.push(marker);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const fingerprint of combined) {
    const key = String(fingerprint ?? "")
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(fingerprint);
  }
  return out;
}

export type ProductionHostGuardOptions = {
  /** Extra fingerprint to refuse; never replaces the derived set. */
  productionHostMarker?: string;
  /**
   * By default, require proof that a host is safe. Preview/build isolation may allow unknown
   * ephemeral hosts, while still rejecting production fingerprints, authority/driver disagreement,
   * and parse errors.
   */
  requireProvenSafe?: boolean;
};

function normalizeProductionHostGuardOptions(
  markerOrOptions?: string | ProductionHostGuardOptions,
): ProductionHostGuardOptions {
  if (markerOrOptions == null) return {};
  if (typeof markerOrOptions === "string") {
    return { productionHostMarker: markerOrOptions };
  }
  return markerOrOptions;
}

/**
 * Detect production or unproven database targets using driver-aware query and Neon selectors;
 * destructive tooling defaults to strict mode, while requireProvenSafe: false permits unknown
 * preview hosts but still rejects non-loopback numeric hostaddr overrides. Unset or empty URLs
 * return false, while any present unparseable value, including whitespace-only text, fails closed.
 */
export function isProductionDatabaseHost(
  databaseUrl: string | undefined,
  markerOrOptions?: string | ProductionHostGuardOptions,
): boolean {
  const options = normalizeProductionHostGuardOptions(markerOrOptions);
  const marker = options.productionHostMarker;
  const requireProvenSafe = options.requireProvenSafe !== false;

  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets) {
    // Distinguish an absent URL from parse failure even though the parser returns null for both. Only
    // unset or empty values are treated as non-production; whitespace and garbage fail closed.
    return Boolean(databaseUrl);
  }
  if (targets.parseError) return true;

  const authorityNorm = normalizeDatabaseHost(targets.authorityHost);
  const driverNorm = normalizeDatabaseHost(targets.driverHost);
  // Malformed percent-encoding cannot prove the two sides name the
  // same host — fail closed.
  if (
    (String(targets.authorityHost ?? "").trim() && authorityNorm === null) ||
    (String(targets.driverHost ?? "").trim() && driverNorm === null)
  ) {
    return true;
  }
  if (authorityNorm && driverNorm && authorityNorm !== driverNorm) {
    return true;
  }

  const fingerprints = productionFingerprintsForGuard(marker);
  const denylistValues: string[] = [];
  const allowlistCandidates: {
    raw: string;
    allowBareEndpointId: boolean;
  }[] = [];
  const seenDenylist = new Set<string>();
  const seenAllowlist = new Set<string>();
  const pushCandidate = (
    raw: string | undefined | null,
    allowBareEndpointId: boolean,
  ) => {
    if (raw == null || !String(raw).trim()) return;
    const trimmed = String(raw).trim();
    const normalized = normalizeDatabaseHost(trimmed);
    const value =
      normalized === null ? trimmed.toLowerCase() : normalized;
    if (!value) return;
    // Denylist uses the IDNA form so a production homoglyph is caught.
    if (!seenDenylist.has(value)) {
      seenDenylist.add(value);
      denylistValues.push(value);
    }
    // Allowlist uses the raw (pre-IDNA) value so IDNA cannot manufacture
    // a proven-safe match. Do not collapse distinct raws that IDNA-equal.
    const allowKey = `${allowBareEndpointId ? "1" : "0"}\0${trimmed}`;
    if (seenAllowlist.has(allowKey)) return;
    seenAllowlist.add(allowKey);
    allowlistCandidates.push({ raw: trimmed, allowBareEndpointId });
  };
  // Hostnames first so a bare DNS authority that also appears as a
  // selector keeps hostname provenance (no bare-id equality).
  pushCandidate(targets.authorityHost, false);
  pushCandidate(targets.driverHost, false);
  pushCandidate(targets.hostaddr, false);
  for (const endpoint of targets.neonEndpoints) {
    pushCandidate(endpoint, true);
  }

  if (allowlistCandidates.length === 0) return true;

  for (const value of denylistValues) {
    if (matchesProtectedDatabaseHost(value, fingerprints)) {
      return true;
    }
  }

  if (requireProvenSafe) {
    for (const candidate of allowlistCandidates) {
      if (
        !isProvenSafeDatabaseHost(candidate.raw, undefined, {
          allowBareEndpointId: candidate.allowBareEndpointId,
        })
      ) {
        return true;
      }
    }
  } else {
    const rawHostaddr = String(targets.hostaddr ?? "").trim();
    if (rawHostaddr) {
      const hostaddrNorm = normalizeDatabaseHost(rawHostaddr);
      if (
        hostaddrNorm === null ||
        (isIP(hostaddrNorm) !== 0 && !isLocalDatabaseHost(rawHostaddr))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Read only unprefixed DATABASE_URL from the supplied environment. Never fall back to Marketplace
 * sidecar or legacy conferenceos_* keys.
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

  const hostname = extractDatabaseHostname(databaseUrl);
  if (!hostname) {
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
 * Reject production Neon targets in non-production environments so integration resync cannot
 * redirect previews to live data. Return an error message or null without side effects.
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

  if (
    !isProductionDatabaseHost(databaseUrl, {
      productionHostMarker: options.productionHostMarker,
      // Allow unknown ephemeral hosts for preview/build isolation while rejecting production
      // fingerprints, conflicting targets, and parse errors. Destructive tooling uses the stricter mode.
      requireProvenSafe: false,
    })
  ) {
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
function assertCanonicalDatabaseUrlSource(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): void {
  const error = validateCanonicalDatabaseUrlSource(env);
  if (error) {
    throw new Error(`DATABASE_URL ${error}`);
  }
}

/**
 * Apply canonical-source, TLS, and environment-isolation guards at startup. Keep these validators
 * authoritative for the database-url-canonical, database-url-tls, and database-env-isolation checks
 * in src/lib/hardening.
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
  const targets = extractDatabaseConnectionTargets(databaseUrl);
  const hosts = targets && [targets.authorityHost, targets.driverHost, targets.hostaddr].filter(Boolean);
  const additionalHosts = (process.env.PROTECTED_DATABASE_HOSTS ?? "").split(",").map(host => host.trim());
  // Ordinary loopback clients need no inventory; destructive callers still use the full guard.
  if (targets && !targets.parseError && !targets.neonEndpoints.length && hosts?.length && hosts.every(isLocalDatabaseHost)
    && !hosts.some(host => matchesProtectedDatabaseHost(host, additionalHosts))
    && normalizeDatabaseHost(targets.authorityHost) === normalizeDatabaseHost(targets.driverHost)) return;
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
