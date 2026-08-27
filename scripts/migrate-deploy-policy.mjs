/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Policy for when Vercel builds should call `prisma migrate deploy`.
 *
 * Preview and Development share the same nonprod Neon resource. Every build
 * that runs migrate deploy takes a single Postgres advisory lock (10s timeout,
 * not configurable). Overlapping non-schema previews then fail with P1002 even
 * though their code is fine (#678).
 *
 * Canonical shared production (`conference-os-vercel` → Neon endpoint
 * `ep-noisy-wildflower-amb4t05z`) applies outside the Vercel build (#1290):
 * scripts/apply-production-migrations.mjs via the manually dispatched
 * production-migrate.yml workflow, pinned to `release`. The production Vercel
 * build keeps the read-only drift CHECK but must never apply.
 *
 * Other projects' own Production environments also set VERCEL_ENV=production.
 * EVERY install production database — canonical, ATA, AND demo — never applies
 * at build time (#1420, Option A). Demo (`conference-os-demo`) migrates
 * deliberately through the manually dispatched production-migrate workflow,
 * not at Vercel-build apply time, exactly as canonical and ATA do. The refused
 * set is every install's production endpoint fingerprint unioned with the
 * PROTECTED_DATABASE_HOSTS override (resolveBuildApplyRefusedHosts); no
 * override can shrink it. Identity is the DATABASE_URL hostname fingerprint,
 * not VERCEL_ENV alone. Ambiguous/missing identity fail-closes to skip (never
 * apply against a database we cannot identify).
 *
 * Preview/dev still take the lock only when the additive schema diff shows
 * pending drift — schema PRs prove their migration applies; presentational
 * PRs skip the lock entirely.
 *
 * Preview/branch builds also refuse to apply against *any* host in
 * config/protected-database-hosts.json (or the PROTECTED_DATABASE_HOSTS
 * override). Those markers are install production databases, not only the
 * canonical shared production host. A silent skip is not acceptable — the
 * decision fails closed and names the resolved host (#1097).
 */

import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  PRODUCTION_DATABASE_HOST_MARKER,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";

/** Re-export the marker so tests can assert the fail-closed invariant. */
export { PRODUCTION_DATABASE_HOST_MARKER };

/**
 * Hosts a Vercel build must never `prisma migrate deploy` against.
 *
 * Option A (#1420): EVERY install production database — canonical, ATA, AND
 * demo (`conference-os-demo`, `pinBranch: null`) — receives its schema only
 * from the manually dispatched production-migrate workflow, never from an
 * unattended Vercel build. "Protected host" means "never applied from a
 * build", with no VERCEL_ENV=production exception.
 *
 * This is the union of two sets, so no override can shrink it:
 *   - resolveProtectedDatabaseHosts(env) — the isolation protected set
 *     (canonical + pinBranch installs) plus any PROTECTED_DATABASE_HOSTS
 *     additions; and
 *   - ALL_PRODUCTION_ENDPOINT_FINGERPRINTS — every install's production
 *     endpoint fingerprint, which additionally includes demo (#1470).
 *
 * The isolation-derived set (resolveProtectedDatabaseHosts) still omits demo
 * on purpose — demo isolation is enforced separately by the env guard's
 * all-production set (#1470). This helper is only the migrate-deploy apply
 * decision; it does not widen the isolation set.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
function resolveBuildApplyRefusedHosts(env = process.env) {
  const union = [...resolveProtectedDatabaseHosts(env)];
  const seen = new Set(union.map((host) => String(host).toLowerCase()));
  for (const fingerprint of ALL_PRODUCTION_ENDPOINT_FINGERPRINTS) {
    const key = String(fingerprint).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    union.push(fingerprint);
  }
  return union;
}

/**
 * @typedef {'run' | 'skip-canonical-production' | 'skip-no-drift' | 'skip-unidentified-production-database' | 'refuse-protected-production-host'} MigrateDeployDecisionReason
 */

/**
 * @param {string | null | undefined} databaseUrl
 * @returns {string | null}
 */
function extractDatabaseHostname(databaseUrl) {
  if (databaseUrl == null || !String(databaseUrl).trim()) return null;
  try {
    const host = new URL(String(databaseUrl)).hostname;
    return host && String(host).trim() ? host : null;
  } catch {
    return null;
  }
}

/**
 * True when hostname is the canonical shared Mercury production Neon endpoint
 * (docs/DEPLOYMENT.md). Substring match covers pooler hosts
 * (`ep-…-pooler.…`).
 *
 * @param {string | null | undefined} host
 * @param {string} [marker]
 * @returns {boolean}
 */
export function isCanonicalProductionDatabaseHost(
  host,
  marker = PRODUCTION_DATABASE_HOST_MARKER,
) {
  if (!host || !marker) return false;
  return String(host).toLowerCase().includes(String(marker).toLowerCase());
}

/**
 * First protected-host marker that matches `host` (substring, case-insensitive),
 * or null. Uses the same matching rule as matchesProtectedDatabaseHost.
 *
 * @param {string | null | undefined} host
 * @param {readonly string[]} hosts
 * @returns {string | null}
 */
function matchingProtectedHostMarker(host, hosts) {
  if (!host) return null;
  const needle = String(host).toLowerCase();
  for (const marker of hosts) {
    if (marker && needle.includes(String(marker).toLowerCase())) {
      return marker;
    }
  }
  return null;
}

/**
 * Loud fail-closed message when a non-production build would apply against
 * an install's production database (#1097).
 *
 * @param {{
 *   vercelEnvironment: string,
 *   host?: string | null,
 *   marker?: string | null,
 * }} input
 * @returns {string}
 */
export function refuseProtectedProductionHostMessage({
  vercelEnvironment,
  host,
  marker,
}) {
  const resolvedHost = host && String(host).trim() ? host : "(unparseable)";
  const resolvedMarker =
    marker && String(marker).trim() ? marker : "(unknown marker)";
  return (
    `[schema] ${vercelEnvironment}: DATABASE_URL host ${resolvedHost} ` +
    `matches protected install production marker ${resolvedMarker}; ` +
    "refusing build-time migrate deploy (#1097 / #1375). Protected " +
    "install production databases never receive a Vercel-build apply, " +
    "including VERCEL_ENV=production. Fail-closed."
  );
}

/**
 * Resolve DATABASE_URL for the policy decision.
 * Explicit `databaseUrl` wins; otherwise fall back to process.env so
 * scripts/build.mjs keeps working without a call-site change.
 *
 * @param {string | null | undefined} databaseUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string | null | undefined}
 */
function resolveDatabaseUrl(databaseUrl, env = process.env) {
  if (databaseUrl !== undefined) return databaseUrl;
  return env.DATABASE_URL;
}

/**
 * Loud one-line warning when production apply is skipped because the target
 * database cannot be identified (#1365 fail-closed).
 * @returns {string}
 */
export function unidentifiedProductionDatabaseWarning() {
  return (
    "[schema] production: skipping migrate deploy — DATABASE_URL missing or " +
    "unparseable; cannot confirm this is not the shared production database " +
    `(${PRODUCTION_DATABASE_HOST_MARKER}) (#1365). Fail-closed: refuse ` +
    "build-time apply."
  );
}

/**
 * Full policy evaluation with an explicit reason (for tests and logging).
 *
 * @param {{
 *   vercelEnvironment: string,
 *   approvedDriftCount: number,
 *   databaseUrl?: string | null,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   warn?: (message: string) => void,
 * }} input
 * @returns {{
 *   run: boolean,
 *   reason: MigrateDeployDecisionReason,
 *   warning?: string,
 *   host?: string | null,
 *   protectedMarker?: string | null,
 * }}
 */
export function evaluateMigrateDeploy({
  vercelEnvironment,
  approvedDriftCount,
  databaseUrl,
  env = process.env,
  warn = console.warn,
}) {
  const drift = Number(approvedDriftCount) || 0;
  const resolvedUrl = resolveDatabaseUrl(databaseUrl, env);
  const host = extractDatabaseHostname(resolvedUrl);

  // Environment-independent: the shared Mercury production database never
  // receives a build-time apply, whatever VERCEL_ENV claims (#1290/#1365).
  // VERCEL_ENV is not a trustworthy proxy for identity — a preview build can
  // legitimately carry the production URL (ALLOW_PRODUCTION_DATABASE_URL=1
  // downgrades the isolation gate to a warning), so identity is checked
  // before the environment branch, not inside it.
  if (isCanonicalProductionDatabaseHost(host)) {
    return {
      run: false,
      reason: "skip-canonical-production",
    };
  }

  // Protected install hosts (canonical already returned; this covers ATA,
  // demo, and future installs) never apply at build time — including when
  // VERCEL_ENV=production (#1420, Option A). This check MUST run before the
  // non-canonical production branch below, or an ATA or demo Production
  // deploy would take a build-time apply (#1375 / #1420). Isolation
  // (database-env-guard) can be downgraded by ALLOW_PRODUCTION_DATABASE_URL=1,
  // so this policy is the last apply-time line of defense.
  const matchedMarker = matchingProtectedHostMarker(
    host,
    resolveBuildApplyRefusedHosts(env),
  );
  if (matchedMarker) {
    const warning = refuseProtectedProductionHostMessage({
      vercelEnvironment,
      host,
      marker: matchedMarker,
    });
    warn(warning);
    return {
      run: false,
      reason: "refuse-protected-production-host",
      warning,
      host,
      protectedMarker: matchedMarker,
    };
  }

  if (vercelEnvironment === "production") {
    // Fail-closed: never apply when we cannot prove the target is *not*
    // the shared production database (#1365).
    if (!host) {
      const warning = unidentifiedProductionDatabaseWarning();
      warn(warning);
      return {
        run: false,
        reason: "skip-unidentified-production-database",
        warning,
      };
    }

    // A non-protected Production env whose host is not any install's
    // production database (canonical, ATA, and demo already returned
    // above): apply on drift. Genuinely ephemeral/nonprod Production-tagged
    // deployments still take the build-time apply.
    if (drift > 0) {
      return { run: true, reason: "run" };
    }
    return { run: false, reason: "skip-no-drift" };
  }

  if (drift > 0) {
    return { run: true, reason: "run" };
  }
  return { run: false, reason: "skip-no-drift" };
}

/**
 * @param {{
 *   vercelEnvironment: string,
 *   approvedDriftCount: number,
 *   databaseUrl?: string | null,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   warn?: (message: string) => void,
 * }} input
 * @returns {boolean}
 */
export function shouldRunMigrateDeploy(input) {
  return evaluateMigrateDeploy(input).run;
}

/**
 * Human-readable reason for skipping migrate deploy.
 * @param {string} vercelEnvironment
 * @param {{
 *   databaseUrl?: string | null,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   reason?: MigrateDeployDecisionReason,
 * }} [options]
 * @returns {string}
 */
export function skipMigrateDeployMessage(vercelEnvironment, options = {}) {
  if (options.reason === "refuse-protected-production-host") {
    const resolvedUrl = resolveDatabaseUrl(options.databaseUrl, options.env);
    const host = extractDatabaseHostname(resolvedUrl);
    const marker = matchingProtectedHostMarker(
      host,
      resolveBuildApplyRefusedHosts(options.env ?? process.env),
    );
    return refuseProtectedProductionHostMessage({
      vercelEnvironment,
      host,
      marker,
    });
  }

  // Canonical-production identity outranks the environment label, matching
  // evaluateMigrateDeploy: a non-production build pointed at the shared
  // production database skips for safety, not because drift is zero (#1365).
  if (
    vercelEnvironment !== "production" &&
    options.reason === "skip-canonical-production"
  ) {
    return (
      `[schema] ${vercelEnvironment}: DATABASE_URL points at the shared ` +
      `production database (${PRODUCTION_DATABASE_HOST_MARKER}); refusing ` +
      "build-time migrate deploy regardless of VERCEL_ENV (#1365). " +
      "Production schema is applied only by the manually dispatched " +
      "production-migrate workflow (#1290)."
    );
  }

  if (vercelEnvironment === "production") {
    if (options.reason === "skip-unidentified-production-database") {
      return unidentifiedProductionDatabaseWarning();
    }

    const resolvedUrl = resolveDatabaseUrl(options.databaseUrl, options.env);
    const host = extractDatabaseHostname(resolvedUrl);

    if (!host) {
      return unidentifiedProductionDatabaseWarning();
    }

    // Non-canonical production: an install production host (ATA or demo,
    // #1420) resolves a refused marker below and returns the refuse
    // message; only a genuinely non-protected host falls through to the
    // "build-time apply remains enabled" message. Never claim apply
    // remains enabled for a refused host.
    if (!isCanonicalProductionDatabaseHost(host)) {
      const marker = matchingProtectedHostMarker(
        host,
        resolveBuildApplyRefusedHosts(options.env ?? process.env),
      );
      if (marker) {
        return refuseProtectedProductionHostMessage({
          vercelEnvironment,
          host,
          marker,
        });
      }
      return (
        `[schema] production (${host}): database already matches ` +
        "prisma/schema.prisma; skipping migrate deploy (#678 / #1365). " +
        "This is not the shared production database " +
        `(${PRODUCTION_DATABASE_HOST_MARKER}); build-time apply remains ` +
        "enabled for this project when additive drift is pending."
      );
    }

    return (
      "[schema] production: skipping migrate deploy in the Vercel build (#1290). " +
      "Production schema is applied by manually running the post-release " +
      "production-migrate workflow (scripts/apply-production-migrations.mjs). " +
      "That workflow is pinned to `release`; it is not automatic. The drift " +
      "CHECK above remains in the build and still fails closed on " +
      "non-additive/unknown SQL. Target host fingerprint matches the " +
      `shared production database (${PRODUCTION_DATABASE_HOST_MARKER}); ` +
      "other projects' Production environments still apply at build time (#1365)."
    );
  }

  return (
    `[schema] ${vercelEnvironment}: database already matches prisma/schema.prisma; ` +
    "skipping migrate deploy to avoid advisory-lock contention with overlapping " +
    "preview builds (#678)."
  );
}

/**
 * Extra log line when production build sees pending additive drift that the
 * decoupled apply job is expected to handle.
 * @param {number} approvedDriftCount
 * @returns {string}
 */
export function productionPendingDriftMessage(approvedDriftCount) {
  const n = Number(approvedDriftCount) || 0;
  return (
    `[schema] production: ${n} pending additive change(s) deferred to the ` +
    "post-release production-migrate workflow (#1290). Expand/contract " +
    "discipline required: new code must tolerate the pre-apply schema until " +
    "that job completes."
  );
}
