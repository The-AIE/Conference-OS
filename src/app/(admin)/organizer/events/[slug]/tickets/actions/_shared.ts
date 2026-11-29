/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

export const log = createLogger("slug-tickets-actions");

/**
 * Resolve the event slug before revalidating the organizer tickets route; its path does not use the
 * event id.
 */

export async function revalidateEventTickets(eventId: string) {
  invalidatePublicTicketRemainingCounts();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  if (event?.slug) {
    revalidatePath(`/organizer/events/${event.slug}/tickets`);
  }
}
