/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { Rating } from '@/components/rating';
import type { NpsSummary } from '@/lib/event-reviews';

export type PublicConferenceReviewCard = {
  id: string;
  rating: number;
  comment: string | null;
  attendeeName: string | null;
  isHighlighted: boolean;
};

type Props = {
  averageRating: number | null;
  count: number;
  nps: NpsSummary;
  reviews: PublicConferenceReviewCard[];
  reviewIcon: string | null | undefined;
  eventSlug: string;
};

/**
 * Public social proof for whole-conference EventReviews.
 * Callers must pass APPROVED-only data — never PENDING/REJECTED.
 */
export function ConferenceReviewsSection({
  averageRating,
  count,
  nps,
  reviews,
  reviewIcon,
  eventSlug,
}: Props) {
  if (count === 0 && reviews.length === 0) return null;

  return (
    <section
      className="bg-white py-16 border-t border-gray-100"
      aria-labelledby="conference-reviews-heading"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2
              id="conference-reviews-heading"
              className="text-3xl font-bold text-gray-900"
            >
              Conference reviews
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              Overall event ratings from attendees (moderated).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {averageRating != null ? (
              <div className="flex items-center gap-2">
                <Rating
                  value={Math.round(averageRating)}
                  icon={reviewIcon}
                  sizeClassName="h-5 w-5"
                />
                <span className="text-2xl font-bold tabular-nums text-gray-900">
                  {averageRating.toFixed(1)}
                </span>
                <span className="text-sm text-gray-500">
                  · {count} review{count === 1 ? '' : 's'}
                </span>
              </div>
            ) : null}
            {nps.nps != null && nps.total > 0 ? (
              <div className="rounded-full border border-nebula-100 bg-nebula-50 px-3 py-1 text-xs font-medium text-nebula-800">
                NPS {nps.nps > 0 ? `+${nps.nps}` : nps.nps}
                <span className="ml-1 font-normal text-nebula-600">
                  ({nps.promoterPct}% promoters)
                </span>
              </div>
            ) : null}
            <Link
              href={`/events/${eventSlug}/review`}
              className="inline-flex min-h-10 items-center justify-center rounded-full border border-nebula-200 bg-white px-4 py-2 text-sm font-semibold text-nebula-700 transition-colors hover:bg-nebula-50"
            >
              Leave a review
            </Link>
          </div>
        </div>

        {reviews.length > 0 ? (
          <div
            className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
            role="region"
            aria-label="Conference reviews"
            tabIndex={0}
          >
            <ul className="flex w-max min-w-full gap-4 px-1">
              {reviews.map((r) => (
                <li key={r.id}>
                  <article className="flex h-full w-[min(100%,20rem)] shrink-0 flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <Rating
                        value={r.rating}
                        icon={reviewIcon}
                        sizeClassName="h-3.5 w-3.5"
                      />
                      {r.isHighlighted ? (
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-600">
                          Featured
                        </span>
                      ) : null}
                    </div>
                    {r.comment ? (
                      <blockquote className="flex-1 text-sm leading-relaxed text-gray-700">
                        <p className="line-clamp-5">&ldquo;{r.comment}&rdquo;</p>
                      </blockquote>
                    ) : (
                      <p className="flex-1 text-sm text-gray-400 italic">
                        Rated {r.rating}/5
                      </p>
                    )}
                    <p className="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-500">
                      — {r.attendeeName || 'Attendee'}
                    </p>
                  </article>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-gray-500">
            Be the first to share feedback once reviews are approved.
          </p>
        )}
      </div>
    </section>
  );
}
