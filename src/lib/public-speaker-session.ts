/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { cache } from 'react';
import { prisma } from '@/lib/db';
import { isSchedulePublished } from '@/lib/schedule-visibility';

const publicSpeakerSessionSelect = {
  id: true,
  title: true,
  sessionType: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerXHandle: true,
  startTime: true,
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
