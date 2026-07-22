/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { Play } from 'lucide-react';
import { PersonAvatar } from '@/components/person-avatar';
import { Rating } from '@/components/rating';
import type { TestimonialCard } from '@/lib/testimonials';

type TestimonialsSectionProps = {
  /** This event's approved testimonials. */
  local: TestimonialCard[];
  /** Cross-event highlighted social proof (other events). */
  crossEvent: TestimonialCard[];
  /** Event.reviewIcon for local cards. */
  reviewIcon: string | null | undefined;
  eventSlug: string;
};

function authorSubtitle(t: TestimonialCard): string {
  return [t.authorRole, t.authorTitle].filter(Boolean).join(' · ');
}

function TestimonialCardView({
  t,
  reviewIcon,
  showEventLink,
}: {
  t: TestimonialCard;
  reviewIcon: string | null | undefined;
  showEventLink?: boolean;
}) {
  const subtitle = authorSubtitle(t);
  const icon = reviewIcon ?? t.reviewIcon;
  const hasVideo = Boolean(t.mediaUrl && t.mediaType === 'video');

  return (
    <article className="flex h-full w-[min(100%,20rem)] shrink-0 flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-center gap-3">
        <PersonAvatar
          name={t.authorName}
          uploadedAvatarUrl={t.avatarUrl}
          className="h-11 w-11 text-sm ring-2 ring-nebula-100"
        />
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-gray-900">
            {t.authorName}
          </h3>
          {subtitle ? (
            <p className="truncate text-xs text-gray-600">{subtitle}</p>
          ) : null}
        </div>
      </div>

      {t.rating != null ? (
        <div className="mb-2">
          <Rating value={t.rating} icon={icon} sizeClassName="h-3.5 w-3.5" />
        </div>
      ) : null}

      <blockquote className="flex-1 text-sm leading-relaxed text-gray-700">
        <p className="line-clamp-5">&ldquo;{t.quote}&rdquo;</p>
      </blockquote>

      {hasVideo && t.mediaUrl ? (
        <div className="mt-3">
          <a
            href={t.mediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-nebula-200 bg-nebula-50 px-3 py-1.5 text-xs font-semibold text-nebula-700 transition-colors hover:bg-nebula-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Watch clip
          </a>
        </div>
      ) : null}

      {showEventLink && t.eventSlug && t.eventName ? (
        <p className="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-500">
          From{' '}
          <Link
            href={`/events/${t.eventSlug}`}
            className="font-medium text-nebula-600 hover:text-nebula-700"
          >
            {t.eventName}
          </Link>
        </p>
      ) : null}
    </article>
  );
}

/**
 * Event-home social proof: local approved testimonials + optional
 * "Loved across our events" cross-event strip.
 */
export function TestimonialsSection({
  local,
  crossEvent,
  reviewIcon,
  eventSlug: _eventSlug,
}: TestimonialsSectionProps) {
  const hasLocal = local.length > 0;
  const hasCross = crossEvent.length > 0;
  if (!hasLocal && !hasCross) return null;

  return (
    <>
      {hasLocal ? (
        <section
          className="bg-white py-16"
          aria-labelledby="testimonials-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2
              id="testimonials-heading"
              className="mb-10 text-3xl font-bold text-gray-900"
            >
              What people are saying
            </h2>
            <div
              className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
              role="region"
              aria-label="Testimonials"
              tabIndex={0}
            >
              <ul className="flex w-max min-w-full gap-4 px-1">
                {local.map((t) => (
                  <li key={t.id}>
                    <TestimonialCardView t={t} reviewIcon={reviewIcon} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      ) : null}

      {hasCross ? (
        <section
          className={hasLocal ? 'bg-gray-50 py-12' : 'bg-white py-16'}
          aria-labelledby="cross-event-testimonials-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2
              id="cross-event-testimonials-heading"
              className={`font-bold text-gray-900 ${
                hasLocal ? 'mb-6 text-xl' : 'mb-10 text-3xl'
              }`}
            >
              Loved across our events
            </h2>
            <div
              className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
              role="region"
              aria-label="Testimonials from other events"
              tabIndex={0}
            >
              <ul className="flex w-max min-w-full gap-4 px-1">
                {crossEvent.map((t) => (
                  <li key={t.id}>
                    <TestimonialCardView
                      t={t}
                      reviewIcon={t.reviewIcon}
                      showEventLink
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
