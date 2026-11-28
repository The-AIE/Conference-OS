/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { findIdsMatchingVerifiedEmails } from "@/lib/identity/verified-email-match";
import { actorVerifiedEmails } from "@/lib/identity/verified-emails";
import { createLogger } from "@/lib/logger";

const log = createLogger("cfp-submission-claim");

/**
 * Claim only unowned CFP submissions whose emails literally match verified emails from the current
 * session, using one conditional update that cannot transfer another account's ownership.
 * SpeakerApplicant has no account column and requires a schema addition before it can participate.
 */
export async function claimCfpSubmissionsForCurrentUser(): Promise<{
  linked: number;
}> {
  const user = await getCurrentUser();
  if (!user) return { linked: 0 };
  const emails = actorVerifiedEmails(user);
  if (emails.length === 0) return { linked: 0 };

  const matchingIds = await findIdsMatchingVerifiedEmails(
    "cfpSubmission",
    emails,
  );
  if (matchingIds.length === 0) return { linked: 0 };

  const result = await prisma.cfpSubmission.updateMany({
    where: { id: { in: matchingIds }, clerkUserId: null },
    data: { clerkUserId: user.id },
  });
  return { linked: result.count };
}

/** Fields /profile shows for CFP submissions and the found-records block. */
export const PROFILE_CFP_SUBMISSION_SELECT = {
  id: true,
  talkTitle: true,
  status: true,
  event: { select: { name: true, slug: true } },
  session: { select: { title: true } },
} satisfies Prisma.CfpSubmissionSelect;

export type ProfileCfpSubmissionsInput = {
  clerkUserId: string;
  verifiedEmails: readonly string[];
  /** True when claimCfpSubmissionsForCurrentUser() completed on this render. */
  linkSucceeded: boolean;
};

/**
 * Return this account's CFP submissions, adding only unowned literal verified-email matches when
 * linking failed during the render. Never expose another real or synthetic account's owned row even
 * if its email matches.
 */
export async function profileCfpSubmissionsWhere(
  input: ProfileCfpSubmissionsInput,
): Promise<Prisma.CfpSubmissionWhereInput> {
  const owned = { clerkUserId: input.clerkUserId };
  if (input.linkSucceeded) return owned;
  let unownedMatchIds: string[];
  try {
    unownedMatchIds = await findIdsMatchingVerifiedEmails(
      "cfpSubmission",
      input.verifiedEmails,
    );
  } catch (error) {
    log.error(
      "CFP fallback email match failed (showing owned rows only):",
      error instanceof Error ? error.name : "unknown",
    );
    return owned;
  }
  if (unownedMatchIds.length === 0) return owned;
  return {
    OR: [owned, { id: { in: unownedMatchIds }, clerkUserId: null }],
  };
}

/** The CFP submissions /profile lists and summarizes for this account. */
export async function listProfileCfpSubmissions(
  input: ProfileCfpSubmissionsInput,
) {
  return prisma.cfpSubmission.findMany({
    where: await profileCfpSubmissionsWhere(input),
    select: PROFILE_CFP_SUBMISSION_SELECT,
    orderBy: { createdAt: "desc" },
    take: 20,
  });
}
