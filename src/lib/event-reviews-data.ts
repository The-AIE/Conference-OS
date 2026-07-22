/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { prisma } from '@/lib/db';
import {
  sortEventReviewsForDisplay,
  summarizeEventReviews,
  type NpsSummary,
  type PublicEventReviewCard,
} from '@/lib/event-reviews';

/**
 * Load APPROVED EventReviews for public social proof + aggregate.
 * Server-only (uses prisma). Prefer highlighted in the featured strip;
 * aggregates use all APPROVED rows.
 */
export async function loadPublicEventReviewSocialProof(
  eventId: string,
  options: { featuredLimit?: number } = {}
): Promise<{
  count: number;
  averageRating: number | null;
  nps: NpsSummary;
  featured: PublicEventReviewCard[];
}> {
  const featuredLimit = options.featuredLimit ?? 6;

  const approved = await prisma.eventReview.findMany({
    where: { eventId, status: 'APPROVED' },
    select: {
      id: true,
      rating: true,
      npsScore: true,
      comment: true,
      attendeeName: true,
      isHighlighted: true,
      createdAt: true,
      status: true,
    },
    orderBy: [
      { isHighlighted: 'desc' },
      { rating: 'desc' },
      { createdAt: 'desc' },
    ],
  });

  const summary = summarizeEventReviews(
    approved.map((r) => ({
      rating: r.rating,
      npsScore: r.npsScore,
      status: 'APPROVED' as const,
    }))
  );

  const featured: PublicEventReviewCard[] = sortEventReviewsForDisplay(approved)
    .slice(0, featuredLimit)
    .map((r) => ({
      id: r.id,
      rating: r.rating,
      comment: r.comment,
      attendeeName: r.attendeeName,
      isHighlighted: r.isHighlighted,
      npsScore: r.npsScore,
      createdAt: r.createdAt,
    }));

  return {
    count: summary.count,
    averageRating: summary.averageRating,
    nps: summary.nps,
    featured,
  };
}
