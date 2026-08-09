'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  sendMediaPartnerThankYouAction,
  updateMediaPartnerApplicationStatus,
} from '@/app/(public)/events/[eventSlug]/media-partners/actions';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';

export type MediaPartnerApplicationRow = {
  id: string;
  orgName: string;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  contactName: string;
  contactEmail: string;
  status: string;
  reviewNotes: string | null;
  eventSponsorId: string | null;
  createdAt: string;
  tierName: string;
  ctaTitle: string | null;
  ctaUrl: string | null;
  ctaLabel: string | null;
};

type MediaTierSummary = {
  id: string;
  name: string;
  description: string | null;
  benefitItems: Array<{
    id: string;
    name: string;
    quantity: number | null;
  }>;
};

export default function MediaPartnersClient({
  eventId: _eventId,
  eventSlug,
  eventName,
  applications: initialApplications,
  totalCount,
  currentPage,
  totalPages,
  currentFilters,
  mediaTiers,
}: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  applications: MediaPartnerApplicationRow[];
  totalCount: number;
  currentPage: number;
  totalPages: number;
  currentFilters: { status: string; sort: string };
  mediaTiers: MediaTierSummary[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [rows, setRows] = useState(initialApplications);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [thankYouBusy, setThankYouBusy] = useState(false);

  const pushFilters = (next: { status?: string; sort?: string; page?: number }) => {
    const params = new URLSearchParams();
    const status = next.status ?? currentFilters.status;
    const sort = next.sort ?? currentFilters.sort;
    const page = next.page ?? currentPage;
    if (status && status !== 'ALL') params.set('status', status);
    if (sort && sort !== 'createdAt_desc') params.set('sort', sort);
    if (page > 1) params.set('page', String(page));
    const qs = params.toString();
    router.push(
      `/organizer/events/${eventSlug}/media-partners${qs ? `?${qs}` : ''}`
    );
  };

  const decide = (id: string, status: 'APPROVED' | 'DENIED') => {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await updateMediaPartnerApplicationStatus(
        id,
        status,
        notesById[id] ?? null
      );
      if (!result.success) {
        setError(result.error || 'Decision failed');
        return;
      }
      setRows((prev) =>
        prev.map((r) =>
          r.id === id
            ? {
                ...r,
                status,
                eventSponsorId: result.eventSponsorId ?? r.eventSponsorId,
              }
            : r
        )
      );
      setMessage(
        status === 'APPROVED'
          ? result.emailSent === false
            ? 'Approved (confirmation email failed to send).'
            : 'Approved — Sponsor and public partner page created.'
          : result.emailSent === false
            ? 'Denied (notification email failed to send).'
            : 'Denied.'
      );
      router.refresh();
    });
  };

  const sendThankYou = async () => {
    setThankYouBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await sendMediaPartnerThankYouAction(eventSlug);
      if (!result.success) {
        setError(result.error || 'Failed to send thank-you email');
        return;
      }
      // A capped send must say so. "Sent to 1000 attendees" alone reads as
      // "everyone" when there were 3000.
      setMessage(
        result.truncated
          ? `Thank-you email sent to ${result.attendeeSent ?? 0} attendees (mailing list ${result.mailingListId}). This send was capped at ${result.recipientCap} recipients out of ${result.attendeeTotal} messageable attendees, so not everyone was reached — run it again to continue.`
          : `Thank-you email sent to ${result.attendeeSent ?? 0} attendees (mailing list ${result.mailingListId}).`
      );
    } finally {
      setThankYouBusy(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Media partners</h1>
          <p className="mt-1 text-sm text-slate-400">
            Review organization applications for {eventName}. Approve creates a
            Sponsor under a MEDIA tier with a public partner page.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={`/events/${eventSlug}/media-partners/apply`}
            className="rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
            target="_blank"
            rel="noreferrer"
          >
            Public apply form
          </a>
          <button
            type="button"
            onClick={() => void sendThankYou()}
            disabled={thankYouBusy || isPending}
            className="rounded-lg bg-nebula-600 px-3 py-2 text-sm font-semibold text-white hover:bg-nebula-700 disabled:opacity-50"
          >
            {thankYouBusy ? 'Sending…' : 'Send thank-you email'}
          </button>
        </div>
      </div>

      {message ? (
        <div
          className="rounded-lg border border-emerald-800 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200"
          role="status"
        >
          {message}
        </div>
      ) : null}
      {error ? (
        <div
          className="rounded-lg border border-red-800 bg-red-950/40 px-4 py-3 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      <section className="rounded-lg border border-slate-700 bg-slate-900/50 p-4">
        <h2 className="text-sm font-semibold text-white mb-2">
          MEDIA tiers for this event
        </h2>
        <ul className="space-y-2 text-sm text-slate-300">
          {mediaTiers.map((t) => (
            <li key={t.id}>
              <span className="font-medium text-white">{t.name}</span>
              {t.benefitItems.length > 0 ? (
                <span className="text-slate-400">
                  {' '}
                  — benefits:{' '}
                  {t.benefitItems
                    .map(
                      (b) =>
                        `${b.name}${b.quantity != null ? ` (×${b.quantity})` : ''}`
                    )
                    .join(', ')}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-slate-500">
          Edit benefit quantities (comp tickets, sponsored press slots, email
          commitment) under Sponsorship levels. Fulfillment uses the existing
          benefit checklist.
        </p>
      </section>

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label
            htmlFor="mp-filter-status"
            className="mb-1 flex items-center gap-1.5 text-xs text-slate-400"
          >
            Status
            <FieldHelp
              fieldKey="media-partner.filterStatus"
              label="Status filter"
            />
          </label>
          <select
            id="mp-filter-status"
            value={currentFilters.status}
            onChange={(e) => pushFilters({ status: e.target.value, page: 1 })}
            aria-describedby={fieldHelpDescribedById('media-partner.filterStatus')}
            className="rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
          >
            <option value="ALL">All</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="APPROVED">Approved</option>
            <option value="DENIED">Denied</option>
          </select>
        </div>
        <p className="text-sm text-slate-400 pb-2">
          {totalCount} application{totalCount === 1 ? '' : 's'}
        </p>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-700">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-900 text-slate-400">
            <tr>
              <th className="px-4 py-3 font-medium">Organization</th>
              <th className="px-4 py-3 font-medium">Tier</th>
              <th className="px-4 py-3 font-medium">Contact</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-8 text-center text-slate-500"
                >
                  No applications in this view.
                </td>
              </tr>
            ) : (
              rows.map((app) => (
                <tr key={app.id} className="align-top">
                  <td className="px-4 py-3 text-white">
                    <div className="font-medium">{app.orgName}</div>
                    {app.website ? (
                      <a
                        href={app.website}
                        className="text-xs text-nebula-400 hover:underline"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Website
                      </a>
                    ) : null}
                    {app.description ? (
                      <p className="mt-1 text-xs text-slate-400 line-clamp-2">
                        {app.description}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-slate-300">{app.tierName}</td>
                  <td className="px-4 py-3 text-slate-300">
                    <div>{app.contactName}</div>
                    {/* Contact email is PII — admin-only surface, never logged */}
                    <div className="text-xs text-slate-500">{app.contactEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-200">
                      {app.status}
                    </span>
                    {app.eventSponsorId ? (
                      <a
                        href={`/events/${eventSlug}/sponsors/${app.eventSponsorId}`}
                        className="mt-1 block text-xs text-nebula-400 hover:underline"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Public page
                      </a>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 space-y-2">
                    {app.status === 'SUBMITTED' ? (
                      <>
                        <label className="block text-xs text-slate-500">
                          Review notes
                          <FieldHelp
                            fieldKey="media-partner.reviewNotes"
                            label="Review notes"
                          />
                          <textarea
                            value={notesById[app.id] ?? ''}
                            onChange={(e) =>
                              setNotesById((prev) => ({
                                ...prev,
                                [app.id]: e.target.value,
                              }))
                            }
                            rows={2}
                            aria-describedby={fieldHelpDescribedById(
                              'media-partner.reviewNotes'
                            )}
                            className="mt-1 w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 text-xs text-white"
                          />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => decide(app.id, 'APPROVED')}
                            className="rounded bg-emerald-700 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => decide(app.id, 'DENIED')}
                            className="rounded bg-red-800 px-2 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            Deny
                          </button>
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-slate-500">Decided</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 ? (
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => pushFilters({ page: currentPage - 1 })}
            className="rounded border border-slate-600 px-2 py-1 disabled:opacity-40"
          >
            Previous
          </button>
          <span>
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => pushFilters({ page: currentPage + 1 })}
            className="rounded border border-slate-600 px-2 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}
