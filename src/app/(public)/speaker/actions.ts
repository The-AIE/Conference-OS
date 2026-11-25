'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isClerkConfigured, requirePageActor } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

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

function ownershipWhere(user: {
  id: string;
  email?: string | null;
}): Prisma.CfpSubmissionWhereInput {
  const email = user.email?.trim();
  return {
    status: { in: ['CONFIRMED', 'ACCEPTED'] },
    OR: [
      { clerkUserId: user.id },
      ...(email
        ? [{ email: { equals: email, mode: 'insensitive' as const } }]
        : []),
    ],
  };
}

/**
 * Persist an uploaded headshot onto a confirmed/accepted submission the
 * caller owns. Ownership matches the Speaker Portal query: clerk user id,
 * or a case-insensitive email match when the caller has an email.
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
  let user: { id?: string | null; email?: string | null } | null;
  try {
    user = await requirePageActor('/speaker');
  } catch {
    return { ok: false, error: SIGN_IN_ERROR };
  }
  const userId = user?.id?.trim();
  if (!user || !userId) {
    return { ok: false, error: SIGN_IN_ERROR };
  }
  const actor = { id: userId, email: user.email };

  const owned = await prisma.cfpSubmission.findFirst({
    where: { id: submissionId, ...ownershipWhere(actor) },
    select: {
      id: true,
      photoUrl: true,
      event: { select: { slug: true } },
    },
  });
  if (!owned) {
    return { ok: false, error: OWNERSHIP_ERROR };
  }

  const wrote = await prisma.cfpSubmission.updateMany({
    where: {
      id: owned.id,
      photoUrl: owned.photoUrl,
      ...ownershipWhere(actor),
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
