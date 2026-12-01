'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireAuth } from '@/lib/auth';
import {
  assertNoContactLeak,
  sendPeerMessage,
  type SendPeerMessageResult,
} from '@/lib/attendee-messages';
import type { CommPreferenceDb } from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import {
  blockPeer,
  MessageSafetyError,
  reportMessage,
  type MessageSafetyDb,
  unblockPeer,
} from '@/lib/message-safety';
import type { PushSubscriptionSendDb } from '@/lib/push-subscriptions';

const log = createLogger("me-messages-actions");

type ActionResult = SendPeerMessageResult;

type SafetyActionResult =
  | { ok: true; message?: string }
  | { ok: false; error: string; code?: string };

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
      status: { in: ACTIVE_ATTENDEE_STATUSES },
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
        'No confirmed or checked-in registration found for this event under your account.' as const,
    };
  }

  return { event, registration };
}

function revalidateMessagePaths(eventSlug: string, peerRegistrationId?: string) {
  revalidatePath(`/events/${eventSlug}/me/messages`);
  if (peerRegistrationId) {
    revalidatePath(
      `/events/${eventSlug}/me/messages/${encodeURIComponent(peerRegistrationId)}`
    );
  }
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
      },
      prisma as unknown as PushSubscriptionSendDb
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
    log.error('[attendee-messages] sendAttendeeMessageAction failed:', err instanceof Error ? err.name : 'unknown');
    return {
      ok: false,
      error: 'Could not send message. Please try again.',
      code: 'unexpected',
    };
  }
}

/**
 * Block a peer: they cannot send new messages to you; PENDING inbound suppressed.
 * Block list is private to the blocker.
 */
export async function blockPeerAction(input: {
  eventSlug: string;
  peerRegistrationId: string;
}): Promise<SafetyActionResult> {
  try {
    const userId = await requireAuth(
      `/events/${input.eventSlug}/me/messages`
    );
    const resolved = await resolveMyRegistration(input.eventSlug, userId);
    if ('error' in resolved) {
      return { ok: false, error: resolved.error ?? 'Auth failed.', code: 'auth' };
    }

    const peerRegistrationId = String(input.peerRegistrationId ?? '').trim();
    if (!peerRegistrationId) {
      return { ok: false, error: 'Missing attendee.', code: 'missing_peer' };
    }

    const result = await blockPeer(prisma as unknown as MessageSafetyDb, {
      eventId: resolved.event.id,
      blockerRegistrationId: resolved.registration.id,
      blockedRegistrationId: peerRegistrationId,
      actorClerkId: userId,
    });

    revalidateMessagePaths(resolved.event.slug, peerRegistrationId);
    return {
      ok: true,
      message: result.created
        ? 'Attendee blocked. They can no longer message you.'
        : 'Attendee was already blocked.',
    };
  } catch (err) {
    if (err instanceof MessageSafetyError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[message-safety] blockPeerAction failed:', err instanceof Error ? err.name : 'unknown');
    return {
      ok: false,
      error: 'Could not block attendee. Please try again.',
      code: 'unexpected',
    };
  }
}

/** Undo a block. */
export async function unblockPeerAction(input: {
  eventSlug: string;
  peerRegistrationId: string;
}): Promise<SafetyActionResult> {
  try {
    const userId = await requireAuth(
      `/events/${input.eventSlug}/me/messages`
    );
    const resolved = await resolveMyRegistration(input.eventSlug, userId);
    if ('error' in resolved) {
      return { ok: false, error: resolved.error ?? 'Auth failed.', code: 'auth' };
    }

    const peerRegistrationId = String(input.peerRegistrationId ?? '').trim();
    if (!peerRegistrationId) {
      return { ok: false, error: 'Missing attendee.', code: 'missing_peer' };
    }

    const result = await unblockPeer(prisma as unknown as MessageSafetyDb, {
      eventId: resolved.event.id,
      blockerRegistrationId: resolved.registration.id,
      blockedRegistrationId: peerRegistrationId,
      actorClerkId: userId,
    });

    revalidateMessagePaths(resolved.event.slug, peerRegistrationId);
    return {
      ok: true,
      message: result.removed
        ? 'Attendee unblocked.'
        : 'That attendee was not blocked.',
    };
  } catch (err) {
    if (err instanceof MessageSafetyError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[message-safety] unblockPeerAction failed:', err instanceof Error ? err.name : 'unknown');
    return {
      ok: false,
      error: 'Could not unblock attendee. Please try again.',
      code: 'unexpected',
    };
  }
}

/**
 * Report a received message to the organizer moderation queue.
 */
export async function reportMessageAction(input: {
  eventSlug: string;
  messageId: string;
  reason?: string | null;
}): Promise<SafetyActionResult> {
  try {
    const userId = await requireAuth(
      `/events/${input.eventSlug}/me/messages`
    );
    const resolved = await resolveMyRegistration(input.eventSlug, userId);
    if ('error' in resolved) {
      return { ok: false, error: resolved.error ?? 'Auth failed.', code: 'auth' };
    }

    const messageId = String(input.messageId ?? '').trim();
    if (!messageId) {
      return { ok: false, error: 'Missing message.', code: 'missing_message' };
    }

    const result = await reportMessage(prisma as unknown as MessageSafetyDb, {
      eventId: resolved.event.id,
      messageId,
      reporterRegistrationId: resolved.registration.id,
      reason: input.reason,
      actorClerkId: userId,
    });

    revalidateMessagePaths(resolved.event.slug);
    return {
      ok: true,
      message: `Report submitted (${result.reportId.slice(0, 8)}…). Organizers will review it.`,
    };
  } catch (err) {
    if (err instanceof MessageSafetyError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[message-safety] reportMessageAction failed:', err instanceof Error ? err.name : 'unknown');
    return {
      ok: false,
      error: 'Could not submit report. Please try again.',
      code: 'unexpected',
    };
  }
}
