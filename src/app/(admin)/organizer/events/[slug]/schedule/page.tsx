/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { loadScheduleTrackPopularity } from '@/lib/schedule-track-popularity';
import { notFound } from 'next/navigation';
import {
  countSignupStatuses,
  sessionEnforcesOnePerTimeslot,
} from '@/lib/session-signups';
import ScheduleBuilder from './schedule-builder';
import type { OrganizerSessionSignupSummary } from './components/session-signups-panel';

interface SchedulePageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function SchedulePage({ params }: SchedulePageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      tracks: {
        include: {
          room: true,
          sessions: {
            include: {
              room: true,
              track: true,
              speakers: {
                select: { id: true, name: true, seedBatch: true },
                orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
              },
              workshopMaterials: {
                orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
              },
              signups: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                  status: true,
                  createdAt: true,
                },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              },
            },
            orderBy: { startTime: 'asc' },
          },
        },
        orderBy: { name: 'asc' },
      },
      sessions: {
        where: {
          trackId: null,
        },
        include: {
          room: true,
          track: true,
          speakers: {
            select: { id: true, name: true, seedBatch: true },
            orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
          },
          workshopMaterials: {
            orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
          },
          signups: {
            select: {
              id: true,
              name: true,
              email: true,
              status: true,
              createdAt: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: { startTime: 'asc' },
      },
      cfpSubmissions: {
        where: {
          status: { in: ['ACCEPTED', 'CONFIRMED'] },
          sessionId: null,
        },
        select: {
          id: true,
          talkTitle: true,
          talkAbstract: true,
          talkFormat: true,
          trackPreference: true,
          firstName: true,
          lastName: true,
          status: true,
        },
        orderBy: [{ status: 'asc' }, { talkTitle: 'asc' }],
      },
      venue: {
        include: {
          rooms: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
          },
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const trackPopularity = await loadScheduleTrackPopularity({
    eventId: event.id,
    trackIds: event.tracks.map((track) => track.id),
  });

  // Combine all sessions
  const allSessions = [
    ...event.sessions,
    ...event.tracks.flatMap((track) => track.sessions),
  ];

  const signupSummaries: OrganizerSessionSignupSummary[] = allSessions.map(
    (session) => {
      const counts = countSignupStatuses(session.signups);
      return {
        sessionId: session.id,
        title: session.title,
        isPublished: session.isPublished,
        capacityOverride: session.capacityOverride,
        roomCapacity: session.room?.capacity ?? null,
        roomName: session.room?.name ?? null,
        signedUpCount: counts.signedUp,
        waitlistedCount: counts.waitlisted,
        enforceOnePerTimeslot: sessionEnforcesOnePerTimeslot(session.tags),
        signups: session.signups.map((s) => ({
          id: s.id,
          name: s.name,
          email: s.email,
          status: s.status,
          createdAt: s.createdAt.toISOString(),
        })),
      };
    }
  );

  // Serialize dates for client component (strip nested signups so the board
  // stays lean; roster lives in signupSummaries).
  const serializedEvent = {
    ...event,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate.toISOString(),
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
    schedulePublishedAt: event.schedulePublishedAt?.toISOString() ?? null,
    tracks: event.tracks.map((track) => ({
      ...track,
      sessions: track.sessions.map(serializeSession),
    })),
    sessions: event.sessions.map(serializeSession),
  };

  return (
    <div>
      <header className="mb-8">
        <p className="text-sm font-medium text-gray-400">{event.name}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-white">Schedule</h1>
        <p className="mt-2 text-sm text-gray-400">
          Build tracks, place sessions, and publish the public agenda.
        </p>
      </header>

      <ScheduleBuilder
        event={serializedEvent}
        trackPopularity={trackPopularity}
        acceptedTalks={event.cfpSubmissions}
        allSessions={allSessions.map(serializeSession)}
        signupSummaries={signupSummaries}
      />
    </div>
  );
}

function serializeSession<
  T extends {
    startTime: Date;
    endTime: Date;
    createdAt: Date;
    workshopMaterials?: Array<{
      createdAt: Date;
      updatedAt: Date;
    } & Record<string, unknown>>;
    signups?: unknown;
  },
>(session: T) {
  const { signups: _signups, ...rest } = session;
  return {
    ...rest,
    startTime: session.startTime.toISOString(),
    endTime: session.endTime.toISOString(),
    createdAt: session.createdAt.toISOString(),
    workshopMaterials: (session.workshopMaterials ?? []).map((material) => ({
      ...material,
      createdAt: material.createdAt.toISOString(),
      updatedAt: material.updatedAt.toISOString(),
    })),
  };
}
