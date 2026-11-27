'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { assertNotBot } from '@/lib/bot-protection';
import { prisma } from '@/lib/db';
import { assertNotDemoEventBySlug, DemoModeMutationError } from '@/lib/demo-mode-guard';
import {
  countActiveSignups,
  isNeedFull,
  parseVolunteerSignupInput,
  type VolunteerSignupInput,
} from '@/lib/volunteers-core';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { recordRecordingPhotoRelease } from '@/lib/recording-release-consent';

const log = createLogger("eventslug-volunteers-actions");

interface SignupResult {
  success: boolean;
  error?: string;
  id?: string;
}

/**
 * Public volunteer sign-up. Binds the need to the event resolved from
 * `eventSlug` so callers cannot write into another event's needs.
 */
// server-action-guard: public — /events/[eventSlug]/volunteers signup calls assertPublicActionRateLimit public:volunteer-signup and assertNotBot
export async function submitVolunteerSignup(
  eventSlug: string,
  input: VolunteerSignupInput
): Promise<SignupResult> {
  const rl = await assertPublicActionRateLimit(
    'public:volunteer-signup',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  // #960: additive bot classification, checked before any DB write (Phase 2
  // of #951 — volunteer signup was one of the three lower-stakes flows
  // deferred out of Phase 1 there).
  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  try {
    await assertNotDemoEventBySlug(eventSlug);

    const parsed = parseVolunteerSignupInput(input);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true, name: true },
    });
    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    const need = await prisma.volunteerNeed.findFirst({
      where: {
        id: parsed.value.needId,
        eventId: event.id,
        isPublished: true,
      },
      select: {
        id: true,
        eventId: true,
        slotsNeeded: true,
        title: true,
        signups: {
          where: { status: { in: ['SIGNED_UP', 'CONFIRMED'] } },
          select: { status: true },
        },
      },
    });

    if (!need) {
      return {
        success: false,
        error: 'That volunteer need is not available for sign-up.',
      };
    }

    const activeCount = countActiveSignups(need.signups);
    if (isNeedFull(activeCount, need.slotsNeeded)) {
      return {
        success: false,
        error: `"${need.title}" is already full. Please choose another need.`,
      };
    }

    // Soft de-dupe: same email still signed up or confirmed for this need.
    const existing = await prisma.volunteerSignup.findFirst({
      where: {
        needId: need.id,
        eventId: event.id,
        email: parsed.value.email,
        status: { in: ['SIGNED_UP', 'CONFIRMED'] },
      },
      select: { id: true },
    });
    if (existing) {
      return {
        success: false,
        error: 'You are already signed up for this volunteer need.',
      };
    }

    const user = await getCurrentUserOrTestIdentity();

    const signup = await prisma.volunteerSignup.create({
      data: {
        needId: need.id,
        eventId: event.id,
        name: parsed.value.name,
        email: parsed.value.email,
        phone: parsed.value.phone,
        notes: parsed.value.notes,
        clerkUserId: user?.id ?? null,
        status: 'SIGNED_UP',
      },
      select: { id: true },
    });

    // #795: evidence row for recording/photo release at commitment.
    try {
      await recordRecordingPhotoRelease(prisma, {
        eventId: event.id,
        attendeeEmail: parsed.value.email,
        clerkUserId: user?.id ?? null,
        eventName: event.name,
        surface: 'volunteer_signup',
        granted: true,
        subjectId: signup.id,
      });
    } catch (error) {
      log.error('Failed to record volunteer recording/photo release:', error);
    }

    revalidatePath(`/events/${event.slug}/volunteers`);
    revalidatePath(`/organizer/events/${event.slug}/volunteers`);

    return { success: true, id: signup.id };
  } catch (error) {
    // #1666: surface the real Demo Mode reason instead of the generic
    // fallback message below — this path already resolves rather than
    // throwing, but was masking the useful error.
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('submitVolunteerSignup failed:', error);
    return {
      success: false,
      error: 'Failed to submit sign-up. Please try again.',
    };
  }
}
