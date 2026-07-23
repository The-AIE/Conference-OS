/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type {
  BroadcastChannel,
  BroadcastStatus,
  Prisma,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import { buildBroadcastPerformanceRows } from "../comms-report-rows";
import { dt, finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

function parseDayStart(value: string | undefined): Date | null {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseDayEnd(value: string | undefined): Date | null {
  if (!value) return null;
  const d = new Date(`${value}T23:59:59.999Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const from = parseDayStart(filters.from);
  const to = parseDayEnd(filters.to);

  const where: Prisma.BroadcastWhereInput = {
    eventId,
    ...(filters.channel
      ? { channel: filters.channel as BroadcastChannel }
      : {}),
    ...(filters.status ? { status: filters.status as BroadcastStatus } : {}),
    ...((from || to) && {
      OR: [
        {
          sentAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        },
        // Drafts never sent: match createdAt when sentAt is null.
        {
          sentAt: null,
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        },
      ],
    }),
  };

  const broadcasts = await prisma.broadcast.findMany({
    where,
    orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      channel: true,
      subject: true,
      audienceLabel: true,
      recipientCount: true,
      emailSent: true,
      smsSent: true,
      failedCount: true,
      status: true,
      sentAt: true,
      createdAt: true,
    },
  });

  if (broadcasts.length === 0) {
    return finalize([]);
  }

  const broadcastIds = broadcasts.map((b) => b.id);
  const recipients = await prisma.broadcastRecipient.findMany({
    where: { broadcastId: { in: broadcastIds } },
    select: {
      broadcastId: true,
      channel: true,
      status: true,
      error: true,
    },
  });

  const rows = buildBroadcastPerformanceRows(broadcasts, recipients, (date) =>
    dt(date, timezone)
  );

  return finalize(rows, broadcasts.length > REPORT_EXPORT_LIMIT);
};

export default runner;
