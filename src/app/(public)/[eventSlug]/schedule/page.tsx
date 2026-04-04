import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import ScheduleClient from './schedule-client';

interface SchedulePageProps {
  params: Promise<{
    eventSlug: string;
  }>;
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

  return <ScheduleClient tracks={event.tracks} sessions={event.sessions} />;
}
