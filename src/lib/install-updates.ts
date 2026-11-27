/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pinned-install Updates panel core (#1096).
 *
 * Status + promote share the existing fail-safe model from
 * docs/runbooks/pinned-install-promotion.md:
 *
 *   - Promotion is advancing `<install>/release` to a blessed `origin/release`
 *     ancestor that is a *strict forward* of what this Production install is
 *     currently serving (marker commit + confirmed pin write).
 *   - Vercel only swaps the Production alias on READY; a failed build leaves
 *     the previous version serving.
 *   - The one-button path refuses ANY migration delta. `scripts/build.mjs`
 *     deliberately does not `prisma migrate deploy` against an install's
 *     production database, so a schema-changing pin would ship code that
 *     expects an unapplied column. Schema-changing releases stay manual.
 *
 * In-progress / failed is recovered from GitHub pin refs + Vercel
 * deployments, so navigating away and back is accurate. Concurrent
 * promotes are serialized with a short-lived DB lease.
 */

// Shared literals and the logger. Nothing here reads a port or decides a promotion.
export {
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV,
  DEFAULT_INSTALL_REPO,
  BLESSED_RELEASE_REF,
  FREEZE_LABEL,
  GITHUB_COMPARE_FILES_CAP,
  GITHUB_COMPARE_COMMITS_CAP,
  PROMOTE_LOCK_SCOPE,
  PROMOTE_LOCK_TTL_MS,
  PROMOTE_LOCK_COMMITTING_SUFFIX,
  DEPLOY_STATUS_UNKNOWN_AFTER_MS,
  SCHEMA_CHANGE_BLOCKED_REASON,
  SCHEMA_CHANGE_BLOCKED_MESSAGE,
  COMPARE_INCOMPLETE_REASON,
  NOT_PRODUCTION_REASON,
  PROJECT_MISMATCH_REASON,
  REF_MISMATCH_REASON,
  NOT_FORWARD_REASON,
  CUSTOMER_PIN_BRANCH_PATTERN,
  FLOATING_TARGET_REFS,
} from "./install-updates/constants";
// Public types for status, promotion, the GitHub and Vercel ports, and the install map.
export type {
  InstallUpdateState,
  ChangelogEntry,
  DeploySnapshot,
  InstallUpdateStatus,
  PromoteOk,
  PromoteFail,
  PromoteResult,
  PromoteActor,
  PromoteAuditEntry,
  PromoteAuditPort,
  PromoteLockPort,
  MigrationFileIndex,
  GitHubCommit,
  GitHubCompare,
  GitHubPort,
  VercelPort,
  SchemaInspectResult,
  InstallMapInstall,
  InstallMap,
  InstallIdentity,
  InstallUpdateDeps,
  PromoteBotIdentity,
  ProductionTargetCheck,
  PromoteInput,
  MigrationDeltaGate,
} from "./install-updates/types";
// Pure sha, message, skew, and same-code helpers.
export {
  isCustomerPinBranch,
  shortSha,
  formatSkewAge,
  plainCommitMessage,
  isPromoteMarkerMessage,
  blessedEquivalentSha,
} from "./install-updates/format";
// Resolve which install this process is, and whether that process may promote.
export {
  loadInstallMap,
  resolveThisInstall,
  githubTokenFromEnv,
  promoteCommitIdentityFromEnv,
  assertProductionInstallTarget,
  githubRepoFromEnv,
  isGitHubConfigured,
  isVercelConfigured,
} from "./install-updates/install-target";
// Fail-closed freeze, migration-delta, blessed-ancestor, and strict-forward answers.
export {
  inspectPromotionSql,
  evaluateFreezeIssues,
  isBlessedReleaseAncestor,
  isStrictForwardPromotion,
  evaluateMigrationDeltaGate,
} from "./install-updates/gates";
// GitHub REST adapter that reads refs and writes the pin.
export { createGithubPort } from "./install-updates/github-port";
// Vercel production-deployment snapshot adapter.
export { createVercelPort } from "./install-updates/vercel-port";
// Memory and Prisma leases that serialize one promote at a time.
export { createMemoryPromoteLock } from "./install-updates/lock";
// Memory and Prisma record of a promote attempt.
export { createMemoryPromoteAudit } from "./install-updates/audit";
// Detect an in-flight or finished promotion and confirm the pin after PATCH.
export {
  existingPromotionOutcome,
  applyPinUpdate,
} from "./install-updates/promote-outcome";
// Read-only Updates panel status for this install.
export { getInstallUpdateStatus } from "./install-updates/status";
// Fail-closed orchestration of one pin promotion.
export { promoteInstall } from "./install-updates/promote";
