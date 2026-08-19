/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Canonical resolver for protected database hosts (application/TypeScript side).
 *
 * A "protected" host is one that a NON-production environment must never point
 * at. The effective default is the UNION of:
 *   - config/protected-database-hosts.json (static baseline; never shrinks)
 *   - every install's neon.production.endpointFingerprint in
 *     config/install-database-map.json
 *
 * Union only — a marker present in either source stays protected. Each install
 * may ADD hosts with the PROTECTED_DATABASE_HOSTS env var (comma-separated).
 * The env var never replaces the built-in set; omitting ATA from the var must
 * not unprotect it (#1405 round-3 residual A).
 *
 * Mirrors scripts/protected-database-hosts.mjs; both read the same JSON and
 * must produce the identical default set. The guard is offline: it never
 * resolves Neon project ids over the network.
 */

import installDatabaseMap from "../../config/install-database-map.json";
import protectedDatabaseHostsConfig from "../../config/protected-database-hosts.json";

type InstallProduction = {
  endpointFingerprint?: string;
};

type InstallEntry = {
  neon?: {
    production?: InstallProduction;
  };
};

type InstallDatabaseMap = {
  installs?: Record<string, InstallEntry>;
};

/**
 * Union static protected hosts with every install-map production
 * endpointFingerprint. Static hosts come first so
 * PRODUCTION_DATABASE_HOST_MARKER stays the first checked-in marker. Map
 * markers are appended; case-insensitive duplicates are skipped. Never drops
 * a static host.
 */
export function unionProtectedDatabaseHosts(
  staticHosts: readonly string[],
  map: InstallDatabaseMap,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: unknown) => {
    if (raw == null) return;
    const marker = String(raw).trim();
    if (!marker) return;
    const key = marker.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(marker);
  };
  for (const host of staticHosts ?? []) add(host);
  const installs = map?.installs;
  if (installs && typeof installs === "object") {
    for (const install of Object.values(installs)) {
      add(install?.neon?.production?.endpointFingerprint);
    }
  }
  return out;
}

/** Default protected hosts: static baseline ∪ install-map production fingerprints. */
export const DEFAULT_PROTECTED_DATABASE_HOSTS: readonly string[] = Object.freeze(
  unionProtectedDatabaseHosts(
    protectedDatabaseHostsConfig.hosts,
    installDatabaseMap,
  ),
);

/**
 * Primary protected host. Taken from the static config's first entry — not
 * from the union — so appending a map marker cannot reorder the back-compat
 * single-marker value.
 */
export const PRODUCTION_DATABASE_HOST_MARKER: string =
  protectedDatabaseHostsConfig.hosts[0];

/**
 * Resolve the protected host list for this environment.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with the built-in
 * canonical+ATA set. It may only add hosts — never replace — so omitting
 * ATA from the var cannot unprotect it (#1405 round-3 residual A).
 * Blank entries are ignored; a value of only separators falls back to
 * defaults rather than silently protecting nothing.
 */
export function resolveProtectedDatabaseHosts(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  const defaults = [...DEFAULT_PROTECTED_DATABASE_HOSTS];
  const raw = env.PROTECTED_DATABASE_HOSTS;
  if (raw == null || !String(raw).trim()) {
    return defaults;
  }
  const parsed = String(raw)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    return defaults;
  }
  const seen = new Set(defaults.map((host) => String(host).toLowerCase()));
  const union = [...defaults];
  for (const host of parsed) {
    const key = host.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    union.push(host);
  }
  return union;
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
