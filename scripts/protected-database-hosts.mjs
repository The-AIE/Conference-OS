#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Canonical resolver for protected database hosts (Node/script side).
 *
 * A "protected" host is one that a NON-production environment must never
 * point at. The effective default is the UNION of:
 *   - config/protected-database-hosts.json (static baseline; never shrinks)
 *   - every install's neon.production.endpointFingerprint in
 *     config/install-database-map.json
 *
 * Union only — a marker present in either source stays protected. Each
 * install may ADD hosts with the PROTECTED_DATABASE_HOSTS env var
 * (comma-separated). The env var never replaces the built-in set; omitting
 * ATA from the var must not unprotect it (#1405 round-3 residual A).
 *
 * The TypeScript counterpart is src/lib/protected-database-hosts.ts; both
 * read the same JSON and must produce the identical default set. The guard
 * is offline: it never resolves Neon project ids over the network.
 */

import { readFileSync } from "node:fs";

/** @type {{ hosts: string[] }} */
const staticConfig = JSON.parse(
  readFileSync(
    new URL("../config/protected-database-hosts.json", import.meta.url),
    "utf8",
  ),
);

/** @type {{ installs?: Record<string, { neon?: { production?: { endpointFingerprint?: string } } }> }} */
const installMap = JSON.parse(
  readFileSync(
    new URL("../config/install-database-map.json", import.meta.url),
    "utf8",
  ),
);

/**
 * Union static protected hosts with every install-map production
 * endpointFingerprint. Static hosts come first so
 * PRODUCTION_DATABASE_HOST_MARKER stays the first checked-in marker. Map
 * markers are appended; case-insensitive duplicates are skipped. Never
 * drops a static host.
 *
 * @param {readonly string[]} staticHosts
 * @param {{ installs?: Record<string, { neon?: { production?: { endpointFingerprint?: string } } }> }} map
 * @returns {string[]}
 */
export function unionProtectedDatabaseHosts(staticHosts, map) {
  const seen = new Set();
  const out = [];
  const add = (raw) => {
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

/**
 * Default protected hosts: static baseline ∪ install-map production fingerprints.
 * @type {readonly string[]}
 */
export const DEFAULT_PROTECTED_DATABASE_HOSTS = Object.freeze(
  unionProtectedDatabaseHosts(staticConfig.hosts, installMap),
);

/**
 * Primary protected host. Taken from the static config's first entry — not
 * from the union — so appending a map marker cannot reorder the back-compat
 * single-marker value.
 * @type {string}
 */
export const PRODUCTION_DATABASE_HOST_MARKER = staticConfig.hosts[0];

/**
 * Resolve the protected host list for this environment.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with the built-in
 * canonical+ATA set. It may only add hosts — never replace — so omitting
 * ATA from the var cannot unprotect it (#1405 round-3 residual A).
 * Blank entries are ignored; a value of only separators falls back to
 * defaults rather than silently protecting nothing.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function resolveProtectedDatabaseHosts(env = process.env) {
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
 *
 * @param {string | null | undefined} host
 * @param {readonly string[]} [hosts]
 * @returns {boolean}
 */
export function matchesProtectedDatabaseHost(
  host,
  hosts = resolveProtectedDatabaseHosts(),
) {
  if (!host) return false;
  const needle = String(host).toLowerCase();
  return hosts.some(
    (marker) => marker && needle.includes(String(marker).toLowerCase()),
  );
}
