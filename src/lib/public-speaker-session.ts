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

/**
 * Resolve a public speaker profile by Session.id or by slugified speaker name
 * (e.g. "dr-nebula-vex"). Returns all published sessions for that speaker
 * within the event, newest-first by start time.
 */
export async function findPublicEventSpeakerUncached(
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
  };
}

export const findPublicEventSpeaker = cache(findPublicEventSpeakerUncached);
