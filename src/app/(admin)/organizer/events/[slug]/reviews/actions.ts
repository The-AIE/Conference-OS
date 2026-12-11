'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { ReviewStatus } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { committedFeedbackHighlight, moderateEventReview, revalidateFeedback } from '@/lib/feedback-moderation';

const ALLOWED: ReviewStatus[] = [
  ReviewStatus.PENDING,
  ReviewStatus.APPROVED,
  ReviewStatus.REJECTED,
];

function revalidateEventReviewSurfaces(eventSlug: string) {
  revalidatePath(`/organizer/events/${eventSlug}/reviews`);
  revalidatePath(`/organizer/reviews`);
  revalidatePath(`/events/${eventSlug}`);
  revalidatePath(`/events/${eventSlug}/review`);
}

/**
 * Moderate a conference EventReview. requireEventPermission + event ownership check
 * so demo-mode viewers cannot mutate via the page shell.
 */
export async function setEventReviewStatus(
  reviewId: string,
  status: ReviewStatus,
  eventSlug: string
) {
  await requireEventPermission('event:manage', { eventSlug });
  if (!ALLOWED.includes(status)) {
    throw new Error('Invalid review status');
  }

  const existing = await prisma.eventReview.findFirst({
    where: {
      id: reviewId,
      event: { slug: eventSlug },
    },
    select: { id: true, eventId: true },
  });
  if (!existing) throw new Error('Conference review not found for this event');

  const result = await prisma.$transaction(tx => moderateEventReview(tx, existing.eventId, reviewId, { status }, null, { kind: 'organizer' }));
  revalidateFeedback(result);
  return { success: true as const };
}

export async function toggleEventReviewHighlight(
  reviewId: string,
  eventSlug: string,
  isHighlighted: boolean
) {
  isHighlighted = z.boolean().parse(isHighlighted);
  await requireEventPermission('event:manage', { eventSlug });

  const existing = await prisma.eventReview.findFirst({
    where: {
      id: reviewId,
      event: { slug: eventSlug },
    },
    select: { eventId: true },
  });
  if (!existing) throw new Error('Conference review not found for this event');

  const result = await prisma.$transaction(tx => moderateEventReview(tx, existing.eventId, reviewId, { isHighlighted }, null, { kind: 'organizer' }));
  return committedFeedbackHighlight(result);
}

export async function deleteEventReview(reviewId: string, eventSlug: string) {
  await requireEventPermission('event:manage', { eventSlug });

  const existing = await prisma.eventReview.findFirst({
    where: {
      id: reviewId,
      event: { slug: eventSlug },
    },
    select: { id: true },
  });
  if (!existing) throw new Error('Conference review not found for this event');

  await prisma.eventReview.delete({ where: { id: reviewId } });
  revalidateEventReviewSurfaces(eventSlug);
  return { success: true as const };
}
