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
 * Production always runs migrate deploy (history + catch-up). Preview/dev only
 * take the lock when the additive schema diff shows pending drift — i.e. the
 * deploy actually needs to mutate the database. Schema PRs still prove their
 * migration applies; presentational PRs skip the lock entirely.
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
  if (vercelEnvironment === "production") {
    return true;
  }

  return approvedDriftCount > 0;
}

/**
 * Human-readable reason for skipping migrate deploy on preview/dev.
 * @param {string} vercelEnvironment
 * @returns {string}
 */
export function skipMigrateDeployMessage(vercelEnvironment) {
  return (
    `[schema] ${vercelEnvironment}: database already matches prisma/schema.prisma; ` +
    "skipping migrate deploy to avoid advisory-lock contention with overlapping " +
    "preview builds (#678)."
  );
}
