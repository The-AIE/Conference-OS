/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { getReportMeta } from "./catalog";
import { REPORT_RUNNERS } from "./registry";
import {
  applyReportFilters,
  comparableReportFilters,
  normalizeReportRequest,
  subsetReportColumns,
} from "./request";
import { boundReportRows } from "./rows";
import { ReportSegmentError } from "./runner-utils";
import { summarizeReportRows } from "./summary";
import {
  REPORT_EXPORT_LIMIT,
  type ReportRequestInput,
  type ReportResult,
} from "./types";

export interface ResolvedEvent {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  logoUrl: string | null;
  themePrimaryColor: string | null;
  themeAccentColor: string | null;
}

export interface ResolvedReport {
  event: ResolvedEvent;
  result: ReportResult;
}

export type ResolveReportResult =
  | { ok: true; value: ResolvedReport }
  | { ok: false; code: "invalid_request" | "not_found"; error: string };

/** Resolve one validated, event-scoped report without exposing raw queries. */
export async function resolveReport(
  slug: string,
  input: ReportRequestInput
): Promise<ResolveReportResult> {
  const request = normalizeReportRequest(input);
  if (!request.ok) {
    return { ok: false, code: "invalid_request", error: request.error };
  }

  const meta = getReportMeta(request.value.reportKey);
  const runner = REPORT_RUNNERS[request.value.reportKey];
  if (!meta || !runner) {
    return { ok: false, code: "invalid_request", error: "Unknown report" };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      logoUrl: true,
      themePrimaryColor: true,
      themeAccentColor: true,
    },
  });
  if (!event) {
    return { ok: false, code: "not_found", error: "Event not found" };
  }

  try {
    const materialized = await runner({
      eventId: event.id,
      timezone: event.timezone,
      filters: request.value.filters ?? {},
    });
    const filtered = applyReportFilters(
      materialized.rows,
      comparableReportFilters(meta, request.value.filters)
    );
    const bounded = boundReportRows(filtered);
    const columns = subsetReportColumns(meta.columns, request.value.columns);

    return {
      ok: true,
      value: {
        event,
        result: {
          key: meta.key,
          title: `${meta.label} — ${event.name}`,
          columns,
          rows: bounded.rows,
          rowCount: bounded.rows.length,
          truncated: materialized.truncated || bounded.truncated,
          limit: REPORT_EXPORT_LIMIT,
          summary: summarizeReportRows(meta.key, bounded.rows),
          generatedAt: new Date().toISOString(),
          note: meta.note,
        },
      },
    };
  } catch (error) {
    if (error instanceof ReportSegmentError) {
      return { ok: false, code: "invalid_request", error: error.message };
    }
    throw error;
  }
}
