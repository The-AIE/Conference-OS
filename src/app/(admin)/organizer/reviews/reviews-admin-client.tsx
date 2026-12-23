'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { toast } from 'sonner';
import type { ReviewStatus } from '@prisma/client';
import { Rating } from '@/components/rating';
import {
  deleteConferenceReview,
  deleteTestimonial,
  setConferenceReviewStatus,
  setTestimonialStatus,
  toggleConferenceReviewHighlight,
  toggleTestimonialHighlight,
} from './actions';

export type AdminTestimonialRow = {
  id: string;
  authorName: string;
  authorRole: string | null;
  authorTitle: string | null;
  quote: string;
  rating: number | null;
  status: ReviewStatus;
  isHighlighted: boolean;
  createdAt: string;
  eventId: string;
  eventName: string;
  eventSlug: string;
  reviewIcon: string | null;
};

export type AdminConferenceReviewRow = {
  id: string;
  attendeeName: string | null;
  comment: string | null;
  rating: number;
  npsScore: number | null;
  status: ReviewStatus;
  isHighlighted: boolean;
  source: string;
  createdAt: string;
  eventId: string;
  eventName: string;
  eventSlug: string;
  reviewIcon: string | null;
};

type EventOption = { id: string; name: string; slug: string };

type Props = {
  rows: AdminTestimonialRow[];
  conferenceRows: AdminConferenceReviewRow[];
  events: EventOption[];
  initialFilters: {
    eventId: string;
    status: string;
    rating: string;
  };
};

const STATUS_OPTIONS: Array<ReviewStatus | 'ALL'> = [
  'ALL',
  'PENDING',
  'APPROVED',
  'REJECTED',
];

type KindTab = 'testimonials' | 'conference';
type Run = (fn: () => Promise<{ warning?: string; success?: true; committed?: true; isHighlighted?: boolean }>, ok: string, highlightKey?: string) => void;

export function ReviewsAdminClient({
  rows,
  conferenceRows,
  events,
  initialFilters,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [highlights, setHighlights] = useState<Record<string, boolean>>({});
  const [incoming, setIncoming] = useState({ rows, conferenceRows });
  if (incoming.rows !== rows || incoming.conferenceRows !== conferenceRows) {
    setIncoming({ rows, conferenceRows });
    // Retain confirmed writes across stale refreshes; release overrides once acknowledged.
    setHighlights(prev => {
      const next = { ...prev };
      for (const [kind, incoming] of [['testimonials', rows], ['conference', conferenceRows]] as const)
        for (const row of incoming)
          if (next[`${kind}:${row.id}`] === row.isHighlighted) delete next[`${kind}:${row.id}`];
      return next;
    });
  }
  const [kind, setKind] = useState<KindTab>('conference');
  const [eventId, setEventId] = useState(initialFilters.eventId);
  const [status, setStatus] = useState(initialFilters.status || 'ALL');
  const [rating, setRating] = useState(initialFilters.rating || 'ALL');

  const filteredTestimonials = useMemo(() => {
    return rows.map(row => ({ ...row, isHighlighted: highlights[`testimonials:${row.id}`] ?? row.isHighlighted })).filter((row) => {
      if (eventId && eventId !== 'ALL' && row.eventId !== eventId) return false;
      if (status && status !== 'ALL' && row.status !== status) return false;
      if (rating && rating !== 'ALL') {
        const r = Number(rating);
        if (row.rating !== r) return false;
      }
      return true;
    });
  }, [rows, highlights, eventId, status, rating]);

  const filteredConference = useMemo(() => {
    return conferenceRows.map(row => ({ ...row, isHighlighted: highlights[`conference:${row.id}`] ?? row.isHighlighted })).filter((row) => {
      if (eventId && eventId !== 'ALL' && row.eventId !== eventId) return false;
      if (status && status !== 'ALL' && row.status !== status) return false;
      if (rating && rating !== 'ALL') {
        const r = Number(rating);
        if (row.rating !== r) return false;
      }
      return true;
    });
  }, [conferenceRows, highlights, eventId, status, rating]);

  const applyFilters = () => {
    const params = new URLSearchParams();
    if (eventId && eventId !== 'ALL') params.set('eventId', eventId);
    if (status && status !== 'ALL') params.set('status', status);
    if (rating && rating !== 'ALL') params.set('rating', rating);
    const qs = params.toString();
    router.push(qs ? `/organizer/reviews?${qs}` : '/organizer/reviews');
  };

  const run: Run = (fn, ok, highlightKey) => {
    startTransition(async () => {
      try {
        const result = await fn();
        const { isHighlighted } = result;
        if (highlightKey && result.committed && isHighlighted !== undefined)
          setHighlights(prev => ({ ...prev, [highlightKey]: isHighlighted }));
        if (result.warning) toast.error(result.warning);
        else toast.success(ok);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Action failed');
      }
    });
  };

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight text-white">Reviews</h1>
        <p className="mt-2 text-sm text-gray-400">
          Master review database — moderate conference reviews and curated
          testimonials across every event.
        </p>
      </header>

      <div
        className="mb-4 flex flex-wrap gap-2"
        role="tablist"
        aria-label="Review kind"
      >
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'conference'}
          onClick={() => setKind('conference')}
          className={`rounded-md px-4 py-2 text-sm font-medium min-h-[40px] ${
            kind === 'conference'
              ? 'bg-blue-600 text-white'
              : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
          }`}
        >
          Conference reviews ({conferenceRows.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'testimonials'}
          onClick={() => setKind('testimonials')}
          className={`rounded-md px-4 py-2 text-sm font-medium min-h-[40px] ${
            kind === 'testimonials'
              ? 'bg-blue-600 text-white'
              : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
          }`}
        >
          Testimonials ({rows.length})
        </button>
      </div>

      <div className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-gray-700 bg-gray-800/60 p-4">
        <label className="flex flex-col gap-1 text-xs text-gray-400">
          Event
          <select
            value={eventId || 'ALL'}
            onChange={(e) => setEventId(e.target.value)}
            className="min-w-[12rem] rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          >
            <option value="ALL">All events</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-400">
          Status
          <select
            value={status || 'ALL'}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          >
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s === 'ALL' ? 'All statuses' : s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-400">
          Rating
          <select
            value={rating || 'ALL'}
            onChange={(e) => setRating(e.target.value)}
            className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          >
            <option value="ALL">All ratings</option>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={String(n)}>
                {n} stars
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={applyFilters}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          Apply filters
        </button>
        <p className="ml-auto self-center text-xs text-gray-500">
          {kind === 'conference'
            ? `${filteredConference.length} of ${conferenceRows.length}`
            : `${filteredTestimonials.length} of ${rows.length}`}{' '}
          reviews
        </p>
      </div>

      {kind === 'conference' ? (
        <ConferenceTable
          rows={filteredConference}
          pending={pending}
          run={run}
        />
      ) : (
        <TestimonialsTable
          rows={filteredTestimonials}
          pending={pending}
          run={run}
        />
      )}
    </div>
  );
}

