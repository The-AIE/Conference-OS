/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildSessionFeedbackScorecardRows } from "../program-report-rows";
import { dt, finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const sessions = await prisma.session.findMany({
    where: { eventId },
    orderBy: [{ startTime: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      title: true,
      speakerName: true,
      startTime: true,
      track: { select: { name: true } },
      room: { select: { name: true } },
      speakers: {
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
        select: { name: true },
      },
      reviews: {
        select: {
          rating: true,
          status: true,
          isHighlighted: true,
        },
      },
    },
  });

  const rows = buildSessionFeedbackScorecardRows(
    sessions.map((session) => ({
      id: session.id,
      title: session.title,
      speakerName: session.speakerName,
      speakerNames: session.speakers.map((s) => s.name),
      startTimeLabel: dt(session.startTime, timezone),
      trackName: session.track?.name ?? null,
      roomName: session.room?.name ?? null,
      reviews: session.reviews,
    })),
    { hasReviews: filters.hasReviews }
  );

  return finalize(rows, sessions.length > REPORT_EXPORT_LIMIT);
};

export default runner;
