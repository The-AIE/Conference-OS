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
 * point at. The default list is derived from
 * config/install-database-map.json — the single source of truth:
 *
 *   - the canonical install (`slug === "canonical"`) is always included
 *   - every other install with a non-empty `pinBranch` is included
 *     (those have a controlled production-migrate path; build-time apply
 *     must refuse them)
 *   - installs with `pinBranch: null` (today: conference-os-demo) are
 *     NOT protected. Demo production still applies at Vercel-build time
 *     when additive drift is pending (#1365 / #1405).
 *
 * The value used is `neon.production.endpointFingerprint`. The guard is
 * offline: it never resolves Neon project ids over the network.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with that derived set.
 * It may only add hosts — never replace — so omitting ATA from the var
 * cannot unprotect it (#1405 round-3 residual A).
 *
 * The TypeScript counterpart is src/lib/protected-database-hosts.ts; both
 * read the same map and must produce the identical default set.
 */

import { readFileSync } from "node:fs";

/** @type {InstallDatabaseMap} */
const installMap = JSON.parse(
  readFileSync(
    new URL("../config/install-database-map.json", import.meta.url),
    "utf8",
  ),
);

/**
 * @typedef {{
 *   slug?: string,
 *   pinBranch?: string | null,
 *   neon?: { production?: { endpointFingerprint?: string } },
 * }} InstallEntry
 *
 * @typedef {{ installs?: Record<string, InstallEntry> }} InstallDatabaseMap
 */

/**
 * True when this install has a controlled production-migrate path.
 * `pinBranch: null` / missing / blank is the demo case: build-time apply
 * remains enabled (#1365).
 *
 * @param {InstallEntry | undefined} entry
 * @returns {boolean}
 */
function hasControlledApplyPath(entry) {
  const pin = entry?.pinBranch;
  return pin != null && String(pin).trim() !== "";
}

/**
 * @param {InstallDatabaseMap} map
 * @returns {[string, InstallEntry] | null}
 */
function canonicalInstallEntry(map) {
  const installs = map?.installs;
  if (!installs || typeof installs !== "object") return null;
  const entries = Object.entries(installs);
  return (
    entries.find(([, entry]) => entry?.slug === "canonical") ??
    entries.find(([key]) => key === "conference-os-vercel") ??
    null
  );
}

/**
 * Canonical production fingerprint. Independent of union order so a new
 * pinBranch install cannot reorder PRODUCTION_DATABASE_HOST_MARKER.
 *
 * @param {InstallDatabaseMap} map
 * @returns {string}
 */
export function canonicalProductionEndpointFingerprint(map) {
  const canonical = canonicalInstallEntry(map);
  const marker = String(
    canonical?.[1]?.neon?.production?.endpointFingerprint ?? "",
  ).trim();
  if (!canonical || !marker) {
    throw new Error(
      "config/install-database-map.json missing canonical neon.production.endpointFingerprint",
    );
  }
  return marker;
}

/**
 * Derive the default protected-host list from an install map.
 *
 * Canonical first; then every other pinBranch install's production
 * fingerprint. Case-insensitive duplicates are skipped. A pinBranch
 * install with a missing fingerprint fails closed.
 *
 * @param {InstallDatabaseMap} map
 * @returns {string[]}
 */
export function deriveProtectedDatabaseHosts(map) {
  const installs = map?.installs;
  if (!installs || typeof installs !== "object") {
    throw new Error("config/install-database-map.json missing installs");
  }

  const seen = new Set();
  const out = [];
  const add = (raw, label) => {
    const marker = raw == null ? "" : String(raw).trim();
    if (!marker) {
      throw new Error(
        `config/install-database-map.json missing ${label}`,
      );
    }
    const key = marker.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(marker);
  };

  const canonical = canonicalInstallEntry(map);
  if (!canonical) {
    throw new Error(
      "config/install-database-map.json missing canonical install",
    );
  }
  add(
    canonical[1]?.neon?.production?.endpointFingerprint,
    `${canonical[0]}.neon.production.endpointFingerprint`,
  );

  for (const [key, entry] of Object.entries(installs)) {
    if (key === canonical[0]) continue;
    if (!hasControlledApplyPath(entry)) continue;
    add(
      entry?.neon?.production?.endpointFingerprint,
      `${key}.neon.production.endpointFingerprint (pinBranch install)`,
    );
  }

  if (out.length === 0) {
    throw new Error("derived protected-host set is empty");
  }
  return out;
}

/**
 * Default protected hosts derived from the committed install map.
 * @type {readonly string[]}
 */
export const DEFAULT_PROTECTED_DATABASE_HOSTS = Object.freeze(
  deriveProtectedDatabaseHosts(installMap),
);

/**
 * Primary protected host. Taken from the canonical install's fingerprint
 * — not from derived[0] — so appending a pinBranch install cannot reorder
 * the back-compat single-marker value.
 * @type {string}
 */
export const PRODUCTION_DATABASE_HOST_MARKER =
  canonicalProductionEndpointFingerprint(installMap);

/**
 * Resolve the protected host list for this environment.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with the derived
 * canonical+pinBranch set. It may only add hosts — never replace — so
 * omitting ATA from the var cannot unprotect it (#1405 round-3 residual A).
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
