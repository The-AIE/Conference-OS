/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared, client-safe types for the reporting engine. Nothing in this file
 * imports Prisma, so it can be pulled into both server providers and the
 * client-side report builder UI.
 */

export type ReportCategory =
  | "Registration"
  | "Marketing"
  | "Communications"
  | "Payments"
  | "Sponsors"
  | "Program"
  | "Scholarships"
  | "Volunteers"
  | "Vendors"
  | "Operations";

export interface ReportColumn {
  key: string;
  label: string;
  /** Right-align numeric/currency columns in the print view. */
  numeric?: boolean;
}

export type ReportCell = string | number | null;
export type ReportRow = { __rowId: string } & Record<string, ReportCell>;

export interface ReportSummaryStat {
  label: string;
  value: string | number;
}

/** A generic, serializable filter the custom report writer can render. */
export interface ReportFilter {
  /** Select filters match a column key; date filters are applied by runners. */
  key: string;
  label: string;
  /**
   * - `select` (default): value must match a catalog option.
   * - `date`: ISO date; applied by runners, not row cells.
   * - `segment`: SavedSegment id; options are event-scoped and filled by the
   *   library UI; existence is validated server-side against the event (#474).
   */
  type?: "select" | "date" | "segment";
  /** Discrete select options; the empty value means "no filter". */
  options?: { value: string; label: string }[];
  /** Value represented when the caller has not submitted this filter yet. */
  defaultValue?: string;
  /** Hide the generic empty-value "All" choice when it has no real meaning. */
  omitAllOption?: boolean;
}

/** Client-safe description of a report (no data, no DB access). */
export interface ReportMeta {
  key: string;
  label: string;
  description: string;
  category: ReportCategory;
  columns: ReportColumn[];
  filters: ReportFilter[];
  /** Optional caveat shown in the UI + on exports. */
  note?: string;
  /** Warn organizers before exposing attendee or partner contact data. */
  containsPersonalData?: boolean;
}

/** The materialized result of running a report. */
export interface ReportResult {
  key: string;
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Rows materialized after validated filters, capped at `limit`. */
  rowCount: number;
  /** True when additional matching source rows may exist beyond `limit`. */
  truncated: boolean;
  limit: number;
  summary: ReportSummaryStat[];
  generatedAt: string;
  note?: string;
}

/** Normalized request parsed from query params or a builder config. */
export interface ReportRequest {
  reportKey: string;
  /** Column-key subset (custom writer); empty/undefined = all columns. */
  columns?: string[];
  /** Filter key -> selected value. */
  filters?: Record<string, string>;
}

export interface ReportRequestInput {
  reportKey: unknown;
  columns?: unknown;
  filters?: unknown;
}

export type ReportRequestResult =
  | { ok: true; value: ReportRequest }
  | { ok: false; error: string };

export const REPORT_PREVIEW_LIMIT = 50;
export const REPORT_EXPORT_LIMIT = 5_000;
