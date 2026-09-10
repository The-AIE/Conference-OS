'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9: organizer editor for the public Travel section — hotel blocks
 * (rate/deadline/booking link) + transit info. Stored as one JSON blob
 * (`EventPageConfig.travelContent`), sanitized through the same pure
 * `sanitizeTravelContent` the public page and dispatch scan use so the read
 * and write paths can never disagree on what a valid hotel block looks like.
 *
 * Parking is deliberately NOT writable here — it stays owned by
 * `Venue.parkingInfo` (Venue & Rooms tab) so the Travel page has exactly one
 * source of truth for it.
 */
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
// #1956: shared with the update_event_travel_content MCP tool.
import { writeEventTravelContent } from '@/lib/event-page-config-write';

export async function updateEventTravelContent(
  eventId: string,
  data: {
    hotels: Array<{
      id?: string;
      name: string;
      rate?: string | null;
      bookingDeadline?: string | null;
      bookingUrl?: string | null;
      address?: string | null;
      notes?: string | null;
    }>;
    transitInfo: string | null;
  }
) {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const { travelContent, updatedAt } = await writeEventTravelContent(
    event.id,
    data
  );

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  // Travel content renders as a section on the event landing page itself
  // (no standalone /travel route — see round-2 review fix), so revalidating
  // the event page is sufficient.
  revalidatePath(`/events/${event.slug}`);

  return { travelContent, updatedAt };
}
