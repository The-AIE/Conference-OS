"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { REPORT_CATALOG } from "@/lib/reports/catalog";
import {
  REPORT_EXPORT_LIMIT,
  type ReportCategory,
} from "@/lib/reports/types";
import { Download, FileText, Loader2, Printer, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { previewReportAction, type ReportPreview } from "./report-actions";

export interface ReportLibrarySegmentOption {
  id: string;
  name: string;
}

interface ReportLibraryProps {
  slug: string;
  /** Event-scoped SavedSegments for attendee report filters (#474). */
  savedSegments?: ReportLibrarySegmentOption[];
}

const CATEGORY_ORDER: ReportCategory[] = [
  "Registration",
  "Marketing",
  "Communications",
  "Payments",
  "Operations",
  "Vendors",
  "Program",
  "Sponsors",
  "Scholarships",
  "Volunteers",
];

const REPORT_GROUPS = (() => {
  const byCategory = new Map<ReportCategory, typeof REPORT_CATALOG>();
  for (const report of REPORT_CATALOG) {
    const reports = byCategory.get(report.category) ?? [];
    reports.push(report);
    byCategory.set(report.category, reports);
  }
  return CATEGORY_ORDER.filter((category) => byCategory.has(category)).map(
    (category) => ({ category, reports: byCategory.get(category) ?? [] })
  );
})();

export default function ReportLibrary({
  slug,
  savedSegments = [],
}: ReportLibraryProps) {
  const [reportKey, setReportKey] = useState(REPORT_CATALOG[0]?.key ?? "");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const meta = REPORT_CATALOG.find((report) => report.key === reportKey);
  const segmentOptions = savedSegments.map((segment) => ({
    value: segment.id,
    label: segment.name,
  }));

  useEffect(() => {
    let cancelled = false;
    previewReportAction(slug, reportKey, undefined, filters)
      .then((response) => {
        if (cancelled) return;
        if (response.success) {
          setPreview(response.data);
        } else {
          setPreview(null);
          setError(response.error);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreview(null);
          setError("Failed to build report preview");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filters, reportKey, slug]);

  const queryParams = new URLSearchParams({ report: reportKey });
  for (const [key, value] of Object.entries(filters)) {
    if (value) queryParams.set(key, value);
  }
  const query = queryParams.toString();
  const base = `/organizer/events/${encodeURIComponent(slug)}/reports`;

  function selectReport(key: string) {
    setLoading(true);
    setError(null);
    setReportKey(key);
    setFilters({});
    setPreview(null);
  }

  function selectFilter(key: string, value: string) {
    setLoading(true);
    setError(null);
    setPreview(null);
    setFilters((current) => ({ ...current, [key]: value }));
  }

  return (
    <section className="space-y-6 rounded-lg border border-slate-700 bg-slate-800/40 p-6">
      <div className="flex items-center gap-2">
        <FileText aria-hidden="true" className="h-5 w-5 text-blue-400" />
        <div>
          <h2 className="text-lg font-semibold text-white">Report Library</h2>
          <p className="text-sm text-slate-400">
            Event-scoped operational reports with validated CSV and print
            exports.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
        <nav aria-label="Report library" className="space-y-4">
          {REPORT_GROUPS.map((group) => (
            <div key={group.category}>
              <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                {group.category}
              </p>
              <div className="space-y-1">
                {group.reports.map((report) => (
                  <button
                    aria-pressed={report.key === reportKey}
                    className={`w-full rounded px-3 py-1.5 text-left text-sm transition ${
                      report.key === reportKey
                        ? "bg-blue-600 text-white"
                        : "text-slate-300 hover:bg-slate-700"
                    }`}
                    key={report.key}
                    onClick={() => selectReport(report.key)}
                    type="button"
                  >
                    {report.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="space-y-4 lg:col-span-3">
          {meta && (
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white">{meta.label}</h3>
                <p className="text-sm text-slate-400">{meta.description}</p>
              </div>
              <div className="flex gap-2">
                <a
                  aria-label={`Download ${meta.label} as CSV`}
                  className="flex items-center gap-2 rounded bg-slate-700 px-3 py-2 text-sm text-white hover:bg-slate-600"
                  href={`${base}/export?${query}`}
                >
                  <Download aria-hidden="true" className="h-4 w-4" /> CSV
                </a>
                <a
                  aria-label={`Open printable ${meta.label}`}
                  className="flex items-center gap-2 rounded bg-slate-700 px-3 py-2 text-sm text-white hover:bg-slate-600"
                  href={`${base}/print?${query}`}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Printer aria-hidden="true" className="h-4 w-4" /> Print
                </a>
              </div>
            </div>
          )}

          {meta?.containsPersonalData && (
            <p className="flex gap-2 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
              <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              This report contains personal data. Export it only for an
              authorized event purpose and store it in an approved location.
            </p>
          )}

          {meta && meta.filters.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {meta.filters.map((filter) => {
                const id = `report-filter-${reportKey}-${filter.key}`;
                const options =
                  filter.type === "segment"
                    ? segmentOptions
                    : (filter.options ?? []);
                return (
                  <div key={filter.key}>
                    <label
                      className="mb-1 block text-xs text-slate-400"
                      htmlFor={id}
                    >
                      {filter.label}
                    </label>
                    {filter.type === "date" ? (
                      <input
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                        id={id}
                        onChange={(event) =>
                          selectFilter(filter.key, event.target.value)
                        }
                        type="date"
                        value={filters[filter.key] ?? ""}
                      />
                    ) : (
                      <select
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                        disabled={
                          filter.type === "segment" && options.length === 0
                        }
                        id={id}
                        onChange={(event) =>
                          selectFilter(filter.key, event.target.value)
                        }
                        value={
                          filters[filter.key] ?? filter.defaultValue ?? ""
                        }
                      >
                        {!filter.omitAllOption && (
                          <option value="">
                            {filter.type === "segment"
                              ? options.length === 0
                                ? "No saved segments"
                                : "All registrations"
                              : "All"}
                          </option>
                        )}
                        {options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {preview && preview.summary.length > 0 && (
            <dl className="flex flex-wrap gap-3">
              {preview.summary.map((stat) => (
                <div
                  className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2"
                  key={stat.label}
                >
                  <dt className="text-xs text-slate-500">{stat.label}</dt>
                  <dd className="text-lg font-bold text-white">{stat.value}</dd>
                </div>
              ))}
            </dl>
          )}

          <div
            aria-busy={loading}
            aria-live="polite"
            className="overflow-hidden rounded-lg border border-slate-700"
          >
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                Building report…
              </div>
            ) : error ? (
              <div className="py-10 text-center text-sm text-red-400">
                {error}
              </div>
            ) : preview ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">{preview.title}</caption>
                  <thead>
                    <tr className="border-b border-slate-700 text-slate-400">
                      {preview.columns.map((column) => (
                        <th
                          className={`whitespace-nowrap px-3 py-2 font-medium ${
                            column.numeric ? "text-right" : "text-left"
                          }`}
                          key={column.key}
                          scope="col"
                        >
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr
                        className="border-b border-slate-800"
                        key={row.__rowId}
                      >
                        {preview.columns.map((column) => (
                          <td
                            className={`whitespace-nowrap px-3 py-2 text-slate-200 ${
                              column.numeric ? "text-right" : "text-left"
                            }`}
                            key={column.key}
                          >
                            {row[column.key] ?? ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                    {preview.rows.length === 0 && (
                      <tr>
                        <td
                          className="py-8 text-center text-slate-500"
                          colSpan={preview.columns.length}
                        >
                          No rows match this report.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>

          {preview && (
            <div className="space-y-1 text-xs text-slate-500">
              <p>
                Showing {preview.rows.length.toLocaleString()} preview rows
                from {preview.rowCount.toLocaleString()}
                {preview.truncated ? "+" : ""} matching rows.
              </p>
              <p>
                CSV and print exports are capped at{" "}
                {REPORT_EXPORT_LIMIT.toLocaleString()} rows.
                {preview.truncated
                  ? " This report reached the limit; narrow the filters to retrieve the remaining records."
                  : ""}
              </p>
              {preview.note && <p>{preview.note}</p>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
