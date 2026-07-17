/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import ScheduleClient from './schedule-client';

interface SchedulePageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return {
    title: event ? `Schedule — ${event.name}` : 'Schedule',
  };
}

export default async function SchedulePage({ params }: SchedulePageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: {
        where: {
          sessions: {
            some: { isPublished: true },
          },
        },
        orderBy: { name: 'asc' },
      },
      sessions: {
        where: { isPublished: true },
        include: {
          track: true,
          room: true,
        },
        orderBy: [
          { startTime: 'asc' },
          { track: { name: 'asc' } },
        ],
      },
    },
  });

  if (!event) {
    notFound();
  }

  return (
    <ScheduleClient
      eventSlug={eventSlug}
      tracks={event.tracks}
      sessions={event.sessions}
      timezone={event.timezone}
    />
  );
}
