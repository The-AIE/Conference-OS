'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ApplicationStatus, ApplicationStatusFilter } from '@/lib/community-partner-application-review';
import type { DeliveryProgress } from '@/lib/community-partner-invites/dispatch';
import {
  approveCommunityApplicationAction, declineCommunityApplicationAction, retryCommunityInviteAction,
} from './actions';

export type ApplicationRow = {
  id: string;
  groupName: string;
  website: string | null;
  websiteHref: string | null;
  description: string | null;
  status: ApplicationStatus;
  createdAt: string;
  reviewedAt: string | null;
  organizers: { id: string; name: string; email: string }[];
};

const FILTERS: { value: ApplicationStatusFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'DECLINED', label: 'Declined' },
];
const STATUS_LABEL: Record<ApplicationStatus, string> = {
  PENDING: 'Pending', APPROVED: 'Approved', DECLINED: 'Declined',
};
const STATUS_CLASS: Record<ApplicationStatus, string> = {
  PENDING: 'border-amber-700 bg-amber-950/40 text-amber-200',
  APPROVED: 'border-emerald-800 bg-emerald-950/40 text-emerald-200',
  DECLINED: 'border-slate-600 bg-slate-800 text-slate-300',
};

const DELIVERY_LABEL: Record<DeliveryProgress['status'], string> = {
  waiting: 'Invitation waiting to be sent',
  sending: 'Sending invitation',
  sent: 'Invitation sent',
  accepted: 'Invitation accepted',
  failed: 'Invitation failed',
  expired: 'Invitation expired',
  revoked: 'Invitation revoked',
  covered: 'Already invited for this partner',
  attention: 'Needs checking before it can be resent',
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
}

