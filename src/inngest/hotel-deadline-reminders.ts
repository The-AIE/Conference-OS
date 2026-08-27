/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Hotel booking-deadline reminders (#9) — daily cron.
 *
 * Unlike session reminders (one Inngest sleep per signup), a hotel deadline
 * is organizer content shared by every registered attendee of an event, so
 * this runs as a daily scan: for every non-cancelled/completed event with
 * travel content, find hotel blocks whose deadline is exactly
 * `resolveHotelReminderDaysBefore()` days away today, then email every
 * non-cancelled registration that is opted into `event_updates` email
 * (`canSend`, the same gate session/project-task reminders use).
 *
 * A deadline matches on exactly one calendar day, so re-running the same day
 * (retry, overlapping cron) cannot re-select it tomorrow; the per-recipient
 * `sendEmail` idempotency key is the belt-and-suspenders guard against a
 * same-day double-send. No extra "already sent" tracking table is needed.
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
 * Reasons that mean "this recipient/day will never succeed" — never worth
 * an Inngest retry. Anything NOT in this set (a provider failure, in
 * practice) is treated as transient by `runHotelDeadlineReminderScan`,
 * which throws after the scan so the whole cron run retries rather than
 * silently losing the reminder (#9 round 2 review, blocking finding 3 —
 * eligibility matches exactly one calendar day, so a swallowed transient
 * failure could never be recovered tomorrow).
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

  // #9 round 2 review, blocking finding 2: the scan's registration query
  // runs once per page, but sends happen sequentially afterward — a
  // registration cancelled between that read and this send would otherwise
  // still get emailed. Re-check fresh, immediately before sending, the same
  // way session-reminders' email leg re-fetches its own signup row rather
  // than trusting the caller's earlier snapshot.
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
     * Delay between consecutive send attempts. Resend's default limit is 10
     * requests/second (team-wide), so without a floor here a big
     * due-hotel fan-out (sent sequentially) can burst well past that on
     * its own and start getting 429s (#9 round 2 review, blocking finding
     * 3). Defaults to 0 (no delay) when the caller injects its own deps —
     * tests intentionally opt out of the wait.
     *
     * Known limit (#9 round 3 review, non-blocking note — the 5 req/s
     * figure in an earlier version of this comment and in the linked
     * issue was stale; corrected here to Resend's documented 10 req/s):
     * that cap is team-wide, shared with every other Resend caller in the
     * app (session-reminders, morning-brief, attendee messages, etc.),
     * none of which coordinate a rate limit with each other today. This
     * throttle only bounds THIS function's own loop, so concurrent sends
     * elsewhere in the app can still collectively exceed the team limit.
     * A real fix needs one shared, cross-function limiter in front of
     * every Resend caller — a distinct, pre-existing infrastructure gap
     * this feature inherits rather than introduces. Tracked as a
     * follow-up rather than solved inline here (out of proportion for a
     * Tier A minimal-scope feature): The-AIE/conference-os#1607.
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
