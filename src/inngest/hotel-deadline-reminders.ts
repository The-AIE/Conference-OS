/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Scan hotel deadlines daily because each deadline is shared organizer content, selecting the
 * configured calendar-day offset and non-cancelled registrations allowed event_updates email. A
 * deadline matches one day only, and per-recipient sendEmail idempotency keys prevent duplicate
 * delivery on same-day retries.
 */

import { createLogger } from '@/lib/logger';
import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import { canSend, type CommPreferenceDb } from '@/lib/comm-preferences';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { parseTravelContent } from '@/lib/event-travel-content';
import {
  buildHotelDeadlineReminderBodies,
  buildHotelDeadlineReminderSubject,
  getHotelsDueForReminder,
  resolveHotelReminderDaysBefore,
} from '@/lib/hotel-deadline-reminders';

const log = createLogger('inngest-hotel-deadline-reminders');

const HOTEL_DEADLINE_REMINDER_CRON_ID = 'hotel-deadline-reminders';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Page sizes for the cursor scans — bounds one run's DB round trips. */
export const REMINDER_EVENT_PAGE_SIZE = 100;
export const REMINDER_REGISTRATION_PAGE_SIZE = 500;

export type HotelReminderEventRow = {
  id: string;
  slug: string;
  name: string;
  pageConfig: { travelContent: unknown } | null;
};

export type HotelReminderRegistrationRow = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
};