export default function CommunityApplicationsClient(props: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  status: ApplicationStatusFilter;
  visible: boolean;
  canDecide: boolean;
  demoMode: boolean;
  applications: ApplicationRow[];
  counts: Record<ApplicationStatus, number>;
  page: number;
  pageCount: number;
  selected: ApplicationRow | null;
  selectedMissing: boolean;
  /** Community partners already in this event, for an explicit match. Empty unless deciding. */
  partners?: { eventSponsorId: string; name: string }[];
  /** Member discount codes of this event. `linkedTo` names the partner that already holds one. */
  codes?: { id: string; code: string; linkedTo: string | null }[];
  /** Invitation progress for the open approved application, one entry per invited organizer. */
  delivery?: DeliveryProgress[];
}) {
  const { eventId, eventSlug, status, applications, counts, selected } = props;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const partners = props.partners ?? [];
  const codes = (props.codes ?? []).filter(code => code.linkedTo === null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [matchKind, setMatchKind] = useState<'new' | 'existing'>('new');
  const [quota, setQuota] = useState('0');
  const [existingId, setExistingId] = useState('');
  const [codeId, setCodeId] = useState('');
  const selectedId = selected?.id ?? null;
  // Arming Decline lasts only while that application stays open. Closing it, or opening
  // another, disarms it, so reopening always needs a fresh Decline.
  const [shownId, setShownId] = useState(selectedId);
  if (shownId !== selectedId) {
    setShownId(selectedId);
    setConfirmingId(null);
    setApprovingId(null);
    setMatchKind('new');
    setQuota('0');
    setExistingId('');
    setCodeId('');
  }
  const approving = selectedId !== null && approvingId === selectedId && shownId === selectedId;
  const quotaValue = /^[0-9]{1,6}$/.test(quota.trim()) ? Number(quota.trim()) : null;
  const approvalReady = matchKind === 'new'
    ? quotaValue !== null && quotaValue <= 100_000
    : existingId !== '';
  const confirming = selectedId !== null && confirmingId === selectedId && shownId === selectedId;

  const base = `/organizer/events/${eventSlug}/community-applications`;
  const href = (next: { status?: ApplicationStatusFilter; application?: string | null; page?: number }) => {
    const params = new URLSearchParams();
    const nextStatus = next.status ?? status;
    if (nextStatus !== 'ALL') params.set('status', nextStatus);
    // A new filter starts at its first page.
    const nextPage = next.page ?? (next.status === undefined ? props.page : 1);
    if (nextPage > 1) params.set('page', String(nextPage));
    const application = next.application === undefined ? selected?.id : next.application;
    if (application) params.set('application', application);
    const query = params.toString();
    return query ? `${base}?${query}` : base;
  };
  const total = counts.PENDING + counts.APPROVED + counts.DECLINED;

  const delivery = new Map((props.delivery ?? []).map(entry => [entry.organizerId, entry]));
  const retryInvite = (application: ApplicationRow, organizer: { id: string; name: string }) => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      try {
        const result = await retryCommunityInviteAction(eventSlug, eventId, application.id, organizer.id);
        if (result.success) setMessage(`${organizer.name}: ${result.message}`);
        else setError(`${organizer.name}: ${result.error}`);
      } catch {
        setError(`${organizer.name}: The request did not finish, so the result is unknown. ` +
          'Check the status shown here before you try again.');
      }
      router.refresh();
    });
  };

  const decline = (application: ApplicationRow) => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await declineCommunityApplicationAction(eventSlug, eventId, application.id);
      // Only this application's confirmation is cleared, and the result names it, so it cannot
      // read as the outcome of whichever application is open when the request returns.
      setConfirmingId(current => (current === application.id ? null : current));
      if (result.success) {
        setMessage(`Declined ${application.groupName}. No partner was created and no invitations were sent.`);
      } else {
        setError(`${application.groupName}: ${result.error}`);
      }
      router.refresh();
    });
  };

  const approve = (application: ApplicationRow) => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof approveCommunityApplicationAction>>;
      try {
        result = await approveCommunityApplicationAction(eventSlug, eventId, application.id, matchKind === 'new'
          ? { match: 'new', quota: quotaValue ?? undefined, discountCodeId: codeId || null }
          // An existing partner keeps its own code. A code picked earlier for a new partner is not sent.
          : { match: 'existing', eventSponsorId: existingId || undefined, discountCodeId: null });
      } catch {
        // The request did not return, so the decision may or may not have been saved.
        setError(`${application.groupName}: The request did not finish, so the result is unknown. ` +
          'Check the status shown here before you try again.');
        router.refresh();
        return;
      }
      if (result.success) {
        setApprovingId(current => (current === application.id ? null : current));
        setMessage(result.createdPartner
          ? `Approved ${application.groupName}. A new partner was created. Each organizer's invitation is now being sent; open the application to see progress.`
          : `Approved ${application.groupName} and attached it to the partner you chose. Each organizer's invitation is now being sent; open the application to see progress.`);
      } else {
        setError(`${application.groupName}: ${result.error}`);
      }
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Partner applications</h1>
        <p className="mt-1 text-sm text-slate-400">
          Community groups that applied to partner with {props.eventName}. Approving creates one partner, or
          attaches the group to a partner you choose, and then starts invitation delivery to eligible organizers.
          Progress is on the application. Declining creates no partner and sends nothing to the applicants.
        </p>
      </div>

      {props.demoMode ? (
        <div className="rounded-lg border border-amber-800 bg-amber-950/40 px-4 py-3 text-sm text-amber-200" role="note">
          This event is in Demo Mode. Decisions are not saved.
        </div>
      ) : null}
      {message ? (
        <div className="rounded-lg border border-emerald-800 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200" role="status">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-red-800 bg-red-950/40 px-4 py-3 text-sm text-red-200" role="alert">
          {error}
        </div>
      ) : null}

      {!props.visible ? (
        <p className="rounded-lg border border-slate-700 bg-slate-900/50 p-4 text-sm text-slate-300">
          Applications are visible only to organizers who manage this event.
        </p>
      ) : (
        <>
          <nav aria-label="Filter applications by status" className="flex flex-wrap gap-2">
            {FILTERS.map(filter => {
              const count = filter.value === 'ALL' ? total : counts[filter.value];
              const active = filter.value === status;
              return (
                <Link
                  key={filter.value}
                  href={href({ status: filter.value, application: null })}
                  aria-current={active ? 'page' : undefined}
                  className={`rounded-lg border px-3 py-2 text-sm ${active
                    ? 'border-nebula-500 bg-nebula-600 font-semibold text-white'
                    : 'border-slate-600 text-slate-200 hover:bg-slate-800'}`}
                >
                  {filter.label} ({count})
                </Link>
              );
            })}
          </nav>

          {props.selectedMissing ? (
            <div className="rounded-lg border border-red-800 bg-red-950/40 px-4 py-3 text-sm text-red-200" role="alert">
              That application was not found in this event.
            </div>
          ) : null}

          {selected ? (
            <section aria-labelledby="application-heading" className="rounded-lg border border-slate-700 bg-slate-900/50 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="application-heading" className="text-lg font-semibold text-white">{selected.groupName}</h2>
                  <p className="mt-1 text-sm text-slate-400">Applied {formatDate(selected.createdAt)}</p>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[selected.status]}`}>
                  {STATUS_LABEL[selected.status]}
                </span>
              </div>
              <dl className="mt-4 space-y-3 text-sm">
                <div>
                  <dt className="font-medium text-slate-300">Website</dt>
                  <dd className="break-all text-slate-200">
                    {selected.websiteHref ? (
                      <a href={selected.websiteHref} target="_blank" rel="noopener noreferrer nofollow" className="underline">
                        {selected.website}
                      </a>
                    ) : selected.website ?? 'Not provided'}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-slate-300">Description</dt>
                  <dd className="whitespace-pre-wrap text-slate-200">{selected.description ?? 'Not provided'}</dd>
                </div>
                <div>
                  <dt className="font-medium text-slate-300">Proposed organizers ({selected.organizers.length})</dt>
                  <dd>
                    {selected.organizers.length === 0 ? (
                      <span className="text-slate-400">None listed</span>
                    ) : (
                      <ul className="mt-1 space-y-1 text-slate-200">
                        {selected.organizers.map(organizer => (
                          <li key={organizer.id}>
                            {organizer.name} <span className="break-all text-slate-400">({organizer.email})</span>
                            {delivery.get(organizer.id) ? (
                              <span className="ml-2 inline-flex flex-wrap items-center gap-2">
                                <span className="rounded border border-slate-600 px-1.5 py-0.5 text-xs text-slate-200">
                                  {DELIVERY_LABEL[delivery.get(organizer.id)!.status]}
                                </span>
                                {delivery.get(organizer.id)!.canRetry && props.canDecide ? (
                                  <button
                                    type="button"
                                    disabled={isPending}
                                    onClick={() => retryInvite(selected, organizer)}
                                    className="rounded border border-slate-500 px-2 py-0.5 text-xs text-slate-100 hover:bg-slate-800 disabled:opacity-50"
                                  >
                                    Retry invitation
                                  </button>
                                ) : null}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </dd>
                </div>
                {selected.reviewedAt ? (
                  <div>
                    <dt className="font-medium text-slate-300">Decided</dt>
                    <dd className="text-slate-200">{formatDate(selected.reviewedAt)}</dd>
                  </div>
                ) : null}
              </dl>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                {selected.status === 'PENDING' && props.canDecide && !approving ? (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setConfirmingId(null);
                      setApprovingId(selected.id);
                    }}
                    disabled={isPending}
                    className="rounded-lg bg-nebula-600 px-3 py-2 text-sm font-semibold text-white hover:bg-nebula-700 disabled:opacity-50"
                  >
                    Approve
                  </button>
                ) : null}
                {selected.status === 'PENDING' && props.canDecide && !approving ? (
                  confirming ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirmingId === selected.id) decline(selected);
                        }}
                        disabled={isPending}
                        className="rounded-lg bg-red-700 px-3 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                      >
                        {isPending ? 'Declining…' : 'Confirm decline'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingId(null)}
                        disabled={isPending}
                        className="rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingId(selected.id)}
                      disabled={isPending}
                      className="rounded-lg border border-red-700 px-3 py-2 text-sm text-red-200 hover:bg-red-950/40 disabled:opacity-50"
                    >
                      Decline
                    </button>
                  )
                ) : null}
                <Link href={href({ application: null })} className="rounded-lg px-3 py-2 text-sm text-slate-300 underline">
                  Close
                </Link>
              </div>
              {approving && selected.status === 'PENDING' && props.canDecide ? (
                <form
                  className="mt-4 space-y-4 rounded-lg border border-slate-700 bg-slate-950/40 p-4"
                  aria-labelledby="approve-heading"
                  onSubmit={event => {
                    event.preventDefault();
                    if (approvingId === selected.id && approvalReady) approve(selected);
                  }}
                >
                  <h3 id="approve-heading" className="text-sm font-semibold text-white">Approve {selected.groupName}</h3>
                  <fieldset className="space-y-3">
                    <legend className="text-sm font-medium text-slate-300">Partner</legend>
                    <label className="flex items-start gap-2 text-sm text-slate-200">
                      <input
                        type="radio" name="approve-match" value="new" className="mt-1"
                        checked={matchKind === 'new'} onChange={() => setMatchKind('new')}
                      />
                      <span>Create a new partner named {selected.groupName}</span>
                    </label>
                    {matchKind === 'new' ? (
                      <div className="ml-6">
                        <label htmlFor="approve-quota" className="block text-sm text-slate-300">Pass limit</label>
                        <input
                          id="approve-quota" type="number" inputMode="numeric" min={0} max={100000} step={1} required
                          value={quota} onChange={event => setQuota(event.target.value)}
                          aria-describedby="approve-quota-help"
                          className="mt-1 w-32 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
                        />
                        <p id="approve-quota-help" className="mt-1 text-xs text-slate-400">
                          Free passes this partner may give out. You can change it later under Partners.
                        </p>
                      </div>
                    ) : null}
                    <label className="flex items-start gap-2 text-sm text-slate-200">
                      <input
                        type="radio" name="approve-match" value="existing" className="mt-1"
                        checked={matchKind === 'existing'} onChange={() => setMatchKind('existing')}
                        disabled={partners.length === 0}
                      />
                      <span>
                        Attach to a partner already in this event
                        {partners.length === 0 ? <span className="text-slate-400"> (none yet)</span> : null}
                      </span>
                    </label>
                    {matchKind === 'existing' ? (
                      <div className="ml-6">
                        <label htmlFor="approve-existing" className="block text-sm text-slate-300">Existing partner</label>
                        <select
                          id="approve-existing" required value={existingId}
                          onChange={event => setExistingId(event.target.value)}
                          aria-describedby="approve-existing-help"
                          className="mt-1 w-full max-w-md rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
                        >
                          <option value="">Choose a partner</option>
                          {partners.map(partner => (
                            <option key={partner.eventSponsorId} value={partner.eventSponsorId}>{partner.name}</option>
                          ))}
                        </select>
                        <p id="approve-existing-help" className="mt-1 text-xs text-slate-400">
                          Its page, pass limit, issued passes and discount code stay as they are. The organizers
                          above are added to its contacts.
                        </p>
                      </div>
                    ) : null}
                  </fieldset>
                  {codes.length > 0 && matchKind === 'new' ? (
                    <div>
                      <label htmlFor="approve-code" className="block text-sm font-medium text-slate-300">
                        Member discount code (optional)
                      </label>
                      <select
                        id="approve-code" value={codeId} onChange={event => setCodeId(event.target.value)}
                        aria-describedby="approve-code-help"
                        className="mt-1 w-full max-w-md rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
                      >
                        <option value="">No code</option>
                        {codes.map(code => <option key={code.id} value={code.id}>{code.code}</option>)}
                      </select>
                      <p id="approve-code-help" className="mt-1 text-xs text-slate-400">
                        The partner sees this code in its portal. It is not shown on the public page unless you
                        publish it separately.
                      </p>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit" disabled={isPending || !approvalReady}
                      className="rounded-lg bg-nebula-600 px-3 py-2 text-sm font-semibold text-white hover:bg-nebula-700 disabled:opacity-50"
                    >
                      {isPending ? 'Approving…' : 'Confirm approval'}
                    </button>
                    <button
                      type="button" onClick={() => setApprovingId(null)} disabled={isPending}
                      className="rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}
              <p className="mt-2 text-xs text-slate-400">
                A decision cannot be undone here. Approving starts invitation delivery to eligible organizers once the decision is saved. Progress is on the application.
              </p>
            </section>
          ) : null}

          {applications.length === 0 ? (
            <p className="rounded-lg border border-slate-700 bg-slate-900/50 p-4 text-sm text-slate-300">
              {total === 0 ? 'No applications yet.' : 'No applications match this filter.'}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-700">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-900 text-slate-300">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Group</th>
                    <th scope="col" className="px-4 py-2 font-medium">Organizers</th>
                    <th scope="col" className="px-4 py-2 font-medium">Applied</th>
                    <th scope="col" className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {applications.map(application => (
                    <tr key={application.id} className={application.id === selected?.id ? 'bg-slate-800/60' : undefined}>
                      <td className="px-4 py-2">
                        <Link href={href({ application: application.id })} className="font-medium text-white underline">
                          {application.groupName}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-slate-300">{application.organizers.length}</td>
                      <td className="px-4 py-2 text-slate-300">{formatDate(application.createdAt)}</td>
                      <td className="px-4 py-2">
                        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[application.status]}`}>
                          {STATUS_LABEL[application.status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {props.pageCount > 1 ? (
            <nav aria-label="Application pages" className="flex items-center gap-3 text-sm">
              {props.page > 1 ? (
                <Link href={href({ page: props.page - 1, application: null })} className="rounded-lg border border-slate-600 px-3 py-2 text-slate-200 hover:bg-slate-800">
                  Newer
                </Link>
              ) : null}
              <span className="text-slate-400">Page {props.page} of {props.pageCount}</span>
              {props.page < props.pageCount ? (
                <Link href={href({ page: props.page + 1, application: null })} className="rounded-lg border border-slate-600 px-3 py-2 text-slate-200 hover:bg-slate-800">
                  Older
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
