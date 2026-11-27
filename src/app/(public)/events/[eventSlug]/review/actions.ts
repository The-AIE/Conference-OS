'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { ReviewSource, ReviewStatus } from '@prisma/client';
import { requirePageActor } from '@/lib/auth';
import { tryAwardEligibleBadges } from '@/lib/badges';
import { assertNotBot } from '@/lib/bot-protection';
import { prisma } from '@/lib/db';
import { assertNotDemoEventBySlug } from '@/lib/demo-mode-guard';
import {
  planEventReviewUpsert,
  validateEventReviewInput,
  type EventReviewInput,
} from '@/lib/event-reviews';
import { tryAwardKarma } from '@/lib/karma';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

export type SubmitEventReviewResult =
  | { success: true; id: string; action: 'create' | 'update' }
  | { success: false; error: string; needsSignIn?: boolean };

/**
 * Public whole-conference review submit.
 * Fail-closed if not signed in. One review per clerkUserId per event (upsert).
 * Always lands as PENDING for moderation. source=WEB.
 *
 * The session gate is the first await. The rate limiter can touch its store
 * and BotID is an external classifier, so both run only after a signed-in
 * caller is established.
 */
export async function submitEventReview(
  eventSlug: string,
  input: EventReviewInput
): Promise<SubmitEventReviewResult> {
  const user = await requirePageActor(`/events/${eventSlug}/review`).catch(
    () => null
  );
  if (!user) {
    return {
      success: false,
      error: 'Sign in to leave a conference review.',
      needsSignIn: true,
    };
  }

  const rl = await assertPublicActionRateLimit(
    'public:event-review',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  // #960: additive bot classification, checked before any DB write.
  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  try {
    await assertNotDemoEventBySlug(eventSlug);

    const parsed = validateEventReviewInput(input);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    const existing = await prisma.eventReview.findFirst({
      where: {
        eventId: event.id,
        clerkUserId: user.id,
      },
      select: { id: true },
    });

    const plan = planEventReviewUpsert(existing);
    const displayName =
      parsed.value.attendeeName ||
      [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
      user.email ||
      null;

    if (plan.action === 'update') {
      const updated = await prisma.eventReview.update({
        where: { id: plan.id },
        data: {
          rating: parsed.value.rating,
          npsScore: parsed.value.npsScore,
          comment: parsed.value.comment,
          attendeeName: displayName,
          // Re-submit goes back to moderation after edits.
          status: ReviewStatus.PENDING,
          source: ReviewSource.WEB,
        },
      });
      revalidatePath(`/events/${event.slug}`);
      revalidatePath(`/events/${event.slug}/review`);
      revalidatePath(`/organizer/events/${event.slug}/reviews`);
      return { success: true, id: updated.id, action: 'update' };
    }

    const created = await prisma.eventReview.create({
      data: {
        eventId: event.id,
        clerkUserId: user.id,
        rating: parsed.value.rating,
        npsScore: parsed.value.npsScore,
        comment: parsed.value.comment,
        attendeeName: displayName,
        status: ReviewStatus.PENDING,
        source: ReviewSource.WEB,
      },
    });

    // Best-effort karma on first review create only (updates do not re-award).
    await tryAwardKarma(user.id, 'review_submit', {
      eventId: event.id,
      metadata: { reviewId: created.id, source: 'event_review' },
    });
    await tryAwardEligibleBadges(user.id, {
      roles: user.role ? [user.role] : [],
    });

    revalidatePath(`/events/${event.slug}`);
    revalidatePath(`/events/${event.slug}/review`);
    revalidatePath(`/organizer/events/${event.slug}/reviews`);
    return { success: true, id: created.id, action: 'create' };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to submit review';
    return { success: false, error: message };
  }
}
