/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Expose a client-safe generated catalog of report labels, columns, and supported filters.
 * Generated barrels discover report definitions while stable helpers shield callers from registry
 * changes.
 */

import { REPORT_CATALOG } from "./generated/catalog";
import type { ReportMeta } from "./types";

export { REPORT_CATALOG };

export function getReportMeta(key: string): ReportMeta | undefined {
  return REPORT_CATALOG.find((r) => r.key === key);
}
