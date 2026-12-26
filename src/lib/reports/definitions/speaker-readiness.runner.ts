/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import type { CfpStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { findVerifiedEmailsForUser } from "@/lib/identity/provider";
import { normalizeEmailAddress, normalizeVerifiedEmails } from "@/lib/identity/verified-emails";
import { logError } from "@/lib/logger";
import { boundTalkSession } from "@/lib/speaker-talk-identity";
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
      eventId: true,
      clerkUserId: true,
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
      sessionId: true,
      session: {
        select: {
          id: true,
          eventId: true,
          speakerName: true,
          speakerClerkUserId: true,
          slidesUrl: true,
          track: { select: { name: true } },
        },
      },
    },
  });

  // Only unclaimed proposals with an account-linked session need a provider
  // lookup. Share the result per report and bound concurrency on large exports.
  const ids = [...new Set(submissions.flatMap(({ clerkUserId, session, email }) =>
    !clerkUserId && session?.speakerClerkUserId && normalizeEmailAddress(email)
      ? [session.speakerClerkUserId] : [],
  ))];
  const verified = new Map<string, string[]>();
  const batchSize = 6;
  for (let i = 0; i < ids.length; i += batchSize) {
    await Promise.all(ids.slice(i, i + batchSize).map(async (id) => {
      try {
        verified.set(id, normalizeVerifiedEmails(await findVerifiedEmailsForUser(id)));
      } catch (error) {
        logError("Could not verify linked speaker for readiness report", error, {
          scope: "speaker-readiness",
        });
      }
    }));
  }

  const rows = buildSpeakerReadinessRows(
    submissions.map((submission) => {
      const linked = submission.session?.speakerClerkUserId;
      const email = normalizeEmailAddress(submission.email);
      const owner = submission.clerkUserId ??
        (linked && email && verified.get(linked)?.includes(email) ? linked : null);
      // An unknown owner must never match an account by display name alone.
      const session = linked && !owner ? null : boundTalkSession(
        { ...submission, clerkUserId: owner },
        submission.session,
      );
      return {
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
        sessionTrackName: session?.track?.name ?? null,
        sessionSlidesUrl: session?.slidesUrl ?? null,
      };
    }),
    { ready: filters.ready }
  );

  return finalize(rows, submissions.length > REPORT_EXPORT_LIMIT);
};

export default runner;
