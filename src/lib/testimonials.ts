/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PUBLICLY_LISTED_VISIBILITY_WHERE } from "@/lib/event-access";
import { prisma } from '@/lib/db';
import type { ReviewStatus } from '@prisma/client';

/** Public-facing testimonial card shape (event home + cross-event strip). */
export type TestimonialCard = {
  id: string;
  eventId: string;
  authorName: string;
  authorRole: string | null;
  authorTitle: string | null;
  avatarUrl: string | null;
  quote: string;
  rating: number | null;
  mediaUrl: string | null;
  mediaType: string | null;
  isHighlighted: boolean;
  eventName?: string;
  eventSlug?: string;
  reviewIcon?: string | null;
};

export type TestimonialRowInput = {
  id: string;
  eventId: string;
  authorName: string;
  authorRole: string | null;
  authorTitle: string | null;
  avatarUrl: string | null;
  quote: string;
  rating: number | null;
  mediaUrl: string | null;
  mediaType: string | null;
  isHighlighted: boolean;
  status: ReviewStatus | string;
  consentedAt: Date | null;
  event?: {
    name: string;
    slug: string;
    reviewIcon?: string | null;
  } | null;
};

/**
 * Prefer highlighted, then higher rating, then newest id for stable order.
 * Pure helper for unit tests.
 */
export function sortTestimonialsForDisplay<
  T extends { isHighlighted: boolean; rating: number | null; id: string },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.isHighlighted !== b.isHighlighted) {
      return a.isHighlighted ? -1 : 1;
    }
    const ar = a.rating ?? 0;
    const br = b.rating ?? 0;
    if (ar !== br) return br - ar;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Keep only consented, APPROVED rows; optionally require isHighlighted.
 * Pure filter for unit tests.
 */
export function filterApprovedTestimonials<
  T extends {
    status: ReviewStatus | string;
    isHighlighted: boolean;
    consentedAt: Date | null;
  },
>(
  items: T[],
  options: { highlightedOnly?: boolean } = {}
): T[] {
  return items.filter((item) => {
    if (item.consentedAt === null) return false;
    if (item.status !== 'APPROVED') return false;
    if (options.highlightedOnly && !item.isHighlighted) return false;
    return true;
  });
}

/**
 * Cross-event social proof: APPROVED + highlighted, excluding an optional
 * current event so a new event still shows org-wide proof.
 */
export function selectCrossEventSocialProof<
  T extends {
    status: ReviewStatus | string;
    isHighlighted: boolean;
    eventId: string;
    rating: number | null;
    id: string;
    consentedAt: Date | null;
  },
>(
  items: T[],
  options: { excludeEventId?: string; limit?: number } = {}
): T[] {
  const { excludeEventId, limit = 8 } = options;
  const approved = filterApprovedTestimonials(items, {
    highlightedOnly: true,
  }).filter((item) =>
    excludeEventId ? item.eventId !== excludeEventId : true
  );
  return sortTestimonialsForDisplay(approved).slice(0, limit);
}

function toCard(row: TestimonialRowInput): TestimonialCard {
  return {
    id: row.id,
    eventId: row.eventId,
    authorName: row.authorName,
    authorRole: row.authorRole,
    authorTitle: row.authorTitle,
    avatarUrl: row.avatarUrl,
    quote: row.quote,
    rating: row.rating,
    mediaUrl: row.mediaUrl,
    mediaType: row.mediaType,
    isHighlighted: row.isHighlighted,
    eventName: row.event?.name,
    eventSlug: row.event?.slug,
    reviewIcon: row.event?.reviewIcon ?? null,
  };
}

/** APPROVED testimonials for one event (highlighted first). */
export async function loadEventApprovedTestimonials(
  eventId: string,
  options: { limit?: number } = {}
): Promise<TestimonialCard[]> {
  const limit = options.limit ?? 12;
  const rows = await prisma.eventTestimonial.findMany({
    where: {
      eventId,
      status: 'APPROVED',
      consentedAt: { not: null },
    },
    orderBy: [
      { isHighlighted: 'desc' },
      { rating: 'desc' },
      { createdAt: 'desc' },
    ],
    take: limit,
  });
  return sortTestimonialsForDisplay(filterApprovedTestimonials(rows)).map(
    (row) => toCard({ ...row, event: null })
  );
}

/**
 * APPROVED + isHighlighted testimonials across all events
 * (speaker-directory style cross-event social proof).
 */
export async function loadCrossEventHighlightedTestimonials(
  options: { excludeEventId?: string; limit?: number } = {}
): Promise<TestimonialCard[]> {
  const limit = options.limit ?? 8;
  const rows = await prisma.eventTestimonial.findMany({
    where: {
      status: 'APPROVED',
      isHighlighted: true,
      event: PUBLICLY_LISTED_VISIBILITY_WHERE,
      consentedAt: { not: null },
      ...(options.excludeEventId
        ? { eventId: { not: options.excludeEventId } }
        : {}),
    },
    include: {
      event: {
        select: { name: true, slug: true, reviewIcon: true },
      },
    },
    orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
    take: limit * 2,
  });
  return selectCrossEventSocialProof(rows, {
    excludeEventId: options.excludeEventId,
    limit,
  }).map(toCard);
}
