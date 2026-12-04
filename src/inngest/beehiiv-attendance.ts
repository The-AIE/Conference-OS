/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Poll live or recently ended Beehiiv sessions every 15 minutes and allow on-demand
 * attendance/recording sync. Record unsupported attendance API operations as skips rather than
 * failing the job.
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
 * Trigger virtual-session/attendance.sync after a session ends or from organizer tooling with a
 * linked externalId. Supplying virtualSessionId targets one session; omitting it requests all
 * eligible sessions.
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
