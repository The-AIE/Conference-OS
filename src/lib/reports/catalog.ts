/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Client-safe catalog of every predefined report: labels, columns, and the
 * filters the custom report writer can offer.
 *
 * Definitions are auto-discovered from `definitions/*.report.ts` by
 * `scripts/gen-report-registry.mjs` (issue #253). This module re-exports the
 * generated barrel and keeps the public helpers stable for callers.
 */

import { REPORT_CATALOG } from "./generated/catalog";
import type { ReportMeta } from "./types";

export { REPORT_CATALOG };

export function getReportMeta(key: string): ReportMeta | undefined {
  return REPORT_CATALOG.find((r) => r.key === key);
}
