/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Play } from 'lucide-react';
import { PersonAvatar } from '@/components/person-avatar';
import { Rating } from '@/components/rating';
import type { TestimonialCard } from '@/lib/testimonials';

export type TestimonialScrollerProps = {
  /** Highlighted / curated EventTestimonial rows (caller filters). */
  items: TestimonialCard[];
  /** Event.reviewIcon for rating glyphs. */
  reviewIcon?: string | null;
  /** Section heading. */
  heading?: string;
  /** Optional subcopy under the heading. */
  description?: string | null;
  className?: string;
};

function authorSubtitle(t: TestimonialCard): string {
  return [t.authorRole, t.authorTitle].filter(Boolean).join(' · ');
}

/**
 * Pure filter used by the page builder reviews section and unit tests.
 * Keeps only highlighted cards (isHighlighted === true). Status is the
 * caller's responsibility (public loaders already require APPROVED).
 */
export function filterHighlightedTestimonials<
  T extends { isHighlighted: boolean },
>(items: readonly T[]): T[] {
  return items.filter((item) => item.isHighlighted);
}

function ScrollerCard({
  t,
  reviewIcon,
}: {
  t: TestimonialCard;
  reviewIcon?: string | null;
}) {
  const subtitle = authorSubtitle(t);
  const icon = reviewIcon ?? t.reviewIcon;
  const hasVideo = Boolean(t.mediaUrl && t.mediaType === 'video');
  const hasImage = Boolean(t.mediaUrl && t.mediaType === 'image');

  return (
    <article
      className="flex h-full w-[min(100%,20rem)] shrink-0 flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
      data-testid="testimonial-scroller-card"
    >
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

      {hasImage && t.mediaUrl ? (
        <div className="mt-3 overflow-hidden rounded-lg border border-gray-100">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={t.mediaUrl}
            alt=""
            className="h-28 w-full object-cover"
          />
        </div>
      ) : null}
    </article>
  );
}

/**
 * Horizontal scroller for highlighted EventTestimonial rows (#917).
 * Distinct from SessionReview (per-talk feedback) and from the always-on
 * TestimonialsSection cross-event strip.
 *
 * Returns null when there is nothing to show so the page-builder no-data
 * path stays empty rather than rendering a blank band.
 */
export function TestimonialScroller({
  items,
  reviewIcon,
  heading = 'What people are saying',
  description = null,
  className = '',
}: TestimonialScrollerProps) {
  const highlighted = filterHighlightedTestimonials(items);
  if (highlighted.length === 0) return null;

  return (
    <section
      className={`bg-white py-16 ${className}`.trim()}
      aria-labelledby="testimonial-scroller-heading"
      data-testid="testimonial-scroller"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="testimonial-scroller-heading"
          className="mb-3 text-3xl font-bold text-gray-900"
        >
          {heading}
        </h2>
        {description ? (
          <p className="mb-10 max-w-2xl text-sm text-gray-600">{description}</p>
        ) : (
          <div className="mb-10" />
        )}
        <div
          className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
          role="region"
          aria-label={heading}
          tabIndex={0}
        >
          <ul className="flex w-max min-w-full gap-4 px-1">
            {highlighted.map((t) => (
              <li key={t.id}>
                <ScrollerCard t={t} reviewIcon={reviewIcon} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
