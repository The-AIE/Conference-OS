/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expiredTicketHolds } from "./expired-ticket-holds";
import { inngest } from "./client";
import { organizerEmailNotifications } from './organizer-email-notifications';
import { prisma } from "@/lib/db";
import { appError, mapDatabaseError } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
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
import { speakerInvitationReminderCron } from "./speaker-invitation-reminders";
import { dataSubjectRequestWatchdog } from "./data-subject-request-watchdog";
import { badgeScanOptOutRetry } from "./badge-scan-opt-out-retry";
import {
  communityPartnerInviteDelivery,
  communityPartnerInviteSweep,
} from "./community-partner-invite-delivery";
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

export const functions = [
  expiredTicketHolds,
  organizerEmailNotifications,
  heartbeat,
  meetupMemberDailySync,
  sessionSignupReminder,
  morningBriefCron,
  morningBriefRecipientSend,
  beehiivAttendanceCron,
  beehiivAttendanceOnDemand,
  webinarRegistrantPush,
  webinarRegistrantReconcile,
  webinarRegistrantDailyReconcile,
  // Reconcile refunds through the durable pending-refund sweep.
  pendingRefundReconcile,
  pendingRefundDailyReconcile,
  outboundLinkCheckWeekly,
  notFoundSpikeHourly,
  // Probe authenticated MCP tools/list to detect API outages.
  mcpSyntheticCheck,
  // Run inbound support, SLA, and idle-case workflows.
  supportCaseInboundWorkflows,
  supportSlaBreachCron,
  supportIdleCaseCron,
  // Send task reminders for eligible due dates.
  projectTaskDueReminderCron,
  // Recover reminder claims after exhausted delivery retries.
  projectTaskReminderWatchdogCron,
  // Scan hotel booking deadlines for attendee reminders.
  hotelDeadlineReminderCron,
  // Remind unanswered speaker invitations on day 3 and day 6.
  speakerInvitationReminderCron,
  // Detect data-subject requests stuck in PROCESSING.
  dataSubjectRequestWatchdog,
  // Deliver organizer broadcasts and detect stalled SENDING runs.
  broadcastDelivery,
  broadcastChunkDelivery,
  broadcastStuckSendingReconcile,
  broadcastStuckSendingCron,
  // #329 durable retry for a badge-scan opt-out lost at registration
  badgeScanOptOutRetry,
  // #891 invitations for approved community partner organizers
  communityPartnerInviteDelivery,
  communityPartnerInviteSweep,
];
