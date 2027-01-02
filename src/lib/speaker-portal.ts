/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { findIdsMatchingVerifiedEmails } from "@/lib/identity/verified-email-match";
import {
  actorVerifiedEmails,
  normalizeEmailAddress,
} from "@/lib/identity/verified-emails";
import type { IdentityActor } from "@/lib/identity/types";
import { logError } from "@/lib/logger";
import {
  speakerInvitationState,
  speakerResponsePath,
  type InvitationState,
} from "@/lib/speaker-invitation";
import { resolvePublicSpeakerShareKitHref } from "@/lib/speaker-public-share-kit";
import { speakerInvitationResponseOpen } from "@/lib/speaker-response";
import { boundTalkSession } from "@/lib/speaker-talk-identity";
import { buildSpeakerSuccessChecklist } from "@/lib/success-checklists";
import type { SuccessChecklist } from "@/lib/success-checklists";

/**
 * Load every accepted or confirmed talk the signed-in actor owns, plus
 * verified-email matches that are still unclaimed. Never claim a submission
 * on read: claiming stays on /profile.
 */

const ELIGIBLE_STATUSES = ["ACCEPTED", "CONFIRMED"] as const;

export type SpeakerPortalActor = Pick<
  IdentityActor,
  "id" | "email" | "verifiedEmails"
>;

export type SpeakerPortalTalk = {
  id: string;
  talkTitle: string;
  status: string;
  photoUrl: string | null;
  event: { name: string; slug: string };
  invitation: InvitationState;
  responsePath: string;
  canRespond: boolean;
  responseBlockedReason: "demo" | "unverified-email" | "organizer" | null;
  checklist: SuccessChecklist;
};

/** A request-scoped lookup for the two portal reads. Writes always query
 * speakerPortalSubmissionWhere directly for a fresh ownership predicate. */
export const speakerPortalReadAccess = cache(async (actor: SpeakerPortalActor) => {
  const verifiedEmails = actorVerifiedEmails(actor);
  const { where, partial } = await resolveSubmissionAccess(actor);
  // Recheck the current address in case it changed after the ID lookup.
  function owns(row: { clerkUserId: string | null; email: string }) {
    if (row.clerkUserId !== null) return row.clerkUserId === actor.id;
    if (partial) return false;
    const email = normalizeEmailAddress(row.email);
    return email !== null && verifiedEmails.includes(email);
  }
  return { where, owns, verifiedEmails, partial };
});

/**
 * Owned rows, plus unclaimed rows whose stored email literally matches a
 * verified address. Never include another account's claimed submission.
 */
export async function speakerPortalSubmissionWhere(
  actor: SpeakerPortalActor,
): Promise<Prisma.CfpSubmissionWhereInput> {
  return (await resolveSubmissionAccess(actor)).where;
}

async function resolveSubmissionAccess(
  actor: SpeakerPortalActor,
): Promise<{ where: Prisma.CfpSubmissionWhereInput; partial: boolean }> {
  const owned = { clerkUserId: actor.id };
  let unownedMatchIds: string[] = [];
  try {
    unownedMatchIds = await findIdsMatchingVerifiedEmails(
      "cfpSubmission",
      actorVerifiedEmails(actor),
    );
  } catch (error) {
    logError(
      "Speaker portal verified-email lookup failed; showing account-linked submissions only",
      error,
    );
    return { where: owned, partial: true };
  }
  if (unownedMatchIds.length === 0) return { where: owned, partial: false };
  return {
    where: { OR: [owned, { id: { in: unownedMatchIds }, clerkUserId: null }] },
    partial: false,
  };
}

function invitationForTalk(
  talk: {
    id: string;
    status: string;
    email: string;
    eventId: string;
  },
  comm: {
    sentAt: Date | null;
    status: string;
    recipientEmail: string;
    eventId: string;
    commType: string;
  } | null,
  now: Date,
): InvitationState {
  if (
    !comm ||
    comm.commType !== "CFP_ACCEPTED" ||
    comm.eventId !== talk.eventId ||
    comm.recipientEmail.toLowerCase() !== talk.email.toLowerCase()
  ) {
    return { state: "inactive" };
  }
  return speakerInvitationState(
    {
      sentAt: comm.sentAt,
      status: comm.status,
      submissionStatus: talk.status,
    },
    now,
  );
}

/**
 * Every eligible talk for this actor, each with its own event, checklist,
 * status, response deadline, and headshot fields. Read-only.
 */
