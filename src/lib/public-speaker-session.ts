/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { cache } from 'react';
import { prisma } from '@/lib/db';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { slugify } from '@/lib/slug';
import {
  linkedSpeakerProfile,
  resolveSpeakerDisplay,
  soleLinkedAccount,
  speakerSnapshot,
  type SpeakerDisplay,
} from '@/lib/speaker-display';
import { loadLinkedSpeakerProfiles } from '@/lib/speaker-linked-profiles';

const publicSpeakerSessionSelect = {
  id: true,
  title: true,
  description: true,
  sessionType: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerBio: true,
  speakerPhoto: true,
  speakerXHandle: true,
  speakerLinkedin: true,
  speakerClerkUserId: true,
  startTime: true,
  endTime: true,
  room: { select: { name: true } },
  event: {
    select: {
      name: true,
      slug: true,
      hashtag: true,
      xHandle: true,
      timezone: true,
      scheduleStatus: true,
    },
  },
} as const;

export async function findPublicSpeakerSessionUncached(eventSlug: string, sessionId: string) {
  const session = await prisma.session.findFirst({
    where: {
      id: sessionId,
      isPublished: true,
      speakerName: { not: null },
      event: { slug: eventSlug },
    },
    select: publicSpeakerSessionSelect,
  });

  return session && isSchedulePublished(session.event.scheduleStatus) ? session : null;
}

export const findPublicSpeakerSession = cache(findPublicSpeakerSessionUncached);

type SpeakerSnapshotRow = {
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerBio: string | null;
  speakerPhoto: string | null;
  speakerXHandle: string | null;
  speakerLinkedin: string | null;
  speakerClerkUserId: string | null;
};

/**
 * #2001: the profile header's fields. The first session is the snapshot; a
 * linked account's UserProfile wins field by field — but only an account that
 * is this person:
 * - by session id: only that session's own linked account (its row is then
 *   the snapshot), never a same-name peer's;
 * - by name: only when every linked session in the group is the same account.
 *   Two different accounts under one name show snapshots only.
 */
async function resolvePublicSpeakerDisplay(
  sessions: readonly SpeakerSnapshotRow[],
  ownSession?: SpeakerSnapshotRow
): Promise<SpeakerDisplay> {
  const linkedId = ownSession
    ? ownSession.speakerClerkUserId
    : soleLinkedAccount(sessions.map((session) => session.speakerClerkUserId));
  const primary = ownSession && linkedId ? ownSession : sessions[0]!;
  const snapshot = speakerSnapshot({
    photo: primary.speakerPhoto,
    company: primary.speakerCompany,
    jobTitle: primary.speakerTitle,
    bio: primary.speakerBio,
    linkedinUrl: primary.speakerLinkedin,
    xHandle: primary.speakerXHandle,
  });
  if (!linkedId) return snapshot;
  const profiles = await loadLinkedSpeakerProfiles([linkedId]);
  return resolveSpeakerDisplay(snapshot, linkedSpeakerProfile(profiles, linkedId));
}

/**
 * Resolve a public speaker profile by Session.id or by slugified speaker name
 * (e.g. "dr-nebula-vex"). Returns all published sessions for that speaker
 * within the event, newest-first by start time.
 */
async function findPublicEventSpeakerUncached(
  eventSlug: string,
  speakerKey: string
) {
  const bySession = await findPublicSpeakerSessionUncached(eventSlug, speakerKey);
  if (bySession) {
    const peers = await prisma.session.findMany({
      where: {
        event: { slug: eventSlug },
        isPublished: true,
        speakerName: bySession.speakerName,
      },
      select: publicSpeakerSessionSelect,
      orderBy: { startTime: 'asc' },
    });
    const published = peers.filter((session) =>
      isSchedulePublished(session.event.scheduleStatus)
    );
    return published.length > 0
      ? {
          speakerName: bySession.speakerName!,
          speakerSlug: slugify(bySession.speakerName!),
          sessions: published,
          event: bySession.event,
          display: await resolvePublicSpeakerDisplay(published, bySession),
        }
      : null;
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      slug: true,
      hashtag: true,
      xHandle: true,
      timezone: true,
      scheduleStatus: true,
    },
  });
  if (!event || !isSchedulePublished(event.scheduleStatus)) return null;

  const candidates = await prisma.session.findMany({
    where: {
      event: { slug: eventSlug },
      isPublished: true,
      speakerName: { not: null },
      sessionType: { notIn: ['BREAK', 'LUNCH', 'NETWORKING'] },
    },
    select: publicSpeakerSessionSelect,
    orderBy: { startTime: 'asc' },
  });

  const matched = candidates.filter(
    (session) =>
      session.speakerName && slugify(session.speakerName) === speakerKey
  );
  if (matched.length === 0) return null;

  return {
    speakerName: matched[0]!.speakerName!,
    speakerSlug: speakerKey,
    sessions: matched,
    event,
    display: await resolvePublicSpeakerDisplay(matched),
  };
}

export const findPublicEventSpeaker = cache(findPublicEventSpeakerUncached);
