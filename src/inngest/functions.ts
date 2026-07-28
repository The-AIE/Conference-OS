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
import { meetupMemberDailySync } from "./meetup-member-sync";
import {
  supportCaseInboundWorkflows,
  supportIdleCaseCron,
  supportSlaBreachCron,
} from "./support-workflows";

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
 * Daily sync of the all-things-ai-live Meetup group's events into
 * MeetupEvent (public iCal feed — see src/lib/meetup.ts). Also reachable
 * via POST /api/meetup/sync (admin or CRON_SECRET).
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
  meetupMemberDailySync,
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
  // #879 support desk workflows
  supportCaseInboundWorkflows,
  supportSlaBreachCron,
  supportIdleCaseCron,
];
