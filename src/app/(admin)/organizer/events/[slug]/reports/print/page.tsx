/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdminOrDemoEvent } from "@/lib/auth";
import { parseReportRequest } from "@/lib/reports/request";
import { resolveReport } from "@/lib/reports/resolve";
import { notFound } from "next/navigation";
import PrintReportButton from "./print-report-button";

export const dynamic = "force-dynamic";

interface PrintPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ReportPrintPage({
  params,
  searchParams,
}: PrintPageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);
  const parsed = parseReportRequest(query);
  if (!parsed.ok) notFound();

  const resolved = await resolveReport(slug, parsed.value);
  if (!resolved.ok) notFound();

  const { event, result } = resolved.value;
  const generated = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: event.timezone,
  }).format(new Date(result.generatedAt));

  return (
    <section className="absolute left-0 top-0 z-[100] min-h-screen w-full bg-white p-8 text-slate-950 print:p-0">
      <div className="mx-auto max-w-[1400px]">
        <div className="mb-6 flex items-start justify-between gap-4 print:mb-4">
          <div>
            <h1 className="text-2xl font-bold">{result.title}</h1>
            <p className="mt-1 text-sm text-slate-600">
              Generated {generated} ({event.timezone}) · {result.rowCount} rows
            </p>
          </div>
          <PrintReportButton />
        </div>

        {result.truncated && (
          <p className="mb-4 rounded border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
            This report reached the {result.limit.toLocaleString()}-row export
            limit. Narrow the filters to print the remaining records.
          </p>
        )}

        {result.summary.length > 0 && (
          <dl className="mb-6 flex flex-wrap gap-3">
            {result.summary.map((stat) => (
              <div
                className="min-w-36 rounded-lg border border-slate-300 px-4 py-2"
                key={stat.label}
              >
                <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  {stat.label}
                </dt>
                <dd className="text-xl font-bold">{stat.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-xs">
            <caption className="sr-only">{result.title}</caption>
            <thead>
              <tr>
                {result.columns.map((column) => (
                  <th
                    className={`border border-slate-300 bg-slate-100 px-2 py-1.5 font-semibold ${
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
              {result.rows.map((row) => (
                <tr className="break-inside-avoid" key={row.__rowId}>
                  {result.columns.map((column) => (
                    <td
                      className={`border border-slate-300 px-2 py-1.5 align-top ${
                        column.numeric ? "text-right" : "text-left"
                      }`}
                      key={column.key}
                    >
                      {row[column.key] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {result.note && (
          <p className="mt-4 text-xs leading-relaxed text-slate-600">
            {result.note}
          </p>
        )}
      </div>
    </section>
  );
}
