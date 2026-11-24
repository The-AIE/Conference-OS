'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { revalidatePath } from "next/cache";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import type { EventFormat, EventStatus, EventType } from "@prisma/client";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { isEventType } from "@/lib/event-type";
import { assertEventMayPublish, findSeededRowsForEvent, isSeededPublishBlockedMessage, type SeededEventRow, type SeedProvenanceDb } from "@/lib/seed-provenance";
// Date-change planning and the schedule purge are shared with MCP update_event.
import {
  planEventDateChange,
  purgeScheduleForDateChange,
  type ScheduleOnDateChange,
} from "@/lib/event-date-change";

export type { ScheduleOnDateChange };

export type UpdateEventDetailsResult =
  | {
      status: 'updated';
      event: {
        id: string;
        slug: string;
        name: string;
        startDate: Date;
        endDate: Date;
      };
    }
  | {
      status: 'needs_schedule_confirmation';
      sessionCount: number;
    }
  | {
      /**
       * #1425: a blocked-publish decision must be a return value, not a
       * thrown error — Next.js redacts thrown Server Action error messages
       * to a generic string in production, so a client-side check of the
       * message text (`isSeededPublishBlockedMessage`) would never match
       * there. A genuine check failure (the seeded-row query itself
       * throwing) is NOT this case; it stays a thrown error, same as any
       * other unexpected failure, and still blocks the write.
       */
      status: 'needs_seeded_confirmation';
      seededRows: SeededEventRow[];
    };

export async function updateEventDetails(
  eventId: string,
  data: {
    name: string;
    slug: string;
    description: string | null;
    startDate: Date;
    endDate: Date;
    status: EventStatus;
    eventFormat: EventFormat;
    eventType: EventType;
    timezone: string;
    bannerUrl: string | null;
    websiteUrl: string | null;
    xHandle: string | null;
    linkedinUrl: string | null;
    hashtag: string | null;
    /** #726: event-wide default for attendee session seat reservations. */
    sessionSignupsEnabled?: boolean;
  },
  options?: {
    /**
     * Required when dates are changing and the event has Session rows.
     * `keep` updates dates only; `clear` deletes all sessions in the same
     * transaction as the date write. Omitted → no write, client must confirm.
     */
    scheduleOnDateChange?: ScheduleOnDateChange;
    /**
     * Required when transitioning to PUBLISHED and the event (or any of
     * its Session / SessionSpeaker / TicketType / Sponsor / FaqItem rows)
     * has a non-null seedBatch. Omitted or any value other than `true`
     * → no write. Never inferred from another flag.
     */
    publishWithSeededRows?: boolean;
  }
): Promise<UpdateEventDetailsResult> {
  const actorId = await requireEventPermission("event:manage", { eventId });

  const timezone = data.timezone?.trim();
  if (!timezone) {
    throw new Error('Timezone is required');
  }

  if (!isEventType(data.eventType)) {
    throw new Error('Invalid event type');
  }

  if (
    options?.scheduleOnDateChange !== undefined &&
    options.scheduleOnDateChange !== 'keep' &&
    options.scheduleOnDateChange !== 'clear'
  ) {
    throw new Error('Invalid schedule action for date change');
  }

  const validatedData = {
    name: data.name,
    slug: data.slug,
    description: data.description,
    startDate: data.startDate,
    endDate: data.endDate,
    status: data.status,
    eventFormat: data.eventFormat,
    eventType: data.eventType,
    timezone,
    bannerUrl: normalizeOptionalHttpUrl(data.bannerUrl, {
      label: 'Banner URL',
      kind: 'image',
    }),
    websiteUrl: normalizeOptionalHttpUrl(data.websiteUrl, {
      label: 'Event website URL',
    }),
    linkedinUrl: normalizeOptionalHttpUrl(data.linkedinUrl, {
      label: 'LinkedIn URL',
    }),
    xHandle: data.xHandle,
    hashtag: data.hashtag,
    ...(data.sessionSignupsEnabled !== undefined
      ? { sessionSignupsEnabled: data.sessionSignupsEnabled === true }
      : {}),
  };

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
      _count: { select: { sessions: true } },
    },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

  const plan = planEventDateChange(
    {
      startDate: existing.startDate,
      endDate: existing.endDate,
      sessionCount: existing._count.sessions,
    },
    data,
    options?.scheduleOnDateChange,
  );

  if (plan.needsScheduleConfirmation && !options?.scheduleOnDateChange) {
    return { status: 'needs_schedule_confirmation', sessionCount: plan.sessionCount };
  }

  const { shouldClearSchedule } = plan;

  const result = await withSerializableRetry(async (tx) => {
    // #1425: check inside a SERIALIZABLE transaction, against a status read
    // from `tx`, not before it and not under the default Read Committed
    // isolation — checking on the pre-transaction `existing` snapshot (or a
    // Read Committed transaction) leaves a window where a concurrent
    // request can insert a seeded row or race the same PUBLISHED
    // transition past the check. Serializable + this driver's
    // retry-on-conflict (P2034) makes the check and the write atomic
    // instead of merely narrowing the window. Query failure refuses the
    // write (fail closed) — "cannot evaluate" is never treated as "is
    // correct".
    if (data.status === 'PUBLISHED') {
      const current = await tx.event.findUnique({
        where: { id: eventId },
        select: { status: true },
      });
      if (current && current.status !== 'PUBLISHED') {
        try {
          await assertEventMayPublish(tx as unknown as SeedProvenanceDb, eventId, {
            publishWithSeededRows: options?.publishWithSeededRows,
          });
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          // A genuine check failure (the seeded-row query itself throwing)
          // is not this case: it stays a thrown error below, same as any
          // other unexpected failure, and still blocks the write.
          if (!isSeededPublishBlockedMessage(message)) throw cause;
          // Expected outcome, not a failure: return it as a value. Next.js
          // redacts thrown Server Action error messages to a generic
          // string in production, so a client-side check of the message
          // text could never recover the seeded rows there.
          const seededRows = await findSeededRowsForEvent(
            tx as unknown as SeedProvenanceDb,
            eventId
          );
          return { status: 'needs_seeded_confirmation' as const, seededRows };
        }
      }
    }

    if (shouldClearSchedule) {
      await purgeScheduleForDateChange(tx, {
        eventId,
        actorId,
        previous: existing,
        next: data,
      });
    }

    return tx.event.update({
      where: { id: eventId },
      data: validatedData,
    });
  });

  if (result.status === 'needs_seeded_confirmation') {
    return result;
  }
  const updated = result;

  revalidatePath(`/organizer/events/${data.slug}/settings`);
  if (existing.slug !== data.slug) {
    revalidatePath(`/organizer/events/${existing.slug}/settings`);
  }
  if (shouldClearSchedule) {
    revalidatePath(`/organizer/events/${updated.slug}/schedule`);
    revalidatePath(`/events/${updated.slug}`);
  }

  // Status/end-date changes can make a tier public or ineligible immediately.
  invalidatePublicTicketRemainingCounts();

  return { status: 'updated', event: updated };
}

export async function updateEventVenue(eventId: string, venueId: string | null) {
  await requireEventPermission("event:manage", { eventId });

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { venueId },
    include: {
      venue: {
        include: {
          rooms: { where: { isActive: true }, orderBy: { name: 'asc' } },
        },
      },
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}
