/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Site hardening public API (issue #667).
 *
 * Security counterpart to `npm run bootstrap` (services doctor):
 * this module answers "is this install secure?" with graded checks,
 * optional self-owned auto-fixes, and operator remediation.
 */

export {
  HARDENING_CHECKS,
  REQUIRED_SECURITY_HEADER_KEYS,
  getHardeningCheck,
  withDatabaseUrlTls,
} from "./checks";
export {
  formatHardeningReportJson,
  formatHardeningReportText,
} from "./format";
export {
  assertHardeningPass,
  assertHardeningReport,
  runHardeningPass,
} from "./runner";
export type {
  HardeningCheckDefinition,
  HardeningCheckResult,
  HardeningContext,
  HardeningEnv,
  HardeningFixLog,
  HardeningRemediation,
  HardeningReport,
  HardeningSeverity,
  HardeningStatus,
  RunHardeningOptions,
} from "./types";
