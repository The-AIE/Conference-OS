'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { requireAuth } from '@/lib/auth';
import {
  assertNoContactLeak,
  sendPeerMessage,
  type SendPeerMessageResult,
} from '@/lib/attendee-messages';
import type { CommPreferenceDb } from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';

type ActionResult = SendPeerMessageResult;

async function resolveMyRegistration(eventSlug: string, userId: string) {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) {
    return { error: 'Event not found.' as const };
  }

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: 'CONFIRMED',
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      firstName: true,
      lastName: true,
    },
  });

  if (!registration) {
    return {
      error:
        'No confirmed registration found for this event under your account.' as const,
    };
  }

  return { event, registration };
}

/**
 * Compose + send a platform-relay peer message.
 * Never returns counterparty email/phone.
 */
export async function sendAttendeeMessageAction(input: {
  eventSlug: string;
  toRegistrationId: string;
  body: string;
  inReplyToId?: string | null;
}): Promise<ActionResult> {
  try {
    const userId = await requireAuth(
      `/events/${input.eventSlug}/me/messages`
    );
    const resolved = await resolveMyRegistration(input.eventSlug, userId);
    if ('error' in resolved) {
      return {
        ok: false,
        error: resolved.error ?? 'Could not resolve your registration.',
        code: 'auth',
      };
    }

    const { event, registration } = resolved;
    const toRegistrationId = String(input.toRegistrationId ?? '').trim();
    if (!toRegistrationId) {
      return {
        ok: false,
        error: 'Choose an attendee to message.',
        code: 'missing_recipient',
      };
    }

    const result = await sendPeerMessage(
      prisma as unknown as Parameters<typeof sendPeerMessage>[0],
      prisma as unknown as CommPreferenceDb,
      {
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        fromRegistrationId: registration.id,
        toRegistrationId,
        body: input.body,
        inReplyToId: input.inReplyToId ?? null,
      }
    );

    if (result.ok) {
      assertNoContactLeak(result);
      revalidatePath(`/events/${event.slug}/me/messages`);
      revalidatePath(
        `/events/${event.slug}/me/messages/${encodeURIComponent(toRegistrationId)}`
      );
    }

    return result;
  } catch (err) {
    console.error(
      '[attendee-messages] sendAttendeeMessageAction failed:',
      err instanceof Error ? err.name : 'unknown'
    );
    return {
      ok: false,
      error: 'Could not send message. Please try again.',
      code: 'unexpected',
    };
  }
}
