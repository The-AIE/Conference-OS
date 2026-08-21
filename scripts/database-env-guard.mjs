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
 * Host resolution (#1470) follows `pg-connection-string` — the same library
 * the postgres driver uses — so query `host=` / `hostaddr=` /
 * `options=endpoint=` cannot hide a Production target behind a safe URL
 * authority.
 *
 * Two questions share this module and need different *unknown-host*
 * defaults (PR #1478 round 2). They are not the same control:
 *
 *   - Destructive tooling ("am I about to destroy production data?") —
 *     `isProductionDatabaseHost` defaults to strict / requireProvenSafe.
 *     Unknown hosts refuse.
 *   - Preview/build isolation ("is this deploy pointed at production?") —
 *     `validateNonProductionDatabaseIsolation` / `assertBuildDatabaseIsolation`
 *     opt out of the unknown-host refusal. Neon mints a unique `ep-…`
 *     endpoint per `preview/<git-branch>` clone; those can never appear in
 *     a static allowlist, so treating them as production red-lights every
 *     real preview build.
 *
 * This is not a gate weakening versus pre-#1478. Every path still refuses
 * a production fingerprint on any candidate field, authority≠driver
 * disagreement, and parse errors — all of which pre-#1478 missed. Build
 * isolation only declines to refuse *unrecognised-but-non-production*
 * hosts. Strict mode remains strictly more refusing than pre-#1478.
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

import { parse as parsePgConnectionString } from "pg-connection-string";
import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  PRODUCTION_DATABASE_HOST_MARKER as DEFAULT_PRODUCTION_DATABASE_HOST_MARKER,
  isProvenSafeDatabaseHost,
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
 * Neon `options=endpoint=<id>` selectors. The pooler authority host can
 * disagree with the compute this actually routes to (#1470).
 *
 * @param {unknown} options
 * @returns {string[]}
 */
function extractNeonEndpointSelectors(options) {
  if (options == null || !String(options).trim()) return [];
  const out = [];
  const re = /endpoint=([^\s,]+)/gi;
  let match = re.exec(String(options));
  while (match) {
    const value = String(match[1] ?? "").trim();
    if (value) out.push(value);
    match = re.exec(String(options));
  }
  return out;
}

/**
 * Connection-string targets the way the postgres driver resolves them.
 *
 * Host resolution follows `pg-connection-string` 2.14.0 (the library
 * `pg` uses): query-string `host` takes precedence over the URL
 * authority. See node-postgres
 * packages/pg-connection-string/index.js:40-56.
 *
 * Returns null for missing or non-URL strings (historical contract:
 * Prisma surfaces those). A URL the driver parser rejects is a
 * parseError so the env guard can fail closed.
 *
 * @param {string | undefined} databaseUrl
 * @returns {{
 *   authorityHost: string,
 *   driverHost: string,
 *   hostaddr: string,
 *   neonEndpoints: string[],
 *   parseError?: boolean,
 * } | null}
 */
export function extractDatabaseConnectionTargets(databaseUrl) {
  if (!databaseUrl || !String(databaseUrl).trim()) return null;
  const raw = String(databaseUrl);

  let authorityHost = "";
  try {
    authorityHost = new URL(raw).hostname || "";
  } catch {
    return null;
  }

  let parsed;
  try {
    parsed = parsePgConnectionString(raw);
  } catch {
    return {
      authorityHost,
      driverHost: "",
      hostaddr: "",
      neonEndpoints: [],
      parseError: true,
    };
  }

  return {
    authorityHost,
    driverHost: parsed?.host != null ? String(parsed.host).trim() : "",
    hostaddr:
      parsed?.hostaddr != null ? String(parsed.hostaddr).trim() : "",
    neonEndpoints: extractNeonEndpointSelectors(parsed?.options),
  };
}

/**
 * Driver-resolved hostname (`host=` query param wins over the URL
 * authority, matching `pg-connection-string`).
 *
 * @param {string | undefined} databaseUrl
 * @returns {string | null}
 */
export function extractDatabaseHostname(databaseUrl) {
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
 *
 * @param {string} [marker]
 * @returns {string[]}
 */
function productionFingerprintsForGuard(marker) {
  const combined = [
    ...ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
    ...resolveProtectedDatabaseHosts(),
  ];
  if (marker !== undefined) combined.push(marker);
  const seen = new Set();
  const out = [];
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

/**
 * @typedef {{
 *   productionHostMarker?: string,
 *   requireProvenSafe?: boolean,
 * }} ProductionHostGuardOptions
 */

/**
 * Normalize the historical `marker` string second arg and the options
 * object added in #1470 round 2.
 *
 * @param {string | ProductionHostGuardOptions | undefined} markerOrOptions
 * @returns {ProductionHostGuardOptions}
 */
function normalizeProductionHostGuardOptions(markerOrOptions) {
  if (markerOrOptions == null) return {};
  if (typeof markerOrOptions === "string") {
    return { productionHostMarker: markerOrOptions };
  }
  return markerOrOptions;
}

/**
 * Match a DATABASE_URL the way the driver connects, then fail closed.
 *
 * Refuse when:
 * - the URL-authority host and the driver-resolved host disagree
 * - any host-bearing field (`host`, `hostaddr`, `options=endpoint=`)
 *   matches a production fingerprint, including pinBranch: null demo
 * - parse error after a URL-shaped string
 * - (strict mode, the default) the host cannot be proven non-production
 *
 * `requireProvenSafe: false` is build-isolation mode: skip only the
 * unknown-host refusal. Production-fingerprint matching, disagreement
 * refusal, and parse-error refusal stay in force. Neon preview-branch
 * endpoints are unknowable by construction, so the build path must not
 * treat "not on the two-entry documented-safe list" as "this is
 * production". That narrowing is the single sanctioned exception in
 * #1470 round 2 and is still strictly more refusing than pre-#1478
 * (which did not inspect `host=` / `hostaddr=` / `options=endpoint=`
 * and failed open on unknown hosts).
 *
 * Missing or malformed non-URL strings still return false so Prisma
 * can surface them. An explicit `marker` / `productionHostMarker` only
 * *adds* a fingerprint; it does not re-open the unknown-host default.
 *
 * @param {string | undefined} databaseUrl
 * @param {string | ProductionHostGuardOptions} [markerOrOptions]
 * @returns {boolean}
 */
export function isProductionDatabaseHost(databaseUrl, markerOrOptions) {
  const options = normalizeProductionHostGuardOptions(markerOrOptions);
  const marker = options.productionHostMarker;
  const requireProvenSafe = options.requireProvenSafe !== false;

  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets) return false;
  if (targets.parseError) return true;

  const authority = String(targets.authorityHost ?? "")
    .trim()
    .toLowerCase();
  const driver = String(targets.driverHost ?? "")
    .trim()
    .toLowerCase();
  if (authority && driver && authority !== driver) {
    return true;
  }

  const fingerprints = productionFingerprintsForGuard(marker);
  const candidates = [];
  if (targets.authorityHost) candidates.push(targets.authorityHost);
  if (targets.driverHost) candidates.push(targets.driverHost);
  if (targets.hostaddr) candidates.push(targets.hostaddr);
  for (const endpoint of targets.neonEndpoints) {
    candidates.push(endpoint);
  }

  if (candidates.length === 0) return true;

  for (const candidate of candidates) {
    if (matchesProtectedDatabaseHost(candidate, fingerprints)) {
      return true;
    }
  }

  if (requireProvenSafe) {
    for (const candidate of candidates) {
      if (!isProvenSafeDatabaseHost(candidate)) {
        return true;
      }
    }
  }
  return false;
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

  if (
    !isProductionDatabaseHost(databaseUrl, {
      productionHostMarker: options.productionHostMarker,
      // Preview/build isolation, not destructive tooling. Unknown
      // non-production hosts (ephemeral Neon preview-branch endpoints)
      // must not red-light the deploy. Production fingerprints,
      // disagreement, and parse errors still refuse.
      requireProvenSafe: false,
    })
  ) {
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
