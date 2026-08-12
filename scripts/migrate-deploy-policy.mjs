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
 * Production apply is decoupled from the Vercel build (#1290): production
 * never runs migrate deploy inside scripts/build.mjs. The controlled post-
 * release path is scripts/apply-production-migrations.mjs (the manually
 * dispatched production-migrate.yml workflow, pinned to `release`).
 * Preview/dev still take the lock only when the additive schema diff shows
 * pending drift — schema PRs prove their migration applies; presentational
 * PRs skip the lock entirely.
 */

/**
 * @param {{
 *   vercelEnvironment: string,
 *   approvedDriftCount: number,
 * }} input
 * @returns {boolean}
 */
export function shouldRunMigrateDeploy({
  vercelEnvironment,
  approvedDriftCount,
}) {
  // Production: apply lives outside the build (#1290). Never block/ship
  // schema from the production Vercel build path.
  if (vercelEnvironment === "production") {
    return false;
  }

  return approvedDriftCount > 0;
}

/**
 * Human-readable reason for skipping migrate deploy.
 * @param {string} vercelEnvironment
 * @returns {string}
 */
export function skipMigrateDeployMessage(vercelEnvironment) {
  if (vercelEnvironment === "production") {
    return (
      "[schema] production: skipping migrate deploy in the Vercel build (#1290). " +
      "Production schema is applied by manually running the post-release " +
      "production-migrate workflow (scripts/apply-production-migrations.mjs). " +
      "That workflow is pinned to `release`; it is not automatic. The drift " +
      "CHECK above remains in the build and still fails closed on " +
      "non-additive/unknown SQL."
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
