/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Expose graded security checks, permitted automatic fixes, and operator remediation alongside the
 * service-readiness bootstrap checks.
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
