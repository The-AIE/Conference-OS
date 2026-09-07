'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { revalidatePath } from "next/cache";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import type { EventFormat, EventStatus, EventType } from "@prisma/client";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { isEventType } from "@/lib/event-type";
import { assertEventMayPublish, findSeededRowsForEvent, isSeededPublishBlockedMessage, type SeededEventRow, type SeedProvenanceDb } from "@/lib/seed-provenance";

export type ScheduleOnDateChange = 'keep' | 'clear';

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

/** Calendar-day key in UTC — matches the date-only form inputs. */

function calendarDayUtc(value: Date): string {
  return value.toISOString().slice(0, 10);
}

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
  const actorId = await requireAdmin();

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

  const datesChanging =
    calendarDayUtc(existing.startDate) !== calendarDayUtc(data.startDate) ||
    calendarDayUtc(existing.endDate) !== calendarDayUtc(data.endDate);
  const sessionCount = existing._count.sessions;
  // Only prompt when there is session data at risk — zero sessions stays a
  // silent one-step save (issue #1193 guardrail).
  const needsScheduleConfirmation = datesChanging && sessionCount > 0;

  if (needsScheduleConfirmation && !options?.scheduleOnDateChange) {
    return { status: 'needs_schedule_confirmation', sessionCount };
  }

  // Never honor clear/keep unless confirmation was actually required —
  // prevents a stale client from purging on a no-date-change save.
  const shouldClearSchedule =
    needsScheduleConfirmation && options?.scheduleOnDateChange === 'clear';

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
      // CfpSubmission.session has no onDelete (defaults to Restrict) — null
      // the FK first or session deleteMany fails when any talk is linked.
      // Cascades cover SessionSpeaker, VirtualSession (+ attendees),
      // SessionReview, SessionSignup, WorkshopMaterial, SessionPullQuote,
      // SessionAttendanceEvidence. AttendanceException.sessionId is a plain
      // string (no FK) so orphans are harmless and left alone.
      await tx.cfpSubmission.updateMany({
        where: { eventId, sessionId: { not: null } },
        data: { sessionId: null },
      });
      const deleted = await tx.session.deleteMany({ where: { eventId } });
      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId,
          action: 'event.schedule_purged_on_date_change',
          entityType: 'Event',
          entityId: eventId,
          diff: {
            deletedSessionCount: deleted.count,
            previousStartDate: existing.startDate.toISOString(),
            previousEndDate: existing.endDate.toISOString(),
            newStartDate: data.startDate.toISOString(),
            newEndDate: data.endDate.toISOString(),
          },
        },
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
  await requireAdmin();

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
