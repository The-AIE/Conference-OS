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
import { Card, CardContent } from '@/components/ui/card';
import { Rating } from '@/components/rating';
import {
  computeNpsSummary,
  averageOverallRating,
  type NpsSummary,
} from '@/lib/event-reviews';
import {
  deleteEventReview,
  setEventReviewStatus,
  toggleEventReviewHighlight,
} from './actions';

type SessionReviewRow = {
  id: string;
  rating: number;
  comment: string | null;
  attendeeName: string | null;
  isHighlighted: boolean;
  status: ReviewStatus;
  createdAt: string;
  session: { id: string; title: string; speakerName: string | null };
};

type ConferenceReviewRow = {
  id: string;
  rating: number;
  npsScore: number | null;
  comment: string | null;
  attendeeName: string | null;
  isHighlighted: boolean;
  status: ReviewStatus;
  source: string;
  createdAt: string;
};

type Tab = 'session' | 'conference';
type Filter = 'all' | 'pending' | 'approved' | 'highlights';

export function ReviewsClient({
  event,
  sessionReviews: initialSessionReviews,
  conferenceReviews: initialConferenceReviews,
}: {
  event: {
    id: string;
    name: string;
    slug: string;
    reviewIcon: string | null;
  };
  sessionReviews: SessionReviewRow[];
  conferenceReviews: ConferenceReviewRow[];
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('conference');
  const [sessionReviews, setSessionReviews] = useState(initialSessionReviews);
  const [conferenceReviews, setConferenceReviews] = useState(
    initialConferenceReviews
  );
  const [isPending, startTransition] = useTransition();
  const [filter, setFilter] = useState<Filter>('all');

  const conferenceAgg = useMemo(() => {
    const ratings = conferenceReviews.map((r) => r.rating);
    const nps: NpsSummary = computeNpsSummary(
      conferenceReviews.map((r) => r.npsScore)
    );
    return {
      count: conferenceReviews.length,
      average: averageOverallRating(ratings),
      nps,
    };
  }, [conferenceReviews]);

  const filteredSession = sessionReviews.filter((r) => {
    if (filter === 'pending') return r.status === 'PENDING';
    if (filter === 'approved') return r.status === 'APPROVED';
    if (filter === 'highlights') return r.isHighlighted;
    return true;
  });

  const filteredConference = conferenceReviews.filter((r) => {
    if (filter === 'pending') return r.status === 'PENDING';
    if (filter === 'approved') return r.status === 'APPROVED';
    if (filter === 'highlights') return r.isHighlighted;
    return true;
  });

  async function setSessionStatus(
    reviewId: string,
    status: ReviewStatus
  ) {
    startTransition(async () => {
      const res = await fetch(`/api/admin/reviews/${reviewId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        setSessionReviews((prev) =>
          prev.map((r) => (r.id === reviewId ? { ...r, status } : r))
        );
      } else {
        toast.error('Failed to update session review');
      }
    });
  }

  async function toggleSessionHighlight(
    reviewId: string,
    isHighlighted: boolean
  ) {
    startTransition(async () => {
      const res = await fetch(`/api/admin/reviews/${reviewId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isHighlighted }),
      });
      if (res.ok) {
        setSessionReviews((prev) =>
          prev.map((r) =>
            r.id === reviewId ? { ...r, isHighlighted } : r
          )
        );
      } else {
        toast.error('Failed to update session review');
      }
    });
  }

  function runConference<T extends { warning?: string; success?: true; committed?: true }>(
    fn: () => Promise<T>,
    ok: string,
    onSuccess?: (result: T) => void
  ) {
    startTransition(async () => {
      try {
        const result = await fn();
        onSuccess?.(result);
        if (result.warning) toast.error(result.warning);
        else toast.success(ok);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Action failed');
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <h1 className="text-xl md:text-2xl font-bold">
          Reviews — {event.name}
        </h1>
      </div>

      {/* Top-level tabs: Conference vs Session */}
      <div
        className="flex flex-wrap gap-2 border-b border-gray-200 pb-2"
        role="tablist"
        aria-label="Review type"
      >
        {(
          [
            {
              id: 'conference' as const,
              label: 'Conference reviews',
              count: conferenceReviews.length,
            },
            {
              id: 'session' as const,
              label: 'Session reviews',
              count: sessionReviews.length,
            },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              setTab(t.id);
              setFilter('all');
            }}
            className={`px-4 py-2 text-sm font-medium rounded-t-md min-h-[40px] border-b-2 -mb-0.5 ${
              tab === t.id
                ? 'border-primary text-primary'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            {t.label}
            <span className="ml-2 text-xs opacity-70">({t.count})</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {(['all', 'pending', 'approved', 'highlights'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`px-3 py-2 text-sm font-medium rounded-md border min-h-[36px] ${
              filter === f
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-white text-black border-gray-900'
            }`}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'conference' ? (
        <div className="space-y-4">
          <ConferenceAggregateHeader
            count={conferenceAgg.count}
            average={conferenceAgg.average}
            nps={conferenceAgg.nps}
            reviewIcon={event.reviewIcon}
          />

          <div className="space-y-3">
            {filteredConference.map((review) => (
              <Card
                key={review.id}
                className={review.isHighlighted ? 'border-amber-400' : ''}
              >
                <CardContent className="p-4">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Rating
                          value={review.rating}
                          icon={event.reviewIcon}
                          sizeClassName="h-4 w-4"
                        />
                        <StatusBadge status={review.status} />
                        {review.npsScore != null && (
                          <span className="text-xs text-gray-500">
                            NPS: {review.npsScore}/10
                          </span>
                        )}
                      </div>
                      {review.comment && (
                        <p className="text-sm mt-2">{review.comment}</p>
                      )}
                      <p className="text-xs text-gray-500 mt-1">
                        — {review.attendeeName || 'Anonymous'} ·{' '}
                        {format(new Date(review.createdAt), 'MMM d, yyyy')}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() =>
                          runConference(
                            () =>
                              setEventReviewStatus(
                                review.id,
                                'APPROVED',
                                event.slug
                              ),
                            'Approved',
                            () =>
                              setConferenceReviews((prev) =>
                                prev.map((r) =>
                                  r.id === review.id
                                    ? { ...r, status: 'APPROVED' }
                                    : r
                                )
                              )
                          )
                        }
                        className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                          review.status === 'APPROVED'
                            ? 'bg-green-100 text-green-800'
                            : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {review.status === 'APPROVED' ? 'Approved' : 'Approve'}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() =>
                          runConference(
                            () =>
                              setEventReviewStatus(
                                review.id,
                                'REJECTED',
                                event.slug
                              ),
                            'Hidden from public',
                            () =>
                              setConferenceReviews((prev) =>
                                prev.map((r) =>
                                  r.id === review.id
                                    ? { ...r, status: 'REJECTED' }
                                    : r
                                )
                              )
                          )
                        }
                        className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                          review.status === 'REJECTED'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {review.status === 'REJECTED' ? 'Hidden' : 'Hide'}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() =>
                          runConference(
                            () =>
                              toggleEventReviewHighlight(
                                review.id,
                                event.slug,
                                !review.isHighlighted
                              ),
                            review.isHighlighted
                              ? 'Unhighlighted'
                              : 'Highlighted',
                            (result) =>
                              setConferenceReviews((prev) =>
                                prev.map((r) =>
                                  r.id === review.id
                                    ? {
                                        ...r,
                                        isHighlighted: result.isHighlighted,
                                      }
                                    : r
                                )
                              )
                          )
                        }
                        className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                          review.isHighlighted
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {review.isHighlighted
                          ? '\u2605 Highlight'
                          : '\u2606 Highlight'}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => {
                          if (
                            !window.confirm(
                              'Delete this conference review permanently?'
                            )
                          ) {
                            return;
                          }
                          runConference(
                            () => deleteEventReview(review.id, event.slug),
                            'Deleted',
                            () =>
                              setConferenceReviews((prev) =>
                                prev.filter((r) => r.id !== review.id)
                              )
                          );
                        }}
                        className="px-3 py-1.5 text-xs rounded min-h-[36px] bg-red-50 text-red-700"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
            {filteredConference.length === 0 && (
              <p className="text-center text-gray-400 py-8">
                No conference reviews match this filter.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">
            {sessionReviews.length} total session reviews
          </p>
          {filteredSession.map((review) => (
            <Card
              key={review.id}
              className={review.isHighlighted ? 'border-amber-400' : ''}
            >
              <CardContent className="p-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-sm">
                      {review.session.title}
                    </p>
                    {review.session.speakerName && (
                      <p className="text-xs text-gray-400">
                        {review.session.speakerName}
                      </p>
                    )}
                    <div className="mt-1">
                      <Rating
                        value={review.rating}
                        icon={event.reviewIcon}
                        sizeClassName="h-3.5 w-3.5"
                      />
                    </div>
                    {review.comment && (
                      <p className="text-sm mt-2">{review.comment}</p>
                    )}
                    <p className="text-xs text-gray-400 mt-1">
                      — {review.attendeeName || 'Anonymous'} ·{' '}
                      {format(new Date(review.createdAt), 'MMM d, yyyy')}
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setSessionStatus(
                          review.id,
                          review.status === 'APPROVED'
                            ? 'PENDING'
                            : 'APPROVED'
                        )
                      }
                      disabled={isPending}
                      className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                        review.status === 'APPROVED'
                          ? 'bg-green-100 text-green-800'
                          : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {review.status === 'APPROVED' ? 'Approved' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        toggleSessionHighlight(
                          review.id,
                          !review.isHighlighted
                        )
                      }
                      disabled={isPending}
                      className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                        review.isHighlighted
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {review.isHighlighted
                        ? '\u2605 Highlight'
                        : '\u2606 Highlight'}
                    </button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {filteredSession.length === 0 && (
            <p className="text-center text-gray-400 py-8">
              No session reviews match this filter.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ConferenceAggregateHeader({
  count,
  average,
  nps,
  reviewIcon,
}: {
  count: number;
  average: number | null;
  nps: NpsSummary;
  reviewIcon: string | null;
}) {
  return (
    <div className="rounded-lg border bg-gray-800/60 p-4 grid gap-4 sm:grid-cols-3">
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-gray-400">
          Average rating
        </p>
        <div className="mt-1 flex items-center gap-2">
          {average != null ? (
            <>
              <Rating
                value={Math.round(average)}
                icon={reviewIcon}
                sizeClassName="h-5 w-5"
              />
              <span className="text-2xl font-bold tabular-nums">
                {average.toFixed(1)}
              </span>
            </>
          ) : (
            <span className="text-sm text-gray-400">No ratings yet</span>
          )}
        </div>
        <p className="mt-1 text-xs text-gray-400">
          {count} conference review{count === 1 ? '' : 's'}
        </p>
      </div>
      <div className="sm:col-span-2">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-400">
          Net Promoter Score
        </p>
        {nps.total === 0 || nps.nps == null ? (
          <p className="mt-1 text-sm text-gray-400">
            No recommendation scores yet
          </p>
        ) : (
          <>
            <p className="mt-1 text-2xl font-bold tabular-nums">
              {nps.nps > 0 ? `+${nps.nps}` : nps.nps}
            </p>
            <p className="mt-1 text-xs text-gray-400">
              {nps.promoterPct}% promoters (9–10) · {nps.passivePct}% passives
              (7–8) · {nps.detractorPct}% detractors (0–6) · n={nps.total}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: ReviewStatus }) {
  const styles: Record<ReviewStatus, string> = {
    PENDING: 'bg-yellow-100 text-yellow-800',
    APPROVED: 'bg-green-100 text-green-800',
    REJECTED: 'bg-red-100 text-red-800',
  };
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${styles[status]}`}
    >
      {status === 'REJECTED' ? 'Hidden' : status}
    </span>
  );
}
