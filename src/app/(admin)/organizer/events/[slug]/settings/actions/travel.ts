'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Validate stored travel JSON through the same sanitizeTravelContent rules as public rendering and
 * reminder dispatch. Keep parking owned by Venue.parkingInfo so travel settings cannot introduce a
 * competing source of truth.
 */
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
// Reuse the travel writer shared with the update_event_travel_content MCP tool.
import { settingsRefusal } from '@/lib/settings-contract';
import { normalizeTravelContentForSave } from '@/lib/event-travel-content';
import { isNextControlFlowError } from '@/lib/next-control-flow';
import { writeEventTravelContent, EventTravelContentConflictError } from '@/lib/event-page-config-write';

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
  await requireEventPermission('event:manage', { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) {
    return settingsRefusal('not_saved');
  }

  // Normalize the entire submitted snapshot once. Optional hotel fields that are empty or invalid
  // clear at field level; they must not turn a valid full-form replacement into a whole-save
  // refusal or discard other hotels/transit content. The writer defensively applies this same
  // sanitizer again before its single persistence call.
  const normalized = normalizeTravelContentForSave(data);
  if (!normalized) return settingsRefusal('travel_invalid');
  let saved;
  try { saved = await writeEventTravelContent(event.id, normalized); }
  catch (error) {
    if (isNextControlFlowError(error)) throw error;
    if (error instanceof EventTravelContentConflictError) return settingsRefusal('travel_conflict');
    throw error;
  }

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  // Revalidate the event landing page because travel renders as a section there. No standalone
  // /travel route needs revalidation.
  revalidatePath(`/events/${event.slug}`);

  return saved;
}