/** Minimal Prisma surface so unit tests can inject fakes. */
export type HotelReminderScanDb = {
  event: {
    findMany(args: {
      where: unknown;
      select: unknown;
      orderBy: unknown;
      take: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<HotelReminderEventRow[]>;
  };
  registration: {
    findMany(args: {
      where: unknown;
      select: unknown;
      orderBy: unknown;
      take: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<HotelReminderRegistrationRow[]>;
  };
};

export type HotelReminderNotifyInput = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  hotelId: string;
  hotelName: string;
  rate: string | null;
  bookingDeadline: string;
  bookingUrl: string | null;
  daysBefore: number;
  registrationId: string;
  email: string;
  attendeeName: string;
};

export type HotelReminderNotifyResult = {
  sent: boolean;
  reason:
    | 'ok'
    | 'no_email'
    | 'opted_out'
    | 'registration_cancelled'
    | 'resend_unconfigured'
    | 'send_failed'
    | 'notify_threw';
};

/**
 * Treat these recipient/day outcomes as terminal skips and retry other failures after the scan.
 * Swallowing a provider error would lose the reminder because the deadline will no longer match
 * tomorrow.
 */
const TERMINAL_SKIP_REASONS = new Set<HotelReminderNotifyResult['reason']>([
  'no_email',
  'opted_out',
  'registration_cancelled',
  'resend_unconfigured',
]);

export type HotelReminderNotifier = (
  input: HotelReminderNotifyInput
) => Promise<HotelReminderNotifyResult>;

const EVENT_SELECT = {
  id: true,
  slug: true,
  name: true,
  pageConfig: { select: { travelContent: true } },
} as const;

const REGISTRATION_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
} as const;

/**
 * Email leg for one (hotel, registration) pair. Never throws — a bad
 * recipient must not abort the rest of the scan; the caller treats a thrown
 * error the same as `notify_threw` (see `runHotelDeadlineReminderScan`).
 */
export async function sendHotelDeadlineReminderEmail(
  input: HotelReminderNotifyInput
): Promise<HotelReminderNotifyResult> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    return { sent: false, reason: 'no_email' };
  }

  // Re-fetch registration status immediately before delivery because cancellation may occur after the
  // paged scan. A stale scan snapshot must not authorize an email.
  const registration = await (
    prisma as unknown as {
      registration: {
        findUnique: (args: unknown) => Promise<{ status: string } | null>;
      };
    }
  ).registration.findUnique({
    where: { id: input.registrationId },
    select: { status: true },
  });
  if (!registration || registration.status === 'CANCELLED') {
    return { sent: false, reason: 'registration_cancelled' };
  }

  const allowed = await canSend(
    email,
    'email',
    'event_updates',
    prisma as unknown as CommPreferenceDb
  );
  if (!allowed) {
    // PII hygiene: registrationId is enough to correlate in logs without
    // retaining the attendee's email address in opt-out log lines.
    log.info('[hotel-deadline-reminders] skipped — CommPreference opt-out', {
      arg0: JSON.stringify({ registrationId: input.registrationId }),
    });
    return { sent: false, reason: 'opted_out' };
  }

  if (!isResendConfigured()) {
    log.info('[hotel-deadline-reminders] Resend not configured; logging only', {
      arg0: JSON.stringify({
        eventId: input.eventId,
        hotelId: input.hotelId,
        registrationId: input.registrationId,
      }),
    });
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const subject = buildHotelDeadlineReminderSubject({
    hotelName: input.hotelName,
    eventName: input.eventName,
    daysBefore: input.daysBefore,
  });
  const { html, text } = buildHotelDeadlineReminderBodies({
    attendeeName: input.attendeeName,
    hotelName: input.hotelName,
    rate: input.rate,
    bookingDeadline: input.bookingDeadline,
    bookingUrl: input.bookingUrl,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    daysBefore: input.daysBefore,
  });

  // Deadline is a calendar date, so this key is unique per (hotel,
  // registration, day) — the same key on a same-day retry lets Resend's own
  // idempotency prevent a duplicate physical send.
  const dateStamp = new Date().toISOString().slice(0, 10);
  const delivery = await sendEmail({
    to: email,
    subject,
    html,
    text,
    idempotencyKey: `hotel-deadline-${input.hotelId}-${input.registrationId}-${dateStamp}`,
  });

  if (!delivery.success) {
    log.error(
      '[hotel-deadline-reminders] send failed',
      JSON.stringify({
        registrationId: input.registrationId,
        hotelId: input.hotelId,
        error: delivery.error,
      })
    );
    return { sent: false, reason: 'send_failed' };
  }

  return { sent: true, reason: 'ok' };
}

/**
 * Scan every actionable event page-by-page; for each, find hotel blocks due
 * for a reminder today and email every non-cancelled registration that is
 * opted in. Exported (with injectable deps) for unit tests.
 */
export async function runHotelDeadlineReminderScan(
  now: Date,
  deps: {
    db: HotelReminderScanDb;
    notify: HotelReminderNotifier;
    /**
     * Throttle this loop's send attempts against Resend's team-wide 10 requests/second limit,
     * defaulting to no delay for injected test dependencies. This delay is local to the loop.
     * Each send through sendEmail also awaits the shared waitForResendSendSlot() pacer, which
     * fails open on backend errors and after its retry limit; the aggregate cap is best-effort. Strict
     * cross-function enforcement remains deferred because it requires coordinated pacing that does
     * not fail open across concurrent workers.
     */
    throttleMs?: number;
  } = {
    db: prisma as unknown as HotelReminderScanDb,
    notify: sendHotelDeadlineReminderEmail,
    throttleMs: 210,
  }
): Promise<{
  eventsScanned: number;
  recipientsScanned: number;
  sent: number;
  skipped: number;
}> {
  const daysBefore = resolveHotelReminderDaysBefore();
  const throttleMs = deps.throttleMs ?? 0;

  let eventsScanned = 0;
  let recipientsScanned = 0;
  let sent = 0;
  let skipped = 0;
  // Distinct from `skipped`: a transient send failure (provider error, or
  // the notifier throwing) is NOT a terminal reason. Eligibility matches
  // exactly one calendar day, so silently swallowing these would lose the
  // reminder forever — thrown below so Inngest's function-level retry
  // picks the run back up (already-sent emails are protected from
  // duplicate delivery by their idempotency key).
  let transientFailures = 0;
  let eventCursor: string | null = null;

  for (;;) {
    const eventPage = await deps.db.event.findMany({
      where: {
        status: { notIn: ['CANCELLED', 'COMPLETED'] },
        pageConfig: { isNot: null },
      },
      select: EVENT_SELECT,
      orderBy: { id: 'asc' },
      take: REMINDER_EVENT_PAGE_SIZE,
      ...(eventCursor ? { cursor: { id: eventCursor }, skip: 1 } : {}),
    });
    if (eventPage.length === 0) break;
    eventCursor = eventPage[eventPage.length - 1].id;
    eventsScanned += eventPage.length;

    for (const event of eventPage) {
      const travelContent = parseTravelContent(event.pageConfig?.travelContent);
      const dueHotels = getHotelsDueForReminder(travelContent, now, daysBefore);
      if (dueHotels.length === 0) continue;

      let regCursor: string | null = null;
      for (;;) {
        const regPage = await deps.db.registration.findMany({
          where: { eventId: event.id, status: { not: 'CANCELLED' } },
          select: REGISTRATION_SELECT,
          orderBy: { id: 'asc' },
          take: REMINDER_REGISTRATION_PAGE_SIZE,
          ...(regCursor ? { cursor: { id: regCursor }, skip: 1 } : {}),
        });
        if (regPage.length === 0) break;
        regCursor = regPage[regPage.length - 1].id;

        for (const registration of regPage) {
          for (const hotel of dueHotels) {
            recipientsScanned += 1;
            const attendeeName = `${registration.firstName} ${registration.lastName}`
              .trim();

            let result: HotelReminderNotifyResult;
            try {
              result = await deps.notify({
                eventId: event.id,
                eventSlug: event.slug,
                eventName: event.name,
                hotelId: hotel.id,
                hotelName: hotel.name,
                rate: hotel.rate,
                // Non-null: getHotelsDueForReminder only returns hotels with
                // a valid bookingDeadline.
                bookingDeadline: hotel.bookingDeadline as string,
                bookingUrl: hotel.bookingUrl,
                daysBefore,
                registrationId: registration.id,
                email: registration.email,
                attendeeName,
              });
            } catch (error) {
              log.error(
                '[hotel-deadline-reminders] notifier threw',
                JSON.stringify({
                  registrationId: registration.id,
                  hotelId: hotel.id,
                  error: error instanceof Error ? error.message : 'unknown',
                })
              );
              result = { sent: false, reason: 'notify_threw' };
            }

            if (result.sent) {
              sent += 1;
            } else {
              skipped += 1;
              if (!TERMINAL_SKIP_REASONS.has(result.reason)) {
                transientFailures += 1;
              }
            }

            if (throttleMs > 0) {
              await sleep(throttleMs);
            }
          }
        }

        if (regPage.length < REMINDER_REGISTRATION_PAGE_SIZE) break;
      }
    }

    if (eventPage.length < REMINDER_EVENT_PAGE_SIZE) break;
  }

  if (transientFailures > 0) {
    log.error(
      '[hotel-deadline-reminders] transient failures — retrying run',
      JSON.stringify({ eventsScanned, recipientsScanned, sent, skipped, transientFailures })
    );
    throw new Error(
      `[hotel-deadline-reminders] ${transientFailures} reminder send(s) failed transiently (of ${recipientsScanned} attempted) — throwing so Inngest retries this run.`
    );
  }

  return { eventsScanned, recipientsScanned, sent, skipped };
}

export const hotelDeadlineReminderCron = inngest.createFunction(
  {
    id: HOTEL_DEADLINE_REMINDER_CRON_ID,
    triggers: { cron: '0 13 * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const now = new Date(nowIso);

    const result = await step.run('scan-and-notify', async () =>
      runHotelDeadlineReminderScan(now)
    );

    return { at: nowIso, ...result };
  }
);
