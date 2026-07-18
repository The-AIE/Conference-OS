/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
