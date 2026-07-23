/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * DATABASE_URL TLS enforcement (issue #503).
 *
 * Neon (and any remote Postgres) must be reached over TLS. Connection
 * strings that omit `sslmode=require` (or stricter) can silently allow
 * plaintext on misconfigured non-Neon hosts. Fail closed for remote
 * hosts; allow localhost / loopback without TLS for local dev.
 *
 * Escape hatch: `ALLOW_INSECURE_DATABASE_URL=1` skips the TLS check
 * (operator-opt-in only — never set in production).
 */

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

export type ValidateDatabaseUrlTlsOptions = {
  /**
   * When true, skip the TLS requirement entirely.
   * Maps to `ALLOW_INSECURE_DATABASE_URL=1` at call sites.
   */
  allowInsecure?: boolean;
};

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
