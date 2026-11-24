'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { resolveUnroutedInboundToEvent } from '@/lib/support/unrouted-inbound';

export type SponsorsInboxActionResult =
  | { success: true; caseId?: string; eventSlug?: string; message?: string }
  | { success: false; error: string };

export async function assignUnroutedInboundAction(
  unroutedId: string,
  destinationEventId: string,
): Promise<SponsorsInboxActionResult> {
  await requireEventPermission('event:manage', { eventId: destinationEventId });
  if (!unroutedId || !destinationEventId) {
    return { success: false, error: 'Pick a destination event' };
  }
  const result = await resolveUnroutedInboundToEvent({
    unroutedId,
    destinationEventId,
  });
  if (!result.ok) return { success: false, error: result.error };

  revalidatePath('/organizer/support/sponsors');
  revalidatePath(`/organizer/events/${result.eventSlug}/support`);
  revalidatePath(
    `/organizer/events/${result.eventSlug}/support/cases/${result.caseId}`,
  );
  return {
    success: true,
    caseId: result.caseId,
    eventSlug: result.eventSlug,
    message: `Created CASE-${result.caseNumber} on ${result.eventSlug}`,
  };
}
