/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { REPORT_EXPORT_LIMIT, type ReportRow } from "./types";

export interface BoundedRows {
  rows: ReportRow[];
  truncated: boolean;
}

export function boundReportRows(
  rows: ReportRow[],
  limit = REPORT_EXPORT_LIMIT
): BoundedRows {
  return {
    rows: rows.slice(0, limit),
    truncated: rows.length > limit,
  };
}
