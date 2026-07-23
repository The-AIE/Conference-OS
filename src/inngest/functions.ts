/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { inngest } from "./client";
import { prisma } from "@/lib/db";
import { syncMeetupEvents } from "@/lib/meetup";
import {
  beehiivAttendanceCron,
  beehiivAttendanceOnDemand,
} from "./beehiiv-attendance";
import {
  morningBriefCron,
  morningBriefRecipientSend,
} from "./morning-brief";
import { sessionSignupReminder } from "./session-reminders";

/**
 * Hello-world / infra-check function (NEXT.md 1.6). Runs hourly and writes
 * a DomainEvent row via the transactional-outbox model (schema-delta §G)
 * so we have a cheap, always-on signal that the Inngest wiring (cron
 * trigger → function execution → DB write) is actually working end to end.
 */
export const heartbeat = inngest.createFunction(
  { id: "app-health-heartbeat", triggers: { cron: "0 * * * *" } },
  async ({ step }) => {
    const event = await step.run("write-domain-event", async () => {
      return prisma.domainEvent.create({
        data: {
          name: "app.health.heartbeat",
          payload: { source: "inngest", at: new Date().toISOString() },
          actorType: "SYSTEM",
          dispatchedAt: new Date(),
        },
      });
    });

    return { domainEventId: event.id };
  }
);

/**
 * Workstream D: daily sync of the all-things-ai-live Meetup group's
 * events into MeetupEvent (via the group's public iCal feed — Meetup's
 * GraphQL API needs a Pro subscription Mark doesn't have; see
 * src/lib/meetup.ts). Runs once a day; also reachable synchronously via
 * POST /api/meetup/sync for admin-triggered or CRON_SECRET-authenticated
 * runs.
 */
export const meetupDailySync = inngest.createFunction(
  { id: "meetup-daily-sync", triggers: { cron: "0 13 * * *" } },
  async ({ step }) => {
    return step.run("sync-meetup-events", async () => syncMeetupEvents());
  }
);

export const functions = [
  heartbeat,
  meetupDailySync,
  sessionSignupReminder,
  morningBriefCron,
  morningBriefRecipientSend,
  beehiivAttendanceCron,
  beehiivAttendanceOnDemand,
];
