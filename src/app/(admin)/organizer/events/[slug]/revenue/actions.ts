'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { getCurrentUser } from '@/lib/auth';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { setRevenueTarget } from '@/lib/services/revenue-dashboard';

const log = createLogger("slug-revenue-actions");

interface ActionResult {
  success: boolean;
  error?: string;
}

/**
 * Require the supplied eventId to match the route slug and any ticket-type:<id> stream to belong to
 * that event. Otherwise an administrator of one event could overwrite another event's revenue
 * target.
 */
export async function setRevenueTargetAction(
  slug: string,
  eventId: string,
  streamKey: string,
  targetCents: number
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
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
