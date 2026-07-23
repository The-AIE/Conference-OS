/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type { CfpStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { buildSpeakerReadinessRows } from "../program-report-rows";
import { finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const READY_STATUSES: CfpStatus[] = ["ACCEPTED", "CONFIRMED", "NO_SHOW"];

const runner: ReportRunner = async ({ eventId, filters }) => {
  const statusFilter = filters.status
    ? (filters.status as CfpStatus)
    : undefined;

  const submissions = await prisma.cfpSubmission.findMany({
    where: {
      eventId,
      status: statusFilter ? statusFilter : { in: READY_STATUSES },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      talkTitle: true,
      trackPreference: true,
      status: true,
      bio: true,
      photoUrl: true,
      slidesUrl: true,
      avNeeds: true,
      session: {
        select: {
          slidesUrl: true,
          track: { select: { name: true } },
        },
      },
    },
  });

  const rows = buildSpeakerReadinessRows(
    submissions.map((submission) => ({
      id: submission.id,
      firstName: submission.firstName,
      lastName: submission.lastName,
      email: submission.email,
      talkTitle: submission.talkTitle,
      trackPreference: submission.trackPreference,
      status: submission.status,
      bio: submission.bio,
      photoUrl: submission.photoUrl,
      slidesUrl: submission.slidesUrl,
      avNeeds: submission.avNeeds,
      sessionTrackName: submission.session?.track?.name ?? null,
      sessionSlidesUrl: submission.session?.slidesUrl ?? null,
    })),
    { ready: filters.ready }
  );

  return finalize(rows, submissions.length > REPORT_EXPORT_LIMIT);
};

export default runner;
