/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { findIdsMatchingVerifiedEmails } from "@/lib/identity/verified-email-match";
import { actorVerifiedEmails } from "@/lib/identity/verified-emails";
import { createLogger } from "@/lib/logger";

const log = createLogger("cfp-submission-claim");

/**
 * Link unowned CFP submissions to the CURRENTLY SIGNED-IN account by any of
 * its verified emails (#2001).
 *
 * - The email match is literal (see verified-email-match.ts), never ILIKE.
 * - Writes only rows whose clerkUserId is null, in one conditional update, so
 *   a submission another account already owns is never re-pointed.
 * - Idempotent: once linked, a row no longer matches `clerkUserId: null`.
 * - Never accepts an email parameter; emails come from the session actor.
 *
 * SpeakerApplicant has no account column (only emailNorm), so applicants are
 * not linked here; adding one needs a migration (tracked for PR 2 of #2001).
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
 * Read filter for "my CFP submissions" on /profile (#2001).
 *
 * Returns only rows this account owns. When the link step failed on this
 * render, it also returns unowned rows (clerkUserId null) whose stored email
 * literally matches a verified email, so the person still sees what the link
 * would have attached. A row owned by any other account, real or synthetic,
 * is never returned, even when its email matches.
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
