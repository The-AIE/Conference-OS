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
 * Keep PRODUCTION_DATABASE_HOST_MARKER in lockstep with:
 * - src/lib/database-url.ts
 * - docs/DEPLOYMENT.md
 * - docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md
 */

/** @type {string} */
export const PRODUCTION_DATABASE_HOST_MARKER = "ep-noisy-wildflower-amb4t05z";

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
 * @param {string | undefined} databaseUrl
 * @param {string} [marker]
 * @returns {boolean}
 */
export function isProductionDatabaseHost(
  databaseUrl,
  marker = PRODUCTION_DATABASE_HOST_MARKER,
) {
  const host = extractDatabaseHostname(databaseUrl);
  if (!host) return false;
  return host.toLowerCase().includes(String(marker).toLowerCase());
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

  const marker =
    options.productionHostMarker ?? PRODUCTION_DATABASE_HOST_MARKER;
  if (!isProductionDatabaseHost(databaseUrl, marker)) {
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
