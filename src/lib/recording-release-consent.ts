/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Recording & photo release at the point of commitment (#795).
 *
 * Speakers (CFP) and volunteers grant release when they submit — stronger
 * evidence than a chase-down form later. Reuses AttendeeConsent as the
 * evidence rail (exact text + version). Attendee release stays in published
 * event terms / photoPolicy + venue signage (not this module).
 *
 * Additive: no required backfill; historical CFP/volunteer rows are simply
 * without a recording_photo_release consent row.
 */

import type { Prisma, PrismaClient } from '@prisma/client';

export const RECORDING_PHOTO_RELEASE_PURPOSE = 'recording_photo_release' as const;

/** Bump when the disclosure text changes. Editing never rewrites past grants. */
export const RECORDING_PHOTO_RELEASE_VERSION = '2026-08-05.1';

export type RecordingReleaseSurface = 'cfp' | 'volunteer_signup';

export type RecordingReleaseConsentDb = Pick<PrismaClient, 'attendeeConsent'>;

export function normalizeReleaseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Exact disclosure shown at CFP / volunteer commit. Stored verbatim on the
 * AttendeeConsent row as evidence.
 */
export function buildRecordingPhotoReleaseText(
  eventName: string,
  surface: RecordingReleaseSurface
): string {
  const name = eventName.trim() || 'this event';
  const role =
    surface === 'cfp'
      ? 'as a speaker / session participant'
      : 'as a volunteer';
  return (
    `I grant ${name} and its organizers permission to photograph and/or ` +
    `record me ${role}, and to use those photos, audio, and video ` +
    `(including my likeness, name, and talk content where applicable) for ` +
    `event coverage, promotion, education, and archival purposes in any ` +
    `medium. I understand this release is required to complete this ` +
    `submission and does not create an obligation for the organizers to ` +
    `use any particular recording.`
  );
}

export type RecordRecordingPhotoReleaseInput = {
  eventId: string;
  attendeeEmail: string;
  clerkUserId?: string | null;
  eventName: string;
  surface: RecordingReleaseSurface;
  /** Must be true — callers block submit when false. */
  granted: true;
  consentText?: string;
  consentVersion?: string;
  sourceIp?: string | null;
  /** Optional link to the committing row (CFP id or volunteer signup id). */
  subjectId?: string | null;
};

/**
 * Append one evidence row. Always creates (history is append-only).
 * Only call after the form has required an explicit checked release.
 */
export async function recordRecordingPhotoRelease(
  db: RecordingReleaseConsentDb,
  input: RecordRecordingPhotoReleaseInput
): Promise<{ id: string }> {
  if (input.granted !== true) {
    throw new Error('Recording/photo release must be explicitly granted');
  }

  const email = normalizeReleaseEmail(input.attendeeEmail);
  if (!email || !email.includes('@')) {
    throw new Error('Valid email is required for recording/photo release evidence');
  }

  const consentVersion =
    input.consentVersion ?? RECORDING_PHOTO_RELEASE_VERSION;
  const consentText =
    input.consentText ??
    buildRecordingPhotoReleaseText(input.eventName, input.surface);

  const scope: Prisma.InputJsonValue = {
    purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
    surface: input.surface,
    consentVersion,
    subjectId: input.subjectId ?? null,
  };

  const row = await db.attendeeConsent.create({
    data: {
      eventId: input.eventId,
      clerkUserId: input.clerkUserId ?? null,
      attendeeEmail: email,
      purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
      consentText,
      consentVersion,
      granted: true,
      scope,
      sourceIp: input.sourceIp ?? null,
    },
    select: { id: true },
  });

  return row;
}

export const RECORDING_RELEASE_REQUIRED_MESSAGE =
  'You must agree to the recording and photo release to continue';
