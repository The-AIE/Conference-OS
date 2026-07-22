/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import SessionsGalleryClient from './sessions-client';

interface SessionsPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: SessionsPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return {
    title: event ? `Sessions — ${event.name}` : 'Sessions',
    description: event
      ? `Browse every session from ${event.name}: slides, recordings, and speakers.`
      : undefined,
  };
}

export default async function SessionsPage({ params }: SessionsPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: { orderBy: { name: 'asc' } },
      sessions: {
        where: { isPublished: true },
        include: {
          track: true,
          room: true,
          virtualSession: { select: { id: true } },
        },
        orderBy: { startTime: 'asc' },
      },
    },
  });

  if (!event) notFound();

  if (!isSchedulePublished(event.scheduleStatus)) {
    return <ScheduleComingSoon eventName={event.name} eventSlug={eventSlug} />;
  }

  const publicSessions = event.sessions.filter((s) =>
    isSessionWithinEventWindow(s.startTime, s.endTime, event.startDate, event.endDate)
  );

  return (
    <SessionsGalleryClient
      eventSlug={eventSlug}
      eventName={event.name}
      timezone={event.timezone}
      tracks={event.tracks.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
      sessions={publicSessions.map((s) => ({
        id: s.id,
        title: s.title,
        description: s.description,
        speakerName: s.speakerName,
        speakerPhoto: s.speakerPhoto,
        sessionType: s.sessionType,
        startTime: s.startTime.toISOString(),
        endTime: s.endTime.toISOString(),
        slidesUrl: s.slidesUrl,
        recordingUrl: s.recordingUrl,
        trackId: s.trackId,
        trackName: s.track?.name ?? null,
        trackColor: s.track?.color ?? null,
        roomName: s.room?.name ?? null,
        hasVirtualSession: !!s.virtualSession,
      }))}
    />
  );
}