function TestimonialsTable({
  rows,
  pending,
  run,
}: {
  rows: AdminTestimonialRow[];
  pending: boolean;
  run: Run;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-700">
      <table className="w-full min-w-[56rem] text-left text-sm">
        <thead className="bg-gray-800 text-xs uppercase tracking-wide text-gray-400">
          <tr>
            <th className="px-3 py-3 font-medium">Event</th>
            <th className="px-3 py-3 font-medium">Author</th>
            <th className="px-3 py-3 font-medium">Role</th>
            <th className="px-3 py-3 font-medium">Rating</th>
            <th className="px-3 py-3 font-medium">Status</th>
            <th className="px-3 py-3 font-medium">Highlighted</th>
            <th className="px-3 py-3 font-medium">Created</th>
            <th className="px-3 py-3 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-800 bg-gray-900/40">
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={8}
                className="px-3 py-10 text-center text-gray-500"
              >
                No testimonials match these filters.
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id} className="align-top text-gray-200">
                <td className="px-3 py-3">
                  <div className="font-medium text-white">{row.eventName}</div>
                  <div className="text-xs text-gray-500">{row.eventSlug}</div>
                </td>
                <td className="px-3 py-3">
                  <div className="font-medium">{row.authorName}</div>
                  {row.authorTitle ? (
                    <div className="text-xs text-gray-500">{row.authorTitle}</div>
                  ) : null}
                  <p className="mt-1 line-clamp-2 max-w-xs text-xs text-gray-400">
                    {row.quote}
                  </p>
                </td>
                <td className="px-3 py-3 text-gray-400">
                  {row.authorRole || '—'}
                </td>
                <td className="px-3 py-3">
                  {row.rating != null ? (
                    <Rating
                      value={row.rating}
                      icon={row.reviewIcon}
                      sizeClassName="h-3.5 w-3.5"
                    />
                  ) : (
                    <span className="text-gray-500">—</span>
                  )}
                </td>
                <td className="px-3 py-3">
                  <StatusBadge status={row.status} />
                </td>
                <td className="px-3 py-3">
                  {row.isHighlighted ? (
                    <span className="text-rocket-400">Yes</span>
                  ) : (
                    <span className="text-gray-500">No</span>
                  )}
                </td>
                <td className="px-3 py-3 whitespace-nowrap text-gray-400">
                  {format(new Date(row.createdAt), 'MMM d, yyyy')}
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {row.status !== 'APPROVED' && (
                      <ActionBtn
                        disabled={pending}
                        onClick={() =>
                          run(
                            () => setTestimonialStatus(row.id, 'APPROVED'),
                            'Approved'
                          )
                        }
                        label="Approve"
                      />
                    )}
                    {row.status !== 'REJECTED' && (
                      <ActionBtn
                        disabled={pending}
                        onClick={() =>
                          run(
                            () => setTestimonialStatus(row.id, 'REJECTED'),
                            'Rejected'
                          )
                        }
                        label="Reject"
                        tone="warn"
                      />
                    )}
                    <ActionBtn
                      disabled={pending}
                      onClick={() =>
                        run(
                          () => toggleTestimonialHighlight(row.id, !row.isHighlighted),
                          row.isHighlighted ? 'Unhighlighted' : 'Highlighted',
                          `testimonials:${row.id}`
                        )
                      }
                      label={row.isHighlighted ? 'Unhighlight' : 'Highlight'}
                    />
                    <ActionBtn
                      disabled={pending}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Delete review from ${row.authorName}?`
                          )
                        ) {
                          return;
                        }
                        run(() => deleteTestimonial(row.id), 'Deleted');
                      }}
                      label="Delete"
                      tone="danger"
                    />
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function ConferenceTable({
  rows,
  pending,
  run,
}: {
  rows: AdminConferenceReviewRow[];
  pending: boolean;
  run: Run;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-700">
      <table className="w-full min-w-[56rem] text-left text-sm">
        <thead className="bg-gray-800 text-xs uppercase tracking-wide text-gray-400">
          <tr>
            <th className="px-3 py-3 font-medium">Event</th>
            <th className="px-3 py-3 font-medium">Attendee</th>
            <th className="px-3 py-3 font-medium">Rating</th>
            <th className="px-3 py-3 font-medium">NPS</th>
            <th className="px-3 py-3 font-medium">Status</th>
            <th className="px-3 py-3 font-medium">Highlighted</th>
            <th className="px-3 py-3 font-medium">Created</th>
            <th className="px-3 py-3 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-800 bg-gray-900/40">
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={8}
                className="px-3 py-10 text-center text-gray-500"
              >
                No conference reviews match these filters.
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id} className="align-top text-gray-200">
                <td className="px-3 py-3">
                  <div className="font-medium text-white">{row.eventName}</div>
                  <div className="text-xs text-gray-500">{row.eventSlug}</div>
                </td>
                <td className="px-3 py-3">
                  <div className="font-medium">
                    {row.attendeeName || 'Anonymous'}
                  </div>
                  {row.comment ? (
                    <p className="mt-1 line-clamp-2 max-w-xs text-xs text-gray-400">
                      {row.comment}
                    </p>
                  ) : null}
                </td>
                <td className="px-3 py-3">
                  <Rating
                    value={row.rating}
                    icon={row.reviewIcon}
                    sizeClassName="h-3.5 w-3.5"
                  />
                </td>
                <td className="px-3 py-3 text-gray-400">
                  {row.npsScore != null ? `${row.npsScore}/10` : '—'}
                </td>
                <td className="px-3 py-3">
                  <StatusBadge status={row.status} />
                </td>
                <td className="px-3 py-3">
                  {row.isHighlighted ? (
                    <span className="text-rocket-400">Yes</span>
                  ) : (
                    <span className="text-gray-500">No</span>
                  )}
                </td>
                <td className="px-3 py-3 whitespace-nowrap text-gray-400">
                  {format(new Date(row.createdAt), 'MMM d, yyyy')}
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {row.status !== 'APPROVED' && (
                      <ActionBtn
                        disabled={pending}
                        onClick={() =>
                          run(
                            () =>
                              setConferenceReviewStatus(row.id, 'APPROVED'),
                            'Approved'
                          )
                        }
                        label="Approve"
                      />
                    )}
                    {row.status !== 'REJECTED' && (
                      <ActionBtn
                        disabled={pending}
                        onClick={() =>
                          run(
                            () =>
                              setConferenceReviewStatus(row.id, 'REJECTED'),
                            'Hidden'
                          )
                        }
                        label="Hide"
                        tone="warn"
                      />
                    )}
                    <ActionBtn
                      disabled={pending}
                      onClick={() =>
                        run(
                          () => toggleConferenceReviewHighlight(row.id, !row.isHighlighted),
                          row.isHighlighted ? 'Unhighlighted' : 'Highlighted',
                          `conference:${row.id}`
                        )
                      }
                      label={row.isHighlighted ? 'Unhighlight' : 'Highlight'}
                    />
                    <ActionBtn
                      disabled={pending}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Delete conference review from ${row.attendeeName || 'Anonymous'}?`
                          )
                        ) {
                          return;
                        }
                        run(() => deleteConferenceReview(row.id), 'Deleted');
                      }}
                      label="Delete"
                      tone="danger"
                    />
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ status }: { status: ReviewStatus }) {
  const styles: Record<ReviewStatus, string> = {
    PENDING: 'bg-yellow-500/15 text-yellow-300',
    APPROVED: 'bg-emerald-500/15 text-emerald-300',
    REJECTED: 'bg-red-500/15 text-red-300',
  };
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {status}
    </span>
  );
}

function ActionBtn({
  label,
  onClick,
  disabled,
  tone = 'default',
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'default' | 'warn' | 'danger';
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-red-700/60 text-red-300 hover:bg-red-950/40'
      : tone === 'warn'
        ? 'border-yellow-700/60 text-yellow-200 hover:bg-yellow-950/30'
        : 'border-gray-600 text-gray-200 hover:bg-gray-800';
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded border px-2 py-1 text-xs font-medium disabled:opacity-50 ${toneClass}`}
    >
      {label}
    </button>
  );
}
