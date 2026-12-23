/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import type { CfpStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { findVerifiedEmailsForUser } from "@/lib/identity/provider";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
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
          title: true,
          speakerName: true,
          speakerClerkUserId: true,
          slidesUrl: true,
          track: { select: { name: true } },
        },
      },
    },
  });

  const linkedAccountEmails = new Map<string, string[] | null>();
  async function emailsForLinkedAccount(userId: string): Promise<string[] | null> {
    if (linkedAccountEmails.has(userId)) {
      return linkedAccountEmails.get(userId) ?? null;
    }
    try {
      const emails = await findVerifiedEmailsForUser(userId);
      linkedAccountEmails.set(userId, emails);
      return emails;
    } catch (error) {
      logError(
        "Speaker readiness report could not read a linked speaker account",
        error,
        { scope: "speaker-readiness" },
      );
      linkedAccountEmails.set(userId, null);
      return null;
    }
  }

  const rows = buildSpeakerReadinessRows(
    await Promise.all(submissions.map(async (submission) => {
      let talkAccount = submission.clerkUserId;
      const talkEmail = normalizeEmailAddress(submission.email);
      if (
        !talkAccount &&
        submission.session?.speakerClerkUserId &&
        talkEmail
      ) {
        const emails = await emailsForLinkedAccount(
          submission.session.speakerClerkUserId,
        );
        if (emails?.includes(talkEmail)) {
          talkAccount = submission.session.speakerClerkUserId;
        }
      }
      const session = boundTalkSession(
        { ...submission, clerkUserId: talkAccount },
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
    })),
    { ready: filters.ready }
  );

  return finalize(rows, submissions.length > REPORT_EXPORT_LIMIT);
};

export default runner;
