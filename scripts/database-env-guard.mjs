#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure DATABASE_URL environment guards for Node build scripts (issue #229).
 * Mirrors src/lib/database-url.ts isolation rules so Vercel builds fail closed
 * when Preview/Development point at the Production Neon host.
 *
 * The protected host list is no longer written here. It lives in
 * config/protected-database-hosts.json and is overridable per install via the
 * PROTECTED_DATABASE_HOSTS env var — see scripts/protected-database-hosts.mjs
 * and src/lib/protected-database-hosts.ts.
 *
 * Keep in lockstep with:
 * - src/lib/database-url.ts
 * - docs/DEPLOYMENT.md
 * - docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md
 */

import {
  PRODUCTION_DATABASE_HOST_MARKER as DEFAULT_PRODUCTION_DATABASE_HOST_MARKER,
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";

/**
 * Primary protected host. Re-exported for back-compat with callers and tests
 * that expect a single marker; the guards below match the full resolved list.
 * @type {string}
 */
export const PRODUCTION_DATABASE_HOST_MARKER =
  DEFAULT_PRODUCTION_DATABASE_HOST_MARKER;

/**
 * @param {string | undefined} databaseUrl
 * @returns {string | null}
 */
export function extractDatabaseHostname(databaseUrl) {
  if (!databaseUrl || !String(databaseUrl).trim()) return null;
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return null;
  }
}

/**
 * Match a DATABASE_URL against the protected host list.
 *
 * When `marker` is omitted the full resolved list is used (so an install that
 * sets PROTECTED_DATABASE_HOSTS protects every host it names). An explicit
 * `marker` still narrows to that one value, preserving the original contract.
 *
 * @param {string | undefined} databaseUrl
 * @param {string} [marker]
 * @returns {boolean}
 */
export function isProductionDatabaseHost(databaseUrl, marker) {
  const host = extractDatabaseHostname(databaseUrl);
  if (!host) return false;
  const hosts =
    marker === undefined ? resolveProtectedDatabaseHosts() : [marker];
  return matchesProtectedDatabaseHost(host, hosts);
}

/**
 * @param {string | undefined} databaseUrl
 * @param {{
 *   vercelEnv?: string | undefined,
 *   allowProductionDatabaseUrl?: boolean,
 *   productionHostMarker?: string,
 * }} [options]
 * @returns {string | null} error message or null when OK
 */
export function validateNonProductionDatabaseIsolation(
  databaseUrl,
  options = {},
) {
  if (options.allowProductionDatabaseUrl) {
    return null;
  }
  if (!databaseUrl || !String(databaseUrl).trim()) {
    return null;
  }

  const vercelEnv = String(options.vercelEnv ?? "")
    .trim()
    .toLowerCase();
  if (vercelEnv === "production") {
    return null;
  }

  if (!isProductionDatabaseHost(databaseUrl, options.productionHostMarker)) {
    return null;
  }

  const host = extractDatabaseHostname(databaseUrl) ?? "(unparseable)";
  const envLabel = vercelEnv || "non-production (VERCEL_ENV unset)";
  return (
    `DATABASE_URL refuses Production Neon host (${host}) in ${envLabel}. ` +
    "Preview and Development must use conference-os-nonprod " +
    "(issue #88 / #229). See docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md"
  );
}

/**
 * Throw when a non-Production Vercel build would use Production DB.
 * @param {string | undefined} databaseUrl
 * @param {string | undefined} vercelEnv
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function assertBuildDatabaseIsolation(
  databaseUrl,
  vercelEnv,
  env = process.env,
) {
  const error = validateNonProductionDatabaseIsolation(databaseUrl, {
    vercelEnv,
    allowProductionDatabaseUrl: env.ALLOW_PRODUCTION_DATABASE_URL === "1",
  });
  if (error) {
    throw new Error(error);
  }
}
