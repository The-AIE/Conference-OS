'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import { revalidatePath } from 'next/cache';
import { requireAuth } from '@/lib/auth';
import {
  createDirectoryConnection,
  resolveDirectoryConnectToken,
  type DirectoryConnectDb,
} from '@/lib/directory-connect';
import { prisma } from '@/lib/db';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

export type ConnectViaQrResult =
  | { success: true; mutual: boolean; alreadyConnected: boolean }
  | { success: false; error: string };

function asConnectDb(): DirectoryConnectDb {
  return prisma as unknown as DirectoryConnectDb;
}

export async function connectViaQrAction(input: {
  eventSlug: string;
  token: string;
}): Promise<ConnectViaQrResult> {
  const userId = await requireAuth(`/events/${input?.eventSlug ?? ''}/connect`);

  const rl = await assertPublicActionRateLimit(
    'public:connect-qr',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  const eventSlug =
    typeof input?.eventSlug === 'string' ? input.eventSlug.trim() : '';
  const token = typeof input?.token === 'string' ? input.token.trim() : '';
  if (!eventSlug || !token) {
    return { success: false, error: 'Invalid request' };
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, slug: true, features: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found' };
  }
  if (!isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG)) {
    return {
      success: false,
      error: 'Attendee directory is not enabled for this event',
    };
  }

  const viewerReg = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });
  if (!viewerReg) {
    return {
      success: false,
      error: 'You need a confirmed or checked-in registration for this event to connect.',
    };
  }

  const resolved = await resolveDirectoryConnectToken(asConnectDb(), {
    eventId: event.id,
    rawToken: token,
    viewerRegistrationId: viewerReg.id,
  });
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }

  if (resolved.ownerRegistrationId === viewerReg.id) {
    return { success: false, error: 'This is your own connect code.' };
  }

  const result = await createDirectoryConnection(asConnectDb(), {
    eventId: event.id,
    fromRegistrationId: viewerReg.id,
    toRegistrationId: resolved.ownerRegistrationId,
    source: 'qr',
  });

  if (!result.ok) {
    return { success: false, error: result.error };
  }

  revalidatePath(`/events/${event.slug}/connect/${encodeURIComponent(token)}`);
  revalidatePath(`/events/${event.slug}/me/messages`);
  return {
    success: true,
    mutual: result.mutual,
    alreadyConnected: result.alreadyConnected,
  };
}
