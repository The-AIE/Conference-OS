/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { getReportMeta } from "./catalog";
import type {
  ReportColumn,
  ReportMeta,
  ReportRequestInput,
  ReportRequestResult,
  ReportRow,
} from "./types";

type SearchParamBag = Record<string, string | string[] | undefined>;

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Prisma cuid() ids are non-empty, URL-safe strings without path separators. */
function isSavedSegmentId(value: string): boolean {
  return /^[a-z][a-z0-9]{7,63}$/i.test(value);
}

/** Validate every client-controlled report selector against the catalog. */
export function normalizeReportRequest(
  input: ReportRequestInput
): ReportRequestResult {
  if (typeof input.reportKey !== "string" || !input.reportKey) {
    return { ok: false, error: "A report is required" };
  }

  const meta = getReportMeta(input.reportKey);
  if (!meta) {
    return { ok: false, error: "Unknown report" };
  }

  let columns: string[] | undefined;
  if (input.columns !== undefined) {
    if (
      !Array.isArray(input.columns) ||
      input.columns.some((column) => typeof column !== "string")
    ) {
      return { ok: false, error: "Report columns must be a list" };
    }
    const allowed = new Set(meta.columns.map((column) => column.key));
    const requested = Array.from(
      new Set(input.columns.map((column) => column.trim()).filter(Boolean))
    );
    if (requested.some((column) => !allowed.has(column))) {
      return { ok: false, error: "Report contains an unknown column" };
    }
    columns = requested.length > 0 ? requested : undefined;
  }

  if (input.filters !== undefined && !isStringRecord(input.filters)) {
    return { ok: false, error: "Report filters must be named values" };
  }

  const filters: Record<string, string> = {};
  const filterDefinitions = new Map(
    meta.filters.map((filter) => [filter.key, filter])
  );
  for (const [key, value] of Object.entries(input.filters ?? {})) {
    if (!value) continue;
    const definition = filterDefinitions.get(key);
    if (!definition) {
      return { ok: false, error: "Report contains an unknown filter" };
    }
    if (definition.type === "date") {
      if (!isIsoDate(value)) {
        return { ok: false, error: "Report contains an invalid date filter" };
      }
    } else if (definition.type === "segment") {
      // Segment ids are event-scoped; existence is resolved server-side.
      // Only shape-check here so the catalog stays allowlist-only for keys.
      if (!isSavedSegmentId(value)) {
        return { ok: false, error: "Report contains an invalid segment filter" };
      }
    } else if (!definition.options?.some((option) => option.value === value)) {
      return { ok: false, error: "Report contains an invalid filter value" };
    }
    filters[key] = value;
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    return { ok: false, error: "Report date range is invalid" };
  }

  return {
    ok: true,
    value: {
      reportKey: meta.key,
      columns,
      filters: Object.keys(filters).length > 0 ? filters : undefined,
    },
  };
}

/**
 * Filters that constrain source queries (date range, SavedSegment) and are
 * not comparable against materialised row cells.
 */
export function comparableReportFilters(
  meta: ReportMeta,
  filters: Record<string, string> = {}
): Record<string, string> {
  const comparableKeys = new Set(
    meta.filters
      .filter((filter) => filter.type !== "date" && filter.type !== "segment")
      .map((filter) => filter.key)
  );
  return Object.fromEntries(
    Object.entries(filters).filter(([key]) => comparableKeys.has(key))
  );
}

/** Normalize a page/route search-parameter bag and reject duplicates. */
export function parseReportRequest(params: SearchParamBag): ReportRequestResult {
  for (const value of Object.values(params)) {
    if (Array.isArray(value)) {
      return { ok: false, error: "Report parameters must be supplied once" };
    }
  }

  const reportKey = params.report;
  if (typeof reportKey !== "string") {
    return { ok: false, error: "A report is required" };
  }

  const meta = getReportMeta(reportKey);
  if (!meta) {
    return { ok: false, error: "Unknown report" };
  }

  const allowedKeys = new Set([
    "report",
    "cols",
    ...meta.filters.map((filter) => filter.key),
  ]);
  if (Object.keys(params).some((key) => !allowedKeys.has(key))) {
    return { ok: false, error: "Report contains an unknown parameter" };
  }

  const columns =
    typeof params.cols === "string"
      ? params.cols.split(",").map((column) => column.trim())
      : undefined;
  const filters = Object.fromEntries(
    meta.filters.flatMap((filter) => {
      const value = params[filter.key];
      return typeof value === "string" ? [[filter.key, value]] : [];
    })
  );

  return normalizeReportRequest({ reportKey, columns, filters });
}

export function applyReportFilters(
  rows: ReportRow[],
  filters: Record<string, string> = {}
): ReportRow[] {
  const active = Object.entries(filters);
  if (active.length === 0) return rows;
  return rows.filter((row) =>
    active.every(([key, value]) =>
      String(row[key] ?? "").toLowerCase() === value.toLowerCase()
    )
  );
}

export function subsetReportColumns(
  all: ReportColumn[],
  keys?: string[]
): ReportColumn[] {
  if (!keys || keys.length === 0) return all;
  const wanted = new Set(keys);
  return all.filter((column) => wanted.has(column.key));
}
