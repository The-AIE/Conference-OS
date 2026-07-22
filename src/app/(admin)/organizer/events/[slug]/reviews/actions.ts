'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { ReviewStatus } from '@prisma/client';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';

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
 * Moderate a conference EventReview. requireAdmin + event ownership check
 * so demo-mode viewers cannot mutate via the page shell.
 */
export async function setEventReviewStatus(
  reviewId: string,
  status: ReviewStatus,
  eventSlug: string
) {
  await requireAdmin();
  if (!ALLOWED.includes(status)) {
    throw new Error('Invalid review status');
  }

  const existing = await prisma.eventReview.findFirst({
    where: {
      id: reviewId,
      event: { slug: eventSlug },
    },
    select: { id: true },
  });
  if (!existing) throw new Error('Conference review not found for this event');

  await prisma.eventReview.update({
    where: { id: reviewId },
    data: { status },
  });
  revalidateEventReviewSurfaces(eventSlug);
  return { success: true as const };
}

export async function toggleEventReviewHighlight(
  reviewId: string,
  eventSlug: string
) {
  await requireAdmin();

  const existing = await prisma.eventReview.findFirst({
    where: {
      id: reviewId,
      event: { slug: eventSlug },
    },
    select: { id: true, isHighlighted: true },
  });
  if (!existing) throw new Error('Conference review not found for this event');

  const next = !existing.isHighlighted;
  await prisma.eventReview.update({
    where: { id: reviewId },
    data: { isHighlighted: next },
  });
  revalidateEventReviewSurfaces(eventSlug);
  return { success: true as const, isHighlighted: next };
}

export async function deleteEventReview(reviewId: string, eventSlug: string) {
  await requireAdmin();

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
