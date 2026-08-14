/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest: role-aware morning brief fan-out (#68 / B27).
 *
 * Hourly cron finds published events whose local day is within the event
 * window and whose local hour matches MORNING_BRIEF_LOCAL_HOUR (default 7).
 * Fans out one `morning-brief/recipient.send` event per recipient (chunked),
 * reusing the same durable queue pattern as session reminders (B26).
 *
 * Delivery respects quiet hours, CommPreference event_updates, Resend, and
 * optional Twilio SMS (+ smsConsent for attendees).
 */

import { createLogger } from "@/lib/logger";
import { inngest } from '@/inngest/client';
import {
  listEventsForMorningBrief,
  listMorningBriefRecipients,
  type EventBriefContext,
} from '@/lib/morning-brief-data';
import { sendMorningBriefToRecipient } from '@/lib/morning-brief-dispatch';
import {
  MORNING_BRIEF_CRON_ID,
  MORNING_BRIEF_RECIPIENT,
  shouldSendMorningBriefNow,
  type MorningBriefRecipientData,
} from '@/lib/morning-brief';

const log = createLogger("inngest-morning-brief");

/** Recipients per Inngest send batch (stay under payload limits). */
const RECIPIENT_CHUNK = 50;

function toIso(value: Date | string): string {
  if (typeof value === 'string') return value;
  return value.toISOString();
}

export type MorningBriefRecipientEventData = {
  /** Stable key for Inngest idempotency (event+email+day). */
  idempotencyKey: string;
  recipient: MorningBriefRecipientData;
  event: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    startDate: string;
    endDate: string;
    status: string;
    cfpCloseDate: string | null;
  };
};

/**
 * Hourly: for each live event in its morning hour, list recipients and fan out.
 */
export const morningBriefCron = inngest.createFunction(
  {
    id: MORNING_BRIEF_CRON_ID,
    triggers: { cron: '0 * * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const now = new Date(nowIso);

    const events = await step.run('list-live-events', async () => {
      return listEventsForMorningBrief(now);
    });

    const dueEvents = events.filter((e) =>
      shouldSendMorningBriefNow(now, e.timezone || 'UTC')
    );

    if (dueEvents.length === 0) {
      return {
        at: nowIso,
        eventsConsidered: events.length,
        eventsDue: 0,
        recipientsQueued: 0,
      };
    }

    let recipientsQueued = 0;

    for (const event of dueEvents) {
      const recipients = await step.run(
        `list-recipients-${event.id}`,
        async () => listMorningBriefRecipients(event, now)
      );

      const startDate = toIso(event.startDate);
      const endDate = toIso(event.endDate);
      const cfpCloseDate = event.cfpCloseDate
        ? toIso(event.cfpCloseDate)
        : null;

      for (let i = 0; i < recipients.length; i += RECIPIENT_CHUNK) {
        const chunk = recipients.slice(i, i + RECIPIENT_CHUNK);
        const eventsPayload = chunk.map((recipient) => ({
          name: MORNING_BRIEF_RECIPIENT,
          data: {
            idempotencyKey: `${event.id}:${recipient.email}:${recipient.dayKey}`,
            recipient,
            event: {
              id: event.id,
              name: event.name,
              slug: event.slug,
              timezone: event.timezone,
              startDate,
              endDate,
              status: event.status,
              cfpCloseDate,
            },
          } satisfies MorningBriefRecipientEventData,
        }));

        await step.sendEvent(`fan-out-${event.id}-${i}`, eventsPayload);
        recipientsQueued += chunk.length;
      }
    }

    log.info('[morning-brief] cron fan-out', { arg0: JSON.stringify({
              at: nowIso,
              eventsConsidered: events.length,
              eventsDue: dueEvents.length,
              recipientsQueued,
            }) });

    return {
      at: nowIso,
      eventsConsidered: events.length,
      eventsDue: dueEvents.length,
      recipientsQueued,
    };
  }
);

/**
 * Per-recipient send: assemble role content + email (+ optional SMS).
 * Idempotency via Resend key (day × event × email × role).
 */
export const morningBriefRecipientSend = inngest.createFunction(
  {
    id: 'morning-brief-recipient-send',
    triggers: { event: MORNING_BRIEF_RECIPIENT },
    retries: 3,
    // One run per event+email+day.
    idempotency: 'event.data.idempotencyKey',
  },
  async ({ event, step }) => {
    const data = event.data as MorningBriefRecipientEventData;
    const { recipient } = data;

    // Rehydrate Date fields after JSON serialization through Inngest.
    const eventCtx: EventBriefContext = {
      id: data.event.id,
      name: data.event.name,
      slug: data.event.slug,
      timezone: data.event.timezone,
      startDate: new Date(data.event.startDate),
      endDate: new Date(data.event.endDate),
      status: data.event.status,
      cfpCloseDate: data.event.cfpCloseDate
        ? new Date(data.event.cfpCloseDate)
        : null,
    };

    const outcome = await step.run('send-brief', async () => {
      return sendMorningBriefToRecipient(recipient, eventCtx, new Date());
    });

    return outcome;
  }
);
