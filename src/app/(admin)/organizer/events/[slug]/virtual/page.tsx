/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import {
  getBeehiivWebinarsEnvStatus,
  isBeehiivWebinarOperationSupported,
  isBeehiivWebinarsConfigured,
} from '@/lib/esp/beehiiv-webinars';
import VirtualManager from './virtual-manager';
import { isVirtualLinkOnlyMode } from '@/lib/virtual-link-only';

interface VirtualPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function VirtualPage({ params }: VirtualPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      // Include drafts/unpublished so organizers can configure virtual
      // sessions before publishing the schedule entry.
      sessions: {
        include: {
          virtualSession: true,
          room: true,
          track: true,
        },
        orderBy: { startTime: 'asc' },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const linkOnly = isVirtualLinkOnlyMode(event);

  // Serialize dates for client component
  const serializedEvent = {
    ...event,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate.toISOString(),
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
    sessions: event.sessions.map((session) => ({
      ...session,
      startTime: session.startTime.toISOString(),
      endTime: session.endTime.toISOString(),
      createdAt: session.createdAt.toISOString(),
      virtualSession: session.virtualSession
        ? {
            ...session.virtualSession,
            createdAt: session.virtualSession.createdAt.toISOString(),
            updatedAt: session.virtualSession.updatedAt.toISOString(),
          }
        : null,
    })),
  };

  // Passive Beehiiv status for create/link UI (#468) — never includes secrets.
  const beehiivStatus = {
    connectionStatus: getBeehiivWebinarsEnvStatus(),
    configured: isBeehiivWebinarsConfigured(),
    operations: {
      create: isBeehiivWebinarOperationSupported('create_webinar'),
      get: isBeehiivWebinarOperationSupported('get_webinar'),
      list: isBeehiivWebinarOperationSupported('list_webinars'),
    },
    integrationsPathHint: `/organizer/events/${slug}/integrations`,
  };

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-white">{event.name}</h1>
        <p className="mt-2 text-gray-400">
          {linkOnly
            ? 'Link-only mode: paste provider URLs — no in-app player'
            : 'Manage virtual sessions and attendees'}
        </p>
      </div>

      <VirtualManager
        event={serializedEvent}
        beehiivStatus={beehiivStatus}
        linkOnly={linkOnly}
      />
    </div>
  );
}
