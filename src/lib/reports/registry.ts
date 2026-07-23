/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only report runners, auto-discovered from `definitions/*.runner.ts`
 * by `scripts/gen-report-registry.mjs` (issue #253). Public types and the
 * REPORT_RUNNERS map stay stable for resolve.ts and other callers.
 */

export type {
  ReportRunner,
  RunnerContext,
  RunnerResult,
} from "./runner-types";
// Back-compat alias used by older call sites / mental model.
export type { ReportRunner as Runner } from "./runner-types";

export { REPORT_RUNNERS } from "./generated/runners";
