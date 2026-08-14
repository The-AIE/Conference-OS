'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { requireAdmin, getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { setRevenueTarget } from '@/lib/services/revenue-dashboard';

const log = createLogger("slug-revenue-actions");

interface ActionResult {
  success: boolean;
  error?: string;
}

/**
 * #261: bind the target to the route's event. The client-supplied `eventId`
 * must match the event resolved from the route `slug`, and a
 * `ticket-type:<id>` stream must reference a ticket type that belongs to that
 * event — otherwise an admin of one event could write a target onto another.
 */
export async function setRevenueTargetAction(
  slug: string,
  eventId: string,
  streamKey: string,
  targetCents: number
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const user = await getCurrentUser();

    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    // A ticket-type stream must belong to this event.
    if (streamKey.startsWith('ticket-type:')) {
      const ticketTypeId = streamKey.slice('ticket-type:'.length);
      const ticketType = await prisma.ticketType.findFirst({
        where: { id: ticketTypeId, eventId: event.id },
        select: { id: true },
      });
      if (!ticketType) {
        return { success: false, error: 'Ticket type not found for this event' };
      }
    }

    await setRevenueTarget(event.id, streamKey, targetCents, user?.id);
    revalidatePath(`/organizer/events/${slug}/revenue`);
    return { success: true };
  } catch (error) {
    log.error('Revenue target action failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Something went wrong',
    };
  }
}
