/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Canonical resolver for protected database hosts (application/TypeScript side).
 *
 * A "protected" host is one that a NON-production environment must never point
 * at. The default list lives in config/protected-database-hosts.json — the
 * single place the literal is written — and each install may override it with
 * the PROTECTED_DATABASE_HOSTS env var (comma-separated).
 *
 * Mirrors scripts/protected-database-hosts.mjs, which reads the same JSON for
 * the Node build/seed scripts. Keep the two behaviourally identical.
 */

import protectedDatabaseHostsConfig from "../../config/protected-database-hosts.json";

/** Default protected hosts, as checked into the repo. */
export const DEFAULT_PROTECTED_DATABASE_HOSTS: readonly string[] = Object.freeze(
  [...protectedDatabaseHostsConfig.hosts],
);

/**
 * Resolve the protected host list for this environment.
 *
 * PROTECTED_DATABASE_HOSTS, when set, fully replaces the default list so an
 * install can both add its own host and stop protecting one it no longer owns.
 * A value containing only separators falls back to the defaults rather than
 * silently protecting nothing.
 */
export function resolveProtectedDatabaseHosts(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  const raw = env.PROTECTED_DATABASE_HOSTS;
  if (raw == null || !String(raw).trim()) {
    return [...DEFAULT_PROTECTED_DATABASE_HOSTS];
  }
  const parsed = String(raw)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_PROTECTED_DATABASE_HOSTS];
}

/**
 * True when `host` matches any protected marker (substring, case-insensitive —
 * matching the historical single-marker behaviour).
 */
export function matchesProtectedDatabaseHost(
  host: string | null | undefined,
  hosts: readonly string[] = resolveProtectedDatabaseHosts(),
): boolean {
  if (!host) return false;
  const needle = String(host).toLowerCase();
  return hosts.some(
    (marker) => marker && needle.includes(String(marker).toLowerCase()),
  );
}
