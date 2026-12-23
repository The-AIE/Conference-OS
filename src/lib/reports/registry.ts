/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

/**
 * Register server-only report runners generated from definitions/*.runner.ts while keeping public
 * report types and the runner map stable.
 */

export type {
  ReportRunner,
  RunnerContext,
  RunnerResult,
} from "./runner-types";
// Back-compat alias used by older call sites / mental model.
export type { ReportRunner as Runner } from "./runner-types";

export { REPORT_RUNNERS } from "./generated/runners";
