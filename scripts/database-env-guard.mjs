#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure DATABASE_URL environment guards for Node build scripts (issue #229).
 * Mirrors src/lib/database-url.ts isolation rules so Vercel builds fail closed
 * when Preview/Development point at the Production Neon host.
 *
 * Host resolution (#1470) follows `pg-connection-string` — the same library
 * the postgres driver uses — so query `host=` / `hostaddr=` /
 * `options=endpoint=` / `options=project=` cannot hide a Production
 * target behind a safe URL authority.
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
 * the install map and private operator identifiers; extra hosts may be added via the
 * PROTECTED_DATABASE_HOSTS env var — see scripts/protected-database-hosts.mjs
 * and src/lib/protected-database-hosts.ts.
 *
 * Keep in lockstep with:
 * - src/lib/database-url.ts
 * - docs/DEPLOYMENT.md
 * - docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md
 */

import { isIP } from "node:net";
import { parse as parsePgConnectionString } from "pg-connection-string";
import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  PRODUCTION_DATABASE_HOST_MARKER as DEFAULT_PRODUCTION_DATABASE_HOST_MARKER,
  isLocalDatabaseHost,
  isProvenSafeDatabaseHost,
  matchesProtectedDatabaseHost,
  normalizeDatabaseHost,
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
 * Neon `options=endpoint=<id>` / `options=project=<id>` selectors. The
 * pooler authority host can disagree with the compute this actually
 * routes to (#1470). `project=` is extracted defensively: adding a
 * candidate can only make the guard refuse more.
 *
 * @param {unknown} options
 * @returns {string[]}
 */
function extractNeonEndpointSelectors(options) {
  if (options == null || !String(options).trim()) return [];
  const out = [];
  const re = /(?:endpoint|project)=([^\s,]+)/gi;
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
 * Prisma surfaces those). `new URL()` failure is NOT authoritative —
 * WHATWG rejects `postgresql://user:pass@/db?host=…` (userinfo + empty
 * host) while `pg-connection-string` accepts it and the driver
 * connects. A URL the driver parser rejects is a parseError so the
 * env guard can fail closed.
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
  let whatwgParsed = false;
  try {
    authorityHost = new URL(raw).hostname || "";
    whatwgParsed = true;
  } catch {
    authorityHost = "";
  }

  let parsed;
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
 * an optional extra marker. `resolveProtectedDatabaseHosts()` still
 * contributes, so `PROTECTED_DATABASE_HOSTS` extras stay in the union.
 *
 * Exported so `isProtectedDatabaseUrl` can reuse this set as its
 * default instead of the narrower migrate-deploy list, which omits
 * demo production (`pinBranch: null`).
 *
 * @param {string} [marker]
 * @returns {string[]}
 */
export function productionFingerprintsForGuard(marker) {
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
 *   (after percent-decode / lowercase / trailing-dot / IPv6-bracket
 *   normalization — equivalent encodings of the same host are equal)
 * - any host-bearing field (`host`, `hostaddr`, `options=endpoint=` /
 *   `options=project=`) matches a production fingerprint, including
 *   pinBranch: null demo
 * - parse error after a URL-shaped string
 * - (strict mode, the default) the host cannot be proven non-production
 * - (build-isolation mode) `hostaddr` is a non-loopback numeric address —
 *   a numeric TCP override is never an ephemeral Neon preview endpoint
 *
 * `requireProvenSafe: false` is build-isolation mode: skip only the
 * unknown-host refusal. Production-fingerprint matching, disagreement
 * refusal, parse-error refusal, and numeric-`hostaddr` refusal stay in
 * force. DNS `hostaddr` values follow the same protected-fingerprint
 * decision as other DNS hosts. Neon preview-branch endpoints are unknowable by construction,
 * so the build path must not treat "not on the two-entry
 * documented-safe list" as "this is production". That narrowing is
 * the single sanctioned exception in #1470 round 2 and is still
 * strictly more refusing than pre-#1478 (which did not inspect
 * `host=` / `hostaddr=` / `options=endpoint=` and failed open on
 * unknown hosts).
 *
 * Absent DATABASE_URL (unset / empty) still returns false so
 * callers with no database configured stay unblocked. Whitespace-only
 * values are present-but-unparseable and return true (fail closed,
 * #1492). Other present-but-unparseable values cannot be proven
 * safe and return true (fail closed, #1484). An explicit `marker` /
 * `productionHostMarker` only *adds* a fingerprint; it does not
 * re-open the unknown-host default.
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
  if (!targets) {
    // Parser returns null for both "no URL" and "garbage text".
    // Only truly absent (unset / empty) is safe to treat as
    // not-production (#1484). Whitespace-only is present-but-
    // unparseable and fails closed (#1492).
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
  const denylistValues = [];
  const allowlistCandidates = [];
  const seenDenylist = new Set();
  const seenAllowlist = new Set();
  const pushCandidate = (raw, allowBareEndpointId) => {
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
