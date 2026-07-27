/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest: idempotent Meetup member-link + attendance → karma sync (#279).
 * Safe no-op when MEETUP_ACCESS_TOKEN is unset or no users have linked.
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
