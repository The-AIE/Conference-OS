/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildSessionPopularityRows } from "../program-report-rows";
import { dt, finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const sessions = await prisma.session.findMany({
    where: {
      eventId,
      ...(filters.published === "Yes"
        ? { isPublished: true }
        : filters.published === "No"
          ? { isPublished: false }
          : {}),
    },
    orderBy: [{ startTime: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      title: true,
      startTime: true,
      sessionType: true,
      isPublished: true,
      capacityOverride: true,
      track: { select: { name: true } },
      room: { select: { name: true, capacity: true } },
      signups: {
        select: { status: true },
      },
    },
  });

  const rows = buildSessionPopularityRows(
    sessions.map((session) => ({
      id: session.id,
      title: session.title,
      startTimeLabel: dt(session.startTime, timezone),
      sessionType: session.sessionType,
      isPublished: session.isPublished,
      capacityOverride: session.capacityOverride,
      trackName: session.track?.name ?? null,
      roomName: session.room?.name ?? null,
      roomCapacity: session.room?.capacity ?? null,
      signups: session.signups,
    })),
    { overCapacity: filters.overCapacity }
  );

  return finalize(rows, sessions.length > REPORT_EXPORT_LIMIT);
};

export default runner;
