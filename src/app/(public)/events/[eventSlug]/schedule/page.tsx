/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { resolveVisualTemplate } from '@/lib/visual-templates';
import { buildEventMetadata } from '@/lib/event-metadata';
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
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      slug: true,
      description: true,
      bannerUrl: true,
      logoUrl: true,
      startDate: true,
      endDate: true,
      websiteUrl: true,
      customDomain: true,
      venue: { select: { city: true, state: true, name: true } },
      pageConfig: { select: { heroImageUrl: true } },
    },
  });

  if (!event) {
    return {
      title: 'Schedule',
    };
  }

  return buildEventMetadata(
    {
      ...event,
      heroImageUrl: event.pageConfig?.heroImageUrl ?? null,
    },
    { section: 'Schedule', path: `/events/${event.slug}/schedule` }
  );
}

export default async function SchedulePage({ params }: SchedulePageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: {
        select: { id: true, name: true, color: true, marketingDescription: true },
        where: {
          sessions: {
            some: { isPublished: true },
          },
        },
        orderBy: { name: 'asc' },
      },
      sessions: {
        where: { isPublished: true },
        select: {
          id: true,
          title: true,
          description: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerPhoto: true,
          sessionType: true,
          startTime: true,
          endTime: true,
          track: {
            select: { id: true, name: true, color: true },
          },
          room: {
            select: { name: true },
          },
          virtualSession: {
            select: { id: true },
          },
          speakers: {
            orderBy: [{ displayOrder: 'asc' as const }, { name: 'asc' as const }],
            select: {
              name: true,
              title: true,
              company: true,
              imageUrl: true,
              displayOrder: true,
            },
          },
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

  if (!isSchedulePublished(event.scheduleStatus)) {
    return <ScheduleComingSoon eventName={event.name} eventSlug={eventSlug} />;
  }

  const publicSessions = event.sessions.filter((session) =>
    isSessionWithinEventWindow(
      session.startTime,
      session.endTime,
      event.startDate,
      event.endDate
    )
  );

  const directoryEnabled = isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG);
  const visualTemplate = resolveVisualTemplate(event.features);

  return (
    <ScheduleClient
      eventSlug={eventSlug}
      tracks={event.tracks.map((track) => ({
        id: track.id,
        name: track.name,
        color: track.color,
        marketingDescription: track.marketingDescription?.trim() || null,
      }))}
      sessions={publicSessions.map((session) => ({
        id: session.id,
        title: session.title,
        description: session.description,
        speakerName: session.speakerName,
        speakerTitle: session.speakerTitle,
        speakerCompany: session.speakerCompany,
        speakerPhoto: session.speakerPhoto,
        speakers: session.speakers.map((s) => ({
          name: s.name,
          title: s.title,
          company: s.company,
          imageUrl: s.imageUrl,
          displayOrder: s.displayOrder,
        })),
        sessionType: session.sessionType,
        startTime: session.startTime.toISOString(),
        endTime: session.endTime.toISOString(),
        roomName: session.room?.name ?? null,
        trackId: session.track?.id ?? null,
        trackName: session.track?.name ?? null,
        trackColor: session.track?.color ?? null,
        hasVirtualSession: !!session.virtualSession,
      }))}
      timezone={event.timezone}
      directoryEnabled={directoryEnabled}
      visualTemplate={visualTemplate}
    />
  );
}
