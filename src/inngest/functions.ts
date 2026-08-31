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
import { mcpSyntheticCheck } from "./mcp-synthetic-check";
import { meetupMemberDailySync } from "./meetup-member-sync";
import {
  pendingRefundDailyReconcile,
  pendingRefundReconcile,
} from "./pending-refund-reconciliation";
import {
  supportCaseInboundWorkflows,
  supportIdleCaseCron,
  supportSlaBreachCron,
} from "./support-workflows";
import {
  projectTaskDueReminderCron,
  projectTaskReminderWatchdogCron,
} from "./project-task-reminders";
import { hotelDeadlineReminderCron } from "./hotel-deadline-reminders";
import { dataSubjectRequestWatchdog } from "./data-subject-request-watchdog";
import {
  broadcastChunkDelivery,
  broadcastDelivery,
  broadcastStuckSendingCron,
  broadcastStuckSendingReconcile,
} from "./broadcast-delivery";

const jobLog = createLogger("inngest");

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

const meetupDailySync = inngest.createFunction(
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
  // #1584 durable refund reconciliation sweep
  pendingRefundReconcile,
  pendingRefundDailyReconcile,
  outboundLinkCheckWeekly,
  notFoundSpikeHourly,
  // #1265 MCP authenticated tools/list synthetic probe
  mcpSyntheticCheck,
  // #879 support desk workflows
  supportCaseInboundWorkflows,
  supportSlaBreachCron,
  supportIdleCaseCron,
  // #972 Production Hub due-date reminders
  projectTaskDueReminderCron,
  // #1779 reminder-claim watchdog (exhausted-retry recovery)
  projectTaskReminderWatchdogCron,
  // #9 hotel booking-deadline reminders
  hotelDeadlineReminderCron,
  // #1608 stale DataSubjectRequest PROCESSING watchdog
  dataSubjectRequestWatchdog,
  // #1608 Finding 1 organizer broadcast delivery + stuck-SENDING watchdog
  broadcastDelivery,
  broadcastChunkDelivery,
  broadcastStuckSendingReconcile,
  broadcastStuckSendingCron,
];
