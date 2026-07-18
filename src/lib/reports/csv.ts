/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReportResult, ReportCell } from "./types";

/**
 * Neutralize spreadsheet formulas before RFC-4180 escaping. Numeric report
 * cells stay numeric; only strings can carry a user-controlled formula.
 */
export function escapeCsvField(value: ReportCell): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const s =
    typeof value === "string" && /^[\t\r ]*[=+\-@]/.test(value)
      ? `'${raw}`
      : raw;
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Serialize a resolved report to CSV text (header row + one row per record). */
export function toCsv(result: ReportResult): string {
  const header = result.columns.map((c) => escapeCsvField(c.label));
  const rows = result.rows.map((row) =>
    result.columns.map((c) => escapeCsvField(row[c.key] ?? "")).join(",")
  );
  return `\uFEFF${[header.join(","), ...rows].join("\r\n")}`;
}

/** A filesystem-safe filename for a report download. */
export function csvFilename(reportKey: string, eventSlug: string): string {
  const safe = (value: string, fallback: string) =>
    value
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 64) || fallback;
  return `${safe(eventSlug, "event")}-${safe(reportKey, "report")}.csv`;
}
