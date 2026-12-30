'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useRef, useState, type TransitionStartFunction } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { DisclosableAttendee } from '@/lib/sponsor-consent';
import { discloseConsenteeAttendeesAction } from './actions';

type Props = {
  eventSponsorId: string;
  eventSlug: string;
  isPending: boolean;
  startTransition: TransitionStartFunction;
  setError: (message: string | null) => void;
};

// Mount only for a currently eligible sponsorship. Dropping access or
// changing sponsorship destroys both the previous results and audit summary.
export default function SponsorReportPanel({
  eventSponsorId, eventSlug, isPending, startTransition, setError,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const [disclosedAttendees, setDisclosedAttendees] = useState<
    DisclosableAttendee[] | null
  >(null);
  const [discloseMeta, setDiscloseMeta] = useState<{
    excludedCount: number;
    totalRegistrations: number;
    auditLogId: string;
  } | null>(null);

  return (
    <section ref={panel} className="mt-10 rounded-lg border border-gray-200 bg-white p-5">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
        <ShieldCheck className="h-5 w-5 text-[#0055FF]" /> Consented attendee list
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Only attendees who explicitly opted in to sponsor data sharing appear
        here. Withdrawn consent is honored immediately. Every download is
        recorded in the audit trail.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          disabled={isPending}
          onClick={() => {
            setError(null);
            setDisclosedAttendees(null);
            setDiscloseMeta(null);
            startTransition(async () => {
              const result = await discloseConsenteeAttendeesAction(eventSponsorId).catch(() => null);
              if (!panel.current) return;
              if (!result?.success) return setError('Could not load consented attendees.');
              setDisclosedAttendees(result.attendees || []);
              setDiscloseMeta({
                excludedCount: result.excludedCount ?? 0,
                totalRegistrations: result.totalRegistrations ?? 0,
                auditLogId: result.auditLogId || '',
              });
              if (result.csv) {
                const blob = new Blob([result.csv], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${eventSlug}-consented-attendees.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }
            });
          }}
          className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? 'Loading…' : 'View & download consented list'}
        </button>
      </div>
      {discloseMeta && (
        <p className="mt-3 text-xs text-gray-500">
          Showing {disclosedAttendees?.length ?? 0} consented of{' '}
          {discloseMeta.totalRegistrations} registrations (
          {discloseMeta.excludedCount} excluded without active consent). Audit
          id: {discloseMeta.auditLogId || '—'}
        </p>
      )}
      {disclosedAttendees && disclosedAttendees.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="border-b text-xs uppercase text-gray-500">
              <tr>
                <th className="py-2 pr-3">Name</th>
                <th className="py-2 pr-3">Email</th>
                <th className="py-2 pr-3">Organization</th>
                <th className="py-2">Title</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {disclosedAttendees.map((a) => (
                <tr key={a.registrationId}>
                  <td className="py-2 pr-3 font-medium text-gray-900">
                    {a.firstName} {a.lastName}
                  </td>
                  <td className="py-2 pr-3 text-gray-700">{a.email}</td>
                  <td className="py-2 pr-3 text-gray-700">
                    {a.organization || '—'}
                  </td>
                  <td className="py-2 text-gray-700">{a.jobTitle || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {disclosedAttendees && disclosedAttendees.length === 0 && (
        <p className="mt-3 text-sm text-gray-600">
          No attendees have active sponsor data-sharing consent yet.
        </p>
      )}
    </section>
  );
}
