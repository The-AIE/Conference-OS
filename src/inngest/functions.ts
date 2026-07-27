/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { inngest } from "./client";
import { prisma } from "@/lib/db";
import { appError, mapDatabaseError } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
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
import {
  webinarRegistrantDailyReconcile,
  webinarRegistrantPush,
  webinarRegistrantReconcile,
} from "./webinar-registrant-sync";
import {
  notFoundSpikeHourly,
  outboundLinkCheckWeekly,
} from "./link-check";
import {
  lumaGuestImportCron,
  lumaGuestImportOnDemand,
} from "./luma-guest-import";

const jobLog = createLogger("inngest");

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
      try {
        return await prisma.domainEvent.create({
          data: {
            name: "app.health.heartbeat",
            payload: { source: "inngest", at: new Date().toISOString() },
            actorType: "SYSTEM",
            dispatchedAt: new Date(),
          },
        });
      } catch (error) {
        const mapped =
          mapDatabaseError(error) ??
          appError("ERR_JOB_001", {
            message: "Heartbeat domain event write failed",
            cause: error,
          });
        jobLog.appError(mapped, { functionId: "app-health-heartbeat" });
        throw mapped;
      }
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
    return step.run("sync-meetup-events", async () => {
      try {
        return await syncMeetupEvents();
      } catch (error) {
        const mapped =
          mapDatabaseError(error) ??
          appError("ERR_JOB_001", {
            message: "Meetup daily sync failed",
            cause: error,
          });
        jobLog.appError(mapped, { functionId: "meetup-daily-sync" });
        throw mapped;
      }
    });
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
  webinarRegistrantPush,
  webinarRegistrantReconcile,
  webinarRegistrantDailyReconcile,
  outboundLinkCheckWeekly,
  notFoundSpikeHourly,
  lumaGuestImportCron,
  lumaGuestImportOnDemand,
];
