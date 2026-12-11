'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { ReviewStatus } from '@prisma/client';
import { requireEventPermission, requireSiteAdmin } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { moderateEventReview, moderateTestimonial, revalidateFeedback } from '@/lib/feedback-moderation';
import { assertClean } from '@/lib/moderation';
import { clampRating, isReviewIconKey } from '@/lib/review-icons';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

function revalidateReviewSurfaces(eventSlug?: string | null) {
  revalidatePath('/organizer/reviews');
  if (eventSlug) {
    revalidatePath(`/events/${eventSlug}`);
    revalidatePath(`/organizer/events/${eventSlug}/settings`);
  }
}

export async function setTestimonialStatus(
  testimonialId: string,
  status: ReviewStatus
) {
  await requireSiteAdmin();
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
    throw new Error('Invalid review status');
  }
  const existing = await prisma.eventTestimonial.findFirst({ where: { id: testimonialId }, select: { eventId: true } });
  if (!existing) throw new Error('Testimonial not found');
  const result = await prisma.$transaction(tx => moderateTestimonial(tx, existing.eventId, testimonialId, { status }, null, { kind: 'organizer' }));
  revalidateFeedback(result);
  return { success: true as const };
}

export async function toggleTestimonialHighlight(testimonialId: string) {
  await requireSiteAdmin();
  const existing = await prisma.eventTestimonial.findUnique({
    where: { id: testimonialId },
    select: { eventId: true, isHighlighted: true, event: { select: { slug: true } } },
  });
  if (!existing) throw new Error('Testimonial not found');

  const result = await prisma.$transaction(tx => moderateTestimonial(tx, existing.eventId, testimonialId, { isHighlighted: !existing.isHighlighted }, null, { kind: 'organizer' }));
  revalidateFeedback(result);
  return { success: true as const, isHighlighted: !existing.isHighlighted };
}

export async function deleteTestimonial(testimonialId: string) {
  await requireSiteAdmin();
  const existing = await prisma.eventTestimonial.findUnique({
    where: { id: testimonialId },
    select: { event: { select: { slug: true } } },
  });
  if (!existing) throw new Error('Testimonial not found');

  await prisma.eventTestimonial.delete({ where: { id: testimonialId } });
  revalidateReviewSurfaces(existing.event.slug);
  return { success: true as const };
}

export type TestimonialInput = {
  authorName: string;
  authorRole?: string | null;
  authorTitle?: string | null;
  avatarUrl?: string | null;
  quote: string;
  rating?: number | null;
  mediaUrl?: string | null;
  mediaType?: string | null;
  isHighlighted?: boolean;
  status?: ReviewStatus;
  source?: string | null;
};

function normalizeTestimonialData(data: TestimonialInput) {
  const authorName = data.authorName?.trim();
  const quote = data.quote?.trim();
  if (!authorName) throw new Error('Author name is required');
  if (!quote) throw new Error('Quote is required');

  // Public marketing surface — reject disallowed language before publish.
  assertClean(authorName, { label: 'Author name', allowEmpty: false });
  assertClean(quote, { label: 'Quote', allowEmpty: false });
  if (data.authorRole?.trim()) {
    assertClean(data.authorRole.trim(), { label: 'Author role' });
  }
  if (data.authorTitle?.trim()) {
    assertClean(data.authorTitle.trim(), { label: 'Author title' });
  }

  const rating =
    data.rating == null || data.rating === ('' as unknown as number)
      ? null
      : clampRating(Number(data.rating));

  let mediaType = data.mediaType?.trim() || null;
  if (mediaType && mediaType !== 'video' && mediaType !== 'image') {
    throw new Error('Media type must be video or image');
  }

  const avatarUrl = normalizeOptionalHttpUrl(data.avatarUrl ?? null, {
    label: 'Avatar URL',
    kind: 'image',
  });
  const mediaUrl = normalizeOptionalHttpUrl(data.mediaUrl ?? null, {
    label: 'Media URL',
  });
  if (!mediaUrl) mediaType = null;

  return {
    authorName,
    authorRole: data.authorRole?.trim() || null,
    authorTitle: data.authorTitle?.trim() || null,
    avatarUrl,
    quote,
    rating,
    mediaUrl,
    mediaType,
    isHighlighted: Boolean(data.isHighlighted),
    status: data.status ?? ReviewStatus.APPROVED,
    source: data.source?.trim() || null,
  };
}

export async function createEventTestimonial(
  eventId: string,
  data: TestimonialInput
) {
  await requireEventPermission('event:manage', { eventId });
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const normalized = normalizeTestimonialData(data);
  const created = await prisma.eventTestimonial.create({
    data: { eventId: event.id, ...normalized },
  });
  revalidateReviewSurfaces(event.slug);
  return { success: true as const, id: created.id };
}

export async function updateEventTestimonial(
  testimonialId: string,
  data: TestimonialInput
) {
  await requireSiteAdmin();
  const existing = await prisma.eventTestimonial.findUnique({
    where: { id: testimonialId },
    select: { id: true, event: { select: { slug: true } } },
  });
  if (!existing) throw new Error('Testimonial not found');

  const normalized = normalizeTestimonialData(data);
  await prisma.eventTestimonial.update({
    where: { id: testimonialId },
    data: normalized,
  });
  revalidateReviewSurfaces(existing.event.slug);
  return { success: true as const };
}

export async function updateEventReviewIcon(
  eventId: string,
  reviewIcon: string
) {
  await requireEventPermission('event:manage', { eventId });
  if (!isReviewIconKey(reviewIcon)) {
    throw new Error('Invalid review icon');
  }
  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { reviewIcon },
  });
  revalidateReviewSurfaces(updated.slug);
  return { success: true as const, reviewIcon: updated.reviewIcon };
}

// ─── Whole-conference EventReview moderation (master DB) ─────

export async function setConferenceReviewStatus(
  reviewId: string,
  status: ReviewStatus
) {
  await requireSiteAdmin();
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
    throw new Error('Invalid review status');
  }
  const existing = await prisma.eventReview.findFirst({ where: { id: reviewId }, select: { eventId: true } });
  if (!existing) throw new Error('Conference review not found');
  const result = await prisma.$transaction(tx => moderateEventReview(tx, existing.eventId, reviewId, { status }, null, { kind: 'organizer' }));
  revalidateFeedback(result);
  return { success: true as const };
}

export async function toggleConferenceReviewHighlight(reviewId: string) {
  await requireSiteAdmin();
  const existing = await prisma.eventReview.findUnique({
    where: { id: reviewId },
    select: {
      eventId: true,
      isHighlighted: true,
      event: { select: { slug: true } },
    },
  });
  if (!existing) throw new Error('Conference review not found');

  const result = await prisma.$transaction(tx => moderateEventReview(tx, existing.eventId, reviewId, { isHighlighted: !existing.isHighlighted }, null, { kind: 'organizer' }));
  revalidateFeedback(result);
  return {
    success: true as const,
    isHighlighted: !existing.isHighlighted,
  };
}

export async function deleteConferenceReview(reviewId: string) {
  await requireSiteAdmin();
  const existing = await prisma.eventReview.findUnique({
    where: { id: reviewId },
    select: { event: { select: { slug: true } } },
  });
  if (!existing) throw new Error('Conference review not found');

  await prisma.eventReview.delete({ where: { id: reviewId } });
  revalidateReviewSurfaces(existing.event.slug);
  revalidatePath(`/organizer/events/${existing.event.slug}/reviews`);
  return { success: true as const };
}
