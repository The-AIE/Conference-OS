"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission } from "@/lib/event-permission";
import { resolveReport } from "@/lib/reports/resolve";
import {
  REPORT_PREVIEW_LIMIT,
  type ReportColumn,
  type ReportRow,
  type ReportSummaryStat,
} from "@/lib/reports/types";

const log = createLogger("slug-reports-report-actions");

export interface ReportPreview {
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  rowCount: number;
  truncated: boolean;
  limit: number;
  summary: ReportSummaryStat[];
  note?: string;
}

export type PreviewResponse =
  | { success: true; data: ReportPreview }
  | { success: false; error: string };

/** Return a capped preview after repeating all catalog validation server-side. */
export async function previewReportAction(
  slug: string,
  reportKey: string,
  columns?: string[],
  filters?: Record<string, string>
): Promise<PreviewResponse> {
  // Same JSON denial as generateReportAction / sendReportAction in actions.ts.
  const adminId = await requireEventPermission("event:manage", { eventSlug: slug }).catch(() => null);
  if (!adminId) {
    return { success: false, error: "Unauthorized" };
  }

  try {
    const resolved = await resolveReport(slug, {
      reportKey,
      columns,
      filters,
    });
    if (!resolved.ok) {
      return {
        success: false,
        error:
          resolved.code === "invalid_request"
            ? resolved.error
            : "Report or event not found",
      };
    }

    const { result } = resolved.value;
    return {
      success: true,
      data: {
        title: result.title,
        columns: result.columns,
        rows: result.rows.slice(0, REPORT_PREVIEW_LIMIT),
        rowCount: result.rowCount,
        truncated: result.truncated,
        limit: result.limit,
        summary: result.summary,
        note: result.note,
      },
    };
  } catch (error) {
    log.error("previewReportAction failed:", error);
    return { success: false, error: "Failed to build report preview" };
  }
}
