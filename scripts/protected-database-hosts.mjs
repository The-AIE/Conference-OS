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
 * point at. The default list lives in config/protected-database-hosts.json —
 * the single place the literal is written — and each install may ADD hosts
 * with the PROTECTED_DATABASE_HOSTS env var (comma-separated). The env var
 * never replaces the built-in canonical+ATA set; omitting ATA from the var
 * must not unprotect it.
 *
 * This exists so standing up a second install (or renaming a Neon endpoint)
 * is an env-var change rather than an edit across six files. The TypeScript
 * counterpart is src/lib/protected-database-hosts.ts; both read the same JSON.
 */

import { readFileSync } from "node:fs";

/** @type {{ hosts: string[] }} */
const config = JSON.parse(
  readFileSync(
    new URL("../config/protected-database-hosts.json", import.meta.url),
    "utf8",
  ),
);

/**
 * Default protected hosts, as checked into the repo.
 * @type {readonly string[]}
 */
export const DEFAULT_PROTECTED_DATABASE_HOSTS = Object.freeze([
  ...config.hosts,
]);

/**
 * Primary protected host. Retained so existing callers (and their tests) that
 * expect a single marker keep working unchanged.
 * @type {string}
 */
export const PRODUCTION_DATABASE_HOST_MARKER =
  DEFAULT_PROTECTED_DATABASE_HOSTS[0];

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
