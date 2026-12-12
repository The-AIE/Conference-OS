/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from '@/lib/db';
import {
  isPublicSpeakerRosterSession,
  PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES,
} from '@/lib/public-speaker-people';
import {
  isSchedulePublished,
  type ScheduleVisibilityState,
} from '@/lib/schedule-visibility';

/** Whether the public roster destination has at least one speaker card. */
export async function hasEventPublicSpeakerRoster(input: {
  eventId: string;
  startDate: Date;
  endDate: Date;
  scheduleStatus: ScheduleVisibilityState;
}): Promise<boolean> {
  if (!isSchedulePublished(input.scheduleStatus)) return false;
  const sessions = await prisma.session.findMany({
    where: {
      eventId: input.eventId,
      isPublished: true,
      sessionType: { notIn: [...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES] },
      startTime: { gte: input.startDate },
      endTime: { lte: input.endDate },
      OR: [{ speakerName: { not: null } }, { speakers: { some: {} } }],
    },
    select: {
      startTime: true,
      endTime: true,
      speakerName: true,
      speakers: {
        select: { name: true, displayOrder: true },
        orderBy: { displayOrder: 'asc' },
      },
    },
  });
  return sessions.some((session) =>
    isPublicSpeakerRosterSession(session, input.startDate, input.endDate),
  );
}
