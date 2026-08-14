/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest jobs for Beehiiv webinar attendance + recording pull (#470).
 *
 * 1. Cron (every 15 min): LIVE / recently windowed BEEHIIV sessions with
 *    externalId — fills metrics and optional SCHEDULED→LIVE.
 * 2. Event `virtual-session/attendance.sync`: on-demand or post-end fan-in
 *    for a single virtual session (or all when id omitted).
 *
 * When Beehiiv public API still marks get_attendance unsupported, the job
 * records skips and exits without failing the function (degrade cleanly).
 */

import { createLogger } from "@/lib/logger";
import { inngest } from "@/inngest/client";
import { createPrismaBeehiivAttendanceStore } from "@/lib/esp/beehiiv-attendance-store";
import { syncBeehiivAttendanceBatch } from "@/lib/esp/beehiiv-attendance-sync";
import { createBeehiivWebinarsClient } from "@/lib/esp/beehiiv-webinars";

const log = createLogger("inngest-beehiiv-attendance");

export const BEEHIIV_ATTENDANCE_SYNC_EVENT =
  "virtual-session/attendance.sync" as const;

export interface BeehiivAttendanceSyncEventData {
  virtualSessionId?: string;
  /** When true, only LIVE/recent windows (default for cron). */
  liveOrRecent?: boolean;
  allowLiveStatus?: boolean;
}

/**
 * Periodic pull for live / recently ended Beehiiv virtual sessions.
 * Safe no-op when credentials missing or attendance API unsupported.
 */
export const beehiivAttendanceCron = inngest.createFunction(
  {
    id: "beehiiv-attendance-cron",
    triggers: { cron: "*/15 * * * *" },
    retries: 2,
  },
  async ({ step }) => {
    return step.run("sync-live-or-recent", async () => {
      const result = await syncBeehiivAttendanceBatch({
        store: createPrismaBeehiivAttendanceStore(),
        client: createBeehiivWebinarsClient(),
        liveOrRecent: true,
        allowLiveStatus: true,
      });
      log.info("[beehiiv-attendance] cron", { arg0: JSON.stringify({
                  considered: result.considered,
                  synced: result.synced,
                  skipped: result.skipped,
                  errors: result.errors,
                }) });
      return result;
    });
  },
);

/**
 * On-demand / post-session attendance sync.
 * Send `{ name: "virtual-session/attendance.sync", data: { virtualSessionId } }`
 * after a session ends (or from organizer tooling once #468 links externalId).
 */
export const beehiivAttendanceOnDemand = inngest.createFunction(
  {
    id: "beehiiv-attendance-on-demand",
    triggers: { event: BEEHIIV_ATTENDANCE_SYNC_EVENT },
    retries: 3,
  },
  async ({ event, step }) => {
    const data = (event.data ?? {}) as BeehiivAttendanceSyncEventData;
    return step.run("sync-attendance", async () => {
      const result = await syncBeehiivAttendanceBatch({
        store: createPrismaBeehiivAttendanceStore(),
        client: createBeehiivWebinarsClient(),
        virtualSessionId: data.virtualSessionId,
        liveOrRecent: data.liveOrRecent ?? !data.virtualSessionId,
        allowLiveStatus: data.allowLiveStatus ?? true,
      });
      log.info("[beehiiv-attendance] on-demand", { arg0: JSON.stringify({
                  virtualSessionId: data.virtualSessionId ?? null,
                  considered: result.considered,
                  synced: result.synced,
                  skipped: result.skipped,
                  errors: result.errors,
                }) });
      return result;
    });
  },
);
