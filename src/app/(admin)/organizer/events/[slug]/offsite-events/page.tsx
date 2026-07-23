/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  listEventSponsorOptions,
  listOffsiteEventsForEvent,
} from '@/lib/offsite-events';
import OffsiteEventsManager from './offsite-events-manager';

interface OffsiteEventsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function OffsiteEventsPage({
  params,
}: OffsiteEventsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, timezone: true },
  });

  if (!event) {
    notFound();
  }

  const [offsiteEvents, sponsorOptions] = await Promise.all([
    listOffsiteEventsForEvent(event.id),
    listEventSponsorOptions(event.id),
  ]);

  return (
    <OffsiteEventsManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      timezone={event.timezone}
      sponsorOptions={sponsorOptions}
      events={offsiteEvents.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        startTime: row.startTime ? row.startTime.toISOString() : null,
        endTime: row.endTime ? row.endTime.toISOString() : null,
        locationName: row.locationName,
        address: row.address,
        mapsUrl: row.mapsUrl,
        sponsorId: row.sponsorId,
        capacity: row.capacity,
        isPublished: row.isPublished,
        sponsor: row.sponsor
          ? {
              id: row.sponsor.id,
              companyName: row.sponsor.companyName,
              logoUrl: row.sponsor.logoUrl,
            }
          : null,
      }))}
    />
  );
}
