/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sync Meetup member links, attendance, and karma idempotently. Skip safely when
 * MEETUP_ACCESS_TOKEN is absent or no users have linked accounts.
 */

import { inngest } from "@/inngest/client";
import { createLogger } from "@/lib/logger";
import { syncLinkedMeetupMembers } from "@/lib/meetup-member-link";

const jobLog = createLogger("inngest-meetup-member-sync");

/** Daily member/attendance refresh (13:30 UTC — after meetup event iCal sync). */
export const meetupMemberDailySync = inngest.createFunction(
  {
    id: "meetup-member-daily-sync",
    triggers: { cron: "30 13 * * *" },
    retries: 2,
  },
  async ({ step }) => {
    const result = await step.run("sync-meetup-member-links", async () => {
      return syncLinkedMeetupMembers();
    });

    jobLog.info("meetup_member_daily_sync", {
      scope: "inngest-meetup-member-sync",
      proConfigured: result.proConfigured,
      considered: result.considered,
      refreshed: result.refreshed,
      skipped: result.skipped,
      errored: result.errored,
      memberKarma: result.memberKarma,
      attendanceKarma: result.attendanceKarma,
    });

    return result;
  }
);