export async function loadSpeakerPortalTalks(
  actor: SpeakerPortalActor,
  now: Date = new Date(),
): Promise<SpeakerPortalTalk[]> {
  const { where, owns, verifiedEmails } = await speakerPortalReadAccess(actor);
  const submissions = await prisma.cfpSubmission.findMany({
    where: {
      status: { in: [...ELIGIBLE_STATUSES] },
      ...where,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      eventId: true,
      clerkUserId: true,
      firstName: true,
      lastName: true,
      email: true,
      talkTitle: true,
      status: true,
      bio: true,
      photoUrl: true,
      slidesUrl: true,
      avNeeds: true,
      sessionId: true,
      coPresentersJson: true,
      event: { select: { name: true, slug: true, demoMode: true, startDate: true } },
      session: {
        select: {
          id: true,
          eventId: true,
          title: true,
          speakerName: true,
          speakerClerkUserId: true,
          startTime: true,
          slidesUrl: true,
          speakers: { select: { id: true, name: true, clerkUserId: true } },
        },
      },
      commsLog: {
        where: { commType: "CFP_ACCEPTED", id: { startsWith: "cfp-accepted-" } },
        select: {
          id: true,
          sentAt: true,
          status: true,
          recipientEmail: true,
          eventId: true,
          commType: true,
        },
      },
    },
  });

  const visible = submissions.filter(owns);

  return Promise.all(
    visible.map(async (submission) => {
      const session = boundTalkSession(
        {
          ...submission,
          // Fill an unclaimed talk with the signed-in account, the same way
          // the invitation loader does. A foreign speakerClerkUserId fails
          // the account check before any name match. The viewer's own linked
          // session stays bound after a rename. A session with no linked
          // account may still name-match.
          clerkUserId: submission.clerkUserId ?? actor.id,
        },
        submission.session,
      );
      const window = invitationForTalk(
        submission,
        // Use the same notice as the response page and reminder scan. A later
        // communication cannot reopen the seven-day window for this talk.
        submission.commsLog.find(
          (notice) => notice.id === `cfp-accepted-${submission.id}`,
        ) ?? null,
        now,
      );
      const eventStarted = !(submission.event.startDate > now);
      const invitation =
        eventStarted && window.state === "pending"
          ? { state: "inactive" as const }
          : window;
      const talkEmail = normalizeEmailAddress(submission.email);
      const emailVerified = Boolean(
        talkEmail && verifiedEmails.includes(talkEmail),
      );
      const pendingAccepted =
        submission.status === "ACCEPTED" && invitation.state === "pending";
      const responseOpen = speakerInvitationResponseOpen(
        submission,
        submission.session
          ? {
              ...submission.session,
              speakers: submission.session.speakers ?? [],
            }
          : null,
        actor.id,
        submission.event.startDate,
        now,
      );
      const canRespond =
        pendingAccepted &&
        !submission.event.demoMode &&
        emailVerified &&
        responseOpen;
      const responseBlockedReason = !pendingAccepted || canRespond
        ? null
        : submission.event.demoMode
          ? "demo"
          : !emailVerified
            ? "unverified-email"
            : "organizer";
      let publicShareKitHref: string | null = null;
      try {
        publicShareKitHref = await resolvePublicSpeakerShareKitHref(
          {
            id: actor.id,
            email: emailVerified ? talkEmail : actor.email,
          },
          {
            status: submission.status,
            clerkUserId: submission.clerkUserId,
            email: submission.email,
            firstName: submission.firstName,
            lastName: submission.lastName,
            sessionId: submission.sessionId,
            eventSlug: submission.event.slug,
          },
        );
      } catch (error) {
        logError("Speaker share-kit lookup failed", error, {
          scope: "speaker-share-kit",
          sessionId: submission.sessionId ?? undefined,
          eventSlug: submission.event.slug,
        });
      }
      return {
        id: submission.id,
        talkTitle: submission.talkTitle,
        status: submission.status,
        photoUrl: submission.photoUrl,
        event: { name: submission.event.name, slug: submission.event.slug },
        invitation,
        responsePath: speakerResponsePath(submission.id),
        canRespond,
        responseBlockedReason,
        checklist: buildSpeakerSuccessChecklist({
          eventSlug: submission.event.slug,
          publicShareKitHref,
          cfp: {
            status: submission.status,
            bio: submission.bio,
            photoUrl: submission.photoUrl,
            slidesUrl: submission.slidesUrl,
            avNeeds: submission.avNeeds,
            sessionId: session ? submission.sessionId : null,
          },
          session: session
            ? { startTime: session.startTime, slidesUrl: session.slidesUrl }
            : null,
        }),
      };
    }),
  );
}
