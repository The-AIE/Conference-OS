/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  dt,
  finalize,
  QUERY_LIMIT,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT, type ReportRow } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const [submissions, sessions] = await Promise.all([
    prisma.cfpSubmission.findMany({
      where: { eventId, status: { in: ["ACCEPTED", "CONFIRMED"] } },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        jobTitle: true,
        organization: true,
        talkTitle: true,
        status: true,
        session: {
          select: {
            title: true,
            startTime: true,
            isPublished: true,
            track: { select: { name: true } },
            room: { select: { name: true } },
          },
        },
      },
    }),
    prisma.session.findMany({
      where: { eventId, cfpSubmission: { is: null } },
      orderBy: [{ startTime: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        title: true,
        speakerName: true,
        speakerTitle: true,
        speakerCompany: true,
        startTime: true,
        isPublished: true,
        track: { select: { name: true } },
        room: { select: { name: true } },
        speakers: {
          orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
          select: { id: true, name: true, title: true, company: true },
        },
      },
    }),
  ]);

  const rows: ReportRow[] = submissions.map((submission) => ({
    __rowId: `cfp:${submission.id}`,
    speaker: `${submission.firstName} ${submission.lastName}`.trim(),
    email: submission.email,
    title: submission.jobTitle ?? "",
    company: submission.organization ?? "",
    session: submission.session?.title ?? submission.talkTitle,
    track: submission.session?.track?.name ?? "",
    room: submission.session?.room?.name ?? "",
    startTime: submission.session
      ? dt(submission.session.startTime, timezone)
      : "",
    status: submission.status,
    published: submission.session?.isPublished ? "Yes" : "No",
  }));

  for (const session of sessions) {
    const people =
      session.speakers.length > 0
        ? session.speakers.map((speaker) => ({
            id: speaker.id,
            name: speaker.name,
            title: speaker.title,
            company: speaker.company,
          }))
        : session.speakerName
          ? [
              {
                id: "primary",
                name: session.speakerName,
                title: session.speakerTitle,
                company: session.speakerCompany,
              },
            ]
          : [];
    for (const person of people) {
      rows.push({
        __rowId: `session:${session.id}:${person.id}`,
        speaker: person.name,
        email: "",
        title: person.title ?? "",
        company: person.company ?? "",
        session: session.title,
        track: session.track?.name ?? "",
        room: session.room?.name ?? "",
        startTime: dt(session.startTime, timezone),
        status: "SCHEDULED",
        published: session.isPublished ? "Yes" : "No",
      });
    }
  }

  const filtered = filters.published
    ? rows.filter((row) => row.published === filters.published)
    : rows;
  return finalize(
    filtered,
    submissions.length > REPORT_EXPORT_LIMIT ||
      sessions.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
