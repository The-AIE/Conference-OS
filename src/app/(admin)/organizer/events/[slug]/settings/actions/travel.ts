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
import type { Prisma } from '@prisma/client';
import { sanitizeTravelContent } from '@/lib/event-travel-content';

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

  const sanitized = sanitizeTravelContent(data);

  const updated = await prisma.eventPageConfig.upsert({
    where: { eventId: event.id },
    create: {
      eventId: event.id,
      travelContent: sanitized as unknown as Prisma.InputJsonValue,
    },
    update: {
      travelContent: sanitized as unknown as Prisma.InputJsonValue,
    },
    select: { travelContent: true, updatedAt: true },
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  // Travel content renders as a section on the event landing page itself
  // (no standalone /travel route — see round-2 review fix), so revalidating
  // the event page is sufficient.
  revalidatePath(`/events/${event.slug}`);

  return { travelContent: sanitized, updatedAt: updated.updatedAt };
}
