/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isSchedulePublished } from '@/lib/schedule-visibility';

export const publicSessionSelect = {
  id: true,
  title: true,
  description: true,
  startTime: true,
  endTime: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerPhoto: true,
  sessionType: true,
  isFeatured: true,
  featuredOrder: true,
  room: { select: { id: true, name: true } },
  track: { select: { id: true, name: true } },
} satisfies Prisma.SessionSelect;

export async function getPublishedTrackSessions(input: {
  eventId: string;
  trackId: string;
  scheduleStatus: 'DRAFT' | 'PUBLISHED' | null;
}) {
  if (!isSchedulePublished(input.scheduleStatus)) return [];

  return prisma.session.findMany({
    where: {
      eventId: input.eventId,
      trackId: input.trackId,
      isPublished: true,
    },
    select: publicSessionSelect,
    orderBy: [{ featuredOrder: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  });
}
