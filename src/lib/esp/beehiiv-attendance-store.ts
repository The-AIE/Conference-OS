/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Prisma-backed store for Beehiiv attendance sync (#470).
 */

import type { VirtualSessionStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import type {
  BeehiivAttendanceSyncStore,
  RegistrationAttendanceUpdate,
  SessionAttendanceUpdate,
  VirtualSessionAttendanceTarget,
} from "@/lib/esp/beehiiv-attendance-sync";

/** How far after endTime we still poll for recording / late attendance. */
const POST_END_GRACE_MS = 48 * 60 * 60 * 1000;
/** How far before startTime we include a session in the live/recent window. */
const PRE_START_LEAD_MS = 30 * 60 * 1000;

export function createPrismaBeehiivAttendanceStore(): BeehiivAttendanceSyncStore {
  return {
    async listBeehiivSessions(options = {}) {
      const now = options.now ?? new Date();
      const where: {
        provider: "BEEHIIV";
        id?: string;
        externalId?: { not: null };
        status?: { not: "CANCELLED" };
        OR?: Array<Record<string, unknown>>;
      } = {
        provider: "BEEHIIV",
        externalId: { not: null },
        status: { not: "CANCELLED" },
      };

      if (options.virtualSessionId) {
        where.id = options.virtualSessionId;
        delete where.externalId;
        delete where.status;
      } else if (options.liveOrRecent) {
        const windowStart = new Date(now.getTime() - POST_END_GRACE_MS);
        const windowEnd = new Date(now.getTime() + PRE_START_LEAD_MS);
        where.OR = [
          { status: "LIVE" },
          {
            status: { in: ["SCHEDULED", "ENDED"] },
            session: {
              endTime: { gte: windowStart },
              startTime: { lte: windowEnd },
            },
          },
          // Recently ended sessions still missing recording
          {
            status: "ENDED",
            recordingUrl: null,
            session: {
              endTime: {
                gte: new Date(now.getTime() - POST_END_GRACE_MS),
                lte: now,
              },
            },
          },
        ];
      }

      const rows = await prisma.virtualSession.findMany({
        where,
        select: {
          id: true,
          provider: true,
          externalId: true,
          status: true,
          recordingUrl: true,
          attendeeCount: true,
          peakConcurrent: true,
          avgWatchTime: true,
          registrations: {
            select: {
              id: true,
              email: true,
              externalId: true,
              joinedAt: true,
              leftAt: true,
              watchTimeSeconds: true,
            },
          },
        },
      });

      return rows.map(
        (row): VirtualSessionAttendanceTarget => ({
          id: row.id,
          provider: row.provider,
          externalId: row.externalId,
          status: row.status,
          recordingUrl: row.recordingUrl,
          attendeeCount: row.attendeeCount,
          peakConcurrent: row.peakConcurrent,
          avgWatchTime: row.avgWatchTime,
          registrations: row.registrations,
        }),
      );
    },

    async updateRegistration(id, data: RegistrationAttendanceUpdate) {
      await prisma.virtualRegistration.update({
        where: { id },
        data: {
          ...(data.joinedAt !== undefined && { joinedAt: data.joinedAt }),
          ...(data.leftAt !== undefined && { leftAt: data.leftAt }),
          ...(data.watchTimeSeconds !== undefined && {
            watchTimeSeconds: data.watchTimeSeconds,
          }),
          ...(data.externalId !== undefined && { externalId: data.externalId }),
        },
      });
    },

    async updateSession(id, data: SessionAttendanceUpdate) {
      await prisma.virtualSession.update({
        where: { id },
        data: {
          ...(data.attendeeCount !== undefined && {
            attendeeCount: data.attendeeCount,
          }),
          ...(data.peakConcurrent !== undefined && {
            peakConcurrent: data.peakConcurrent,
          }),
          ...(data.avgWatchTime !== undefined && {
            avgWatchTime: data.avgWatchTime,
          }),
          ...(data.recordingUrl !== undefined && {
            recordingUrl: data.recordingUrl,
          }),
          ...(data.status !== undefined && {
            status: data.status as VirtualSessionStatus,
          }),
        },
      });
    },
  };
}
