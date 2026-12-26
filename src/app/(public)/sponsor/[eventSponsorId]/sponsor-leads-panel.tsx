/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Display captured leads with side-by-side enrichment only after the server scopes them to this
 * EventSponsor.
 */

import Link from "next/link";
import LeadExportButton from "./lead-export-button";

export type SponsorLeadEnrichmentRow = {
  leadId: string;
  capturedAt: string;
  source: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  companyName: string | null;
  jobTitle: string | null;
  status:
    | "enriched"
    | "empty_no_email"
    | "empty_no_contact"
    | "empty_no_enrichment";
  sideBySide: Array<{
    field: string;
    label: string;
    entered: string | null;
    enriched: string | null;
  }>;
};

export type SponsorLeadsPagination = {
  page: number;
  pageSize: number;
  total: number;
  basePath: string;
};

function displayName(row: SponsorLeadEnrichmentRow): string {
  const parts = [row.firstName, row.lastName].filter(Boolean);
  if (parts.length) return parts.join(" ");
  if (row.email) return row.email;
  return "Unnamed lead";
}

function emptyStateMessage(status: SponsorLeadEnrichmentRow["status"]): string {
  switch (status) {
    case "empty_no_email":
      return "No email on this lead — enrichment unavailable.";
    case "empty_no_contact":
      return "No matching CRM contact for this email yet.";
    case "empty_no_enrichment":
      return "CRM contact found, but no enrichment has been fetched yet.";
    default:
      return "";
  }
}

export default function SponsorLeadsPanel({
  leads,
  exportSponsorId,
  pagination,
}: {
  leads: SponsorLeadEnrichmentRow[];
  exportSponsorId?: string;
  pagination?: SponsorLeadsPagination;
}) {
  const total = pagination?.total ?? leads.length;
  const page = pagination?.page ?? 1;
  const pageSize = pagination?.pageSize ?? (leads.length || 1);
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, total);
  const totalPages = Math.max(1, Math.ceil(total / pageSize) || 1);
  const hasPrev = page > 1;
  const hasNext = page < totalPages;
  const basePath = pagination?.basePath ?? "";

  return (
    <section className="mt-10 rounded-lg border border-gray-200 bg-white p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-gray-900">Captured leads</h2>
        {total > 0 ? (
          <p className="text-sm text-gray-600" data-testid="leads-showing-count">
            Showing {rangeStart}–{rangeEnd} of {total}
          </p>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-gray-600">
        Enrichment is shown only for leads your booth captured. Entered CRM
        values stay separate from enriched values — neither overwrites the other.
      </p>

      {exportSponsorId && <LeadExportButton eventSponsorId={exportSponsorId} />}

      {leads.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          No leads captured yet. Booth staff scans will appear here.
        </p>
      ) : (
        <ul className="mt-4 space-y-4">
          {leads.map((lead) => (
            <li
              key={lead.leadId}
              className="rounded-md border border-gray-100 bg-gray-50 p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="font-medium text-gray-900">{displayName(lead)}</p>
                  <p className="text-xs text-gray-500">
                    {lead.email ?? "No email"} · {lead.source} ·{" "}
                    {new Date(lead.capturedAt).toLocaleString()}
                  </p>
                </div>
              </div>

              {lead.status !== "enriched" ? (
                <p className="mt-3 text-sm text-gray-500">
                  {emptyStateMessage(lead.status)}
                </p>
              ) : (
                <dl className="mt-3 space-y-2">
                  {lead.sideBySide.map((row) => (
                    <div
                      key={row.field}
                      className="grid gap-0.5 text-sm sm:grid-cols-[7rem_1fr]"
                    >
                      <dt className="text-gray-500">{row.label}</dt>
                      <dd className="text-gray-800">
                        <span>
                          <span className="text-gray-400">entered:</span>{" "}
                          {row.entered?.trim() ? row.entered : "—"}
                        </span>
                        <span className="mx-1.5 text-gray-300" aria-hidden>
                          ·
                        </span>
                        <span>
                          <span className="text-gray-400">enriched:</span>{" "}
                          <span className="text-blue-700">
                            {row.enriched?.trim() ? row.enriched : "—"}
                          </span>
                        </span>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}

      {pagination && total > pageSize ? (
        <nav
          className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4"
          aria-label="Lead list pagination"
        >
          <p className="text-xs text-gray-500">
            Page {page} of {totalPages}
          </p>
          <div className="flex gap-2">
            {hasPrev ? (
              <Link
                href={
                  page - 1 <= 1
                    ? basePath
                    : `${basePath}?leadsPage=${page - 1}`
                }
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Previous
              </Link>
            ) : (
              <span className="rounded-md border border-gray-200 px-3 py-1.5 text-sm text-gray-400">
                Previous
              </span>
            )}
            {hasNext ? (
              <Link
                href={`${basePath}?leadsPage=${page + 1}`}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Next
              </Link>
            ) : (
              <span className="rounded-md border border-gray-200 px-3 py-1.5 text-sm text-gray-400">
                Next
              </span>
            )}
          </div>
        </nav>
      ) : null}
    </section>
  );
}
