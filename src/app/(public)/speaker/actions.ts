'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { isClerkConfigured, requirePageActor } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';
import {
  actorVerifiedEmails,
  normalizeEmailAddress,
} from '@/lib/identity/verified-emails';
import { speakerPortalSubmissionWhere } from '@/lib/speaker-portal';
import { linkedSessionUnresolved } from '@/lib/speaker-talk-identity';

const SIGN_IN_ERROR = 'Sign in to update your headshot.';
const OWNERSHIP_ERROR =
  'You can only update a headshot on your own confirmed talk.';
const URL_ERROR = 'Headshot URL must be an UploadThing file.';

const updateSubmissionPhotoInput = z.object({
  submissionId: z.string().trim().min(1).max(200),
  photoUrl: z.string().trim().min(1).max(2048),
});

export type UpdateSubmissionPhotoResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Persist an uploaded headshot onto a confirmed/accepted submission the
 * caller owns, or an unclaimed submission whose email matches a verified
 * address. Loading or updating a headshot does not claim the submission.
 *
 * Replacing a headshot leaves the previous UploadThing object in place.
 * The orphan costs storage only. This submission stores a URL, not per-file
 * ownership, and a pasted URL can name another resource's file, so this
 * action does not delete provider objects. Ownership-tracked cleanup is a
 * follow-up that needs a schema change.
 */
export async function updateSubmissionPhoto(
  input: unknown
): Promise<UpdateSubmissionPhotoResult> {
  const parsed = updateSubmissionPhotoInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: 'Could not update the headshot.' };
  }
  const { submissionId, photoUrl } = parsed.data;
  if (!isAllowedUploadThingUrl(photoUrl)) {
    return { ok: false, error: URL_ERROR };
  }

  // Cannot evaluate identity → deny, before any read or write.
  if (!isClerkConfigured) {
    return { ok: false, error: SIGN_IN_ERROR };
  }
  let user: {
    id?: string | null;
    email?: string | null;
    verifiedEmails?: readonly string[] | null;
  } | null;
  try {
    user = await requirePageActor('/speaker');
  } catch {
    return { ok: false, error: SIGN_IN_ERROR };
  }
  const userId = user?.id?.trim();
  if (!user || !userId) {
    return { ok: false, error: SIGN_IN_ERROR };
  }
  const actor = {
    id: userId,
    email: user.email ?? undefined,
    verifiedEmails: [...(user.verifiedEmails ?? [])],
  };
  const access = await speakerPortalSubmissionWhere(actor);

  const owned = await prisma.cfpSubmission.findFirst({
    where: {
      id: submissionId,
      status: { in: ['CONFIRMED', 'ACCEPTED'] },
      ...access,
    },
    select: {
      id: true,
      eventId: true,
      firstName: true,
      lastName: true,
      sessionId: true,
      session: {
        select: { id: true, eventId: true, speakerName: true, speakerClerkUserId: true },
      },
      photoUrl: true,
      email: true,
      clerkUserId: true,
      event: { select: { slug: true } },
    },
  });
  if (!owned || (owned.sessionId && !owned.session) ||
      linkedSessionUnresolved(owned, owned.session, actor.id)) {
    return { ok: false, error: OWNERSHIP_ERROR };
  }
  const verifiedEmails = actorVerifiedEmails(actor);
  const storedEmail = normalizeEmailAddress(owned.email);
  if (
    owned.clerkUserId !== actor.id &&
    (!storedEmail || !verifiedEmails.includes(storedEmail))
  ) {
    return { ok: false, error: OWNERSHIP_ERROR };
  }

  const writeAccess = await speakerPortalSubmissionWhere(actor);
  const wrote = await prisma.cfpSubmission.updateMany({
    where: {
      id: owned.id,
      photoUrl: owned.photoUrl,
      status: { in: ['CONFIRMED', 'ACCEPTED'] },
      email: owned.email,
      // A claim, relink or presenter replacement invalidates the earlier check.
      AND: [writeAccess],
      clerkUserId: owned.clerkUserId,
      eventId: owned.eventId,
      firstName: owned.firstName,
      lastName: owned.lastName,
      sessionId: owned.sessionId,
      session: { is: owned.session },
    },
    data: { photoUrl },
  });
  if (wrote.count !== 1) {
    return { ok: false, error: OWNERSHIP_ERROR };
  }

  revalidatePath('/speaker');
  revalidatePath('/speakers');
  if (owned.event.slug) {
    revalidatePath(`/events/${owned.event.slug}/speakers`);
  }
  return { ok: true };
}
