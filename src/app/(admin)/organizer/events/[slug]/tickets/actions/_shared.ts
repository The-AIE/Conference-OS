/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

export const log = createLogger("slug-tickets-actions");

/** Revalidate organizer tickets UI by slug (not eventId cuid). See #301. */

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
