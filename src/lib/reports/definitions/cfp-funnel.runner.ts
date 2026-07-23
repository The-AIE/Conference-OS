/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildCfpFunnelRows } from "../program-report-rows";
import { dt, finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const [submissions, reviewers] = await Promise.all([
    prisma.cfpSubmission.findMany({
      where: { eventId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        trackPreference: true,
        status: true,
        session: { select: { track: { select: { name: true } } } },
        scores: {
          select: {
            id: true,
            reviewerClerkId: true,
            relevance: true,
            clarity: true,
            speakerCred: true,
            overall: true,
            createdAt: true,
          },
        },
      },
    }),
    prisma.cfpReviewer.findMany({
      where: { eventId, status: { not: "REMOVED" } },
      orderBy: [{ email: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        email: true,
        name: true,
        clerkUserId: true,
        status: true,
      },
    }),
  ]);

  const rows = buildCfpFunnelRows({
    submissions: submissions.map((submission) => ({
      id: submission.id,
      firstName: submission.firstName,
      lastName: submission.lastName,
      email: submission.email,
      talkTitle: submission.talkTitle,
      trackPreference: submission.trackPreference,
      status: submission.status,
      sessionTrackName: submission.session?.track?.name ?? null,
      scores: submission.scores,
    })),
    reviewers,
    view: filters.view || "Funnel by track",
    formatDate: (date) => dt(date, timezone),
  });

  return finalize(
    rows,
    submissions.length > REPORT_EXPORT_LIMIT ||
      reviewers.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
