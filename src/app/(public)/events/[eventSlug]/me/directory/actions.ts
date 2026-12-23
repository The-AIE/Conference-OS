'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import { revalidatePath } from 'next/cache';
import { requireAuth } from '@/lib/auth';
import {
  getOrCreateDisplayableConnectToken,
  type DirectoryConnectDb,
} from '@/lib/directory-connect';
import {
  isDirectoryContactPolicy,
  isDirectoryFieldKey,
  upsertDirectoryProfile,
  type DirectoryContactPolicy,
  type DirectoryFieldKey,
  type DirectoryFieldVisibility,
  type DirectoryProfileDb,
} from '@/lib/directory-profile';
import { prisma } from '@/lib/db';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { qrCodeSvg } from '@/lib/qr-svg';

export type SaveDirectoryProfileResult =
  | { success: true }
  | { success: false; error: string };

export type SaveDirectoryProfileInput = {
  eventSlug: string;
  visible: boolean;
  fieldVisibility: Partial<Record<DirectoryFieldKey, boolean>>;
  contactPolicy: DirectoryContactPolicy;
  bio: string | null;
  interests: string[];
  photoUrl: string | null;
  xHandle: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  githubUrl: string | null;
};

function asDirectoryDb(): DirectoryProfileDb {
  return prisma as unknown as DirectoryProfileDb;
}

export async function saveDirectoryProfileAction(
  input: SaveDirectoryProfileInput
): Promise<SaveDirectoryProfileResult> {
  if (!input || typeof input !== 'object') {
    return { success: false, error: 'Invalid request' };
  }
  const eventSlug =
    typeof input.eventSlug === 'string' ? input.eventSlug.trim() : '';
  if (!eventSlug) {
    return { success: false, error: 'Missing event' };
  }

  const userId = await requireAuth();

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

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    select: {
      id: true,
      eventId: true,
      firstName: true,
      lastName: true,
      organization: true,
      jobTitle: true,
      avatarUrl: true,
      xHandle: true,
      linkedinUrl: true,
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!registration) {
    return { success: false, error: 'No confirmed or checked-in registration for this event' };
  }

  if (typeof input.visible !== 'boolean') {
    return { success: false, error: 'visible must be a boolean' };
  }
  if (!isDirectoryContactPolicy(input.contactPolicy)) {
    return { success: false, error: 'Invalid contact policy' };
  }

  const fieldVisibility: Partial<DirectoryFieldVisibility> = {};
  if (
    input.fieldVisibility &&
    typeof input.fieldVisibility === 'object' &&
    !Array.isArray(input.fieldVisibility)
  ) {
    for (const [key, value] of Object.entries(input.fieldVisibility)) {
      if (isDirectoryFieldKey(key) && typeof value === 'boolean') {
        fieldVisibility[key] = value;
      }
    }
  }

  const result = await upsertDirectoryProfile(
    registration,
    {
      visible: input.visible,
      fieldVisibility,
      contactPolicy: input.contactPolicy,
      bio: input.bio,
      interests: Array.isArray(input.interests) ? input.interests : [],
      photoUrl: input.photoUrl,
      xHandle: input.xHandle,
      linkedinUrl: input.linkedinUrl,
      websiteUrl: input.websiteUrl,
      githubUrl: input.githubUrl,
    },
    asDirectoryDb()
  );

  if (!result.ok) {
    return { success: false, error: result.error };
  }

  revalidatePath(`/events/${event.slug}/me/directory`);
  revalidatePath(`/events/${event.slug}/me`);
  return { success: true };
}

export type RegenerateConnectQrResult =
  | { success: true; connectUrl: string; qrSvg: string }
  | { success: false; error: string };

export async function regenerateConnectQrAction(input: {
  eventSlug: string;
}): Promise<RegenerateConnectQrResult> {
  const eventSlug =
    typeof input?.eventSlug === 'string' ? input.eventSlug.trim() : '';
  if (!eventSlug) {
    return { success: false, error: 'Missing event' };
  }

  const userId = await requireAuth();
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

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });
  if (!registration) {
    return { success: false, error: 'No confirmed or checked-in registration for this event' };
  }

  const issued = await getOrCreateDisplayableConnectToken(
    prisma as unknown as DirectoryConnectDb,
    {
      eventId: event.id,
      eventSlug: event.slug,
      registrationId: registration.id,
      regenerate: true,
    }
  );

  revalidatePath(`/events/${event.slug}/me/directory`);
  return {
    success: true,
    connectUrl: issued.connectUrl,
    qrSvg: qrCodeSvg(issued.connectUrl, { size: 200 }),
  };
}
