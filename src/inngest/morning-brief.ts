/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Run hourly to find published events within their local date window at MORNING_BRIEF_LOCAL_HOUR
 * (default 7), then enqueue chunked morning-brief/recipient.send events through the durable
 * reminder pattern. Delivery respects quiet hours and event_updates preferences, using Resend and
 * optional Twilio with attendee smsConsent required.
 */

import { StepError } from 'inngest';
import { SPONSOR_VERIFICATION_UNAVAILABLE } from '@/lib/sponsor-brief-access';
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
      const listId = `list-recipients-${event.id}`;
      let recipients: MorningBriefRecipientData[];
      try {
        recipients = await step.run(listId, () => listMorningBriefRecipients(event, now));
      } catch (error) {
        // Only the SDK's exhausted step may fall back. A live lookup failure
        // must reach Inngest first so the original recipient step can retry.
        if (!(error instanceof StepError) || error.stepId !== listId ||
            error.message !== SPONSOR_VERIFICATION_UNAVAILABLE) throw error;
        recipients = await step.run(`list-non-sponsor-recipients-${event.id}`, () => {
          log.warn('Sponsor verification retries exhausted. Skipping sponsor briefs for this event.', {
            eventId: event.id,
          });
          return listMorningBriefRecipients(event, now, { skipSponsors: true });
        });
      }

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
