/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Prisma } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import { findIdsMatchingVerifiedEmails } from "@/lib/identity/verified-email-match";
import {
  actorVerifiedEmails,
  normalizeEmailAddress,
} from "@/lib/identity/verified-emails";
import { strictSpeakerNameKey } from "@/lib/speaker-display";

/**
 * Speaker ↔ account links (#2001 PR 2).
 *
 * - The organizer lookup proves email ownership through the identity provider
 *   (Clerk, in identity/clerk.ts; this file never imports a Clerk SDK): only
 *   an account that has VERIFIED that exact address qualifies. Stored records
 *   (registrations, CFP submissions, applicants) never do.
 * - Emails in our tables match literally (verified-email-match.ts), never ILIKE.
 * - Speaker rows match by name: exact first, a middle-initial fallback only
 *   when exactly one row qualifies. Anything ambiguous links nothing.
 * - Link and unlink each run in one transaction that first locks the Session
 *   row, so they serialize per session and parent and child stay consistent.
 * - A link to a different account is never re-pointed; unlink comes first.
 */

const ACCEPTED_CFP_STATUSES = ["ACCEPTED", "CONFIRMED"] as const;
const MIDDLE_INITIAL = /^\p{L}\.?$/u;

export { strictSpeakerNameKey };

/**
 * Fallback name key: the strict key with a single middle initial dropped
 * ("Mark R. Hinkle" → "mark hinkle"). Used only when no row matches strictly.
 */
export function normalizeSpeakerPersonName(
  name: string | null | undefined,
): string {
  const parts = strictSpeakerNameKey(name).split(" ").filter(Boolean);
  const initials = parts.flatMap((part, index) =>
    index > 0 && index < parts.length - 1 && MIDDLE_INITIAL.test(part)
      ? [index]
      : [],
  );
  if (initials.length === 1) parts.splice(initials[0]!, 1);
  return parts.join(" ");
}

export type SpeakerRowNameMatch =
  | { kind: "match"; id: string }
  | { kind: "none" }
  | { kind: "ambiguous" };

/**
 * The one speaker row that is this person: an exact strict-key match, or,
 * when no row matches strictly, the single row matching the fallback key.
 * More than one match at either stage is ambiguous and selects nothing.
 */
export function selectSpeakerRowByName(
  rows: readonly { id: string; name: string | null }[],
  personName: string | null | undefined,
): SpeakerRowNameMatch {
  const strictKey = strictSpeakerNameKey(personName);
  if (!strictKey) return { kind: "none" };
  const strict = rows.filter((row) => strictSpeakerNameKey(row.name) === strictKey);
  if (strict.length === 1) return { kind: "match", id: strict[0]!.id };
  if (strict.length > 1) return { kind: "ambiguous" };
  const fallbackKey = normalizeSpeakerPersonName(personName);
  const fallback = rows.filter(
    (row) => normalizeSpeakerPersonName(row.name) === fallbackKey,
  );
  if (fallback.length === 1) return { kind: "match", id: fallback[0]!.id };
  return fallback.length > 1 ? { kind: "ambiguous" } : { kind: "none" };
}

/** Locks one Session row for the rest of the transaction. Bound id only. */
export function lockSessionForSpeakerLinkSql(sessionId: string): Prisma.Sql {
  return Prisma.sql`SELECT "id", "speakerName", "speakerClerkUserId" FROM "Session" WHERE "id" = ${sessionId} FOR UPDATE`;
}

type LockedSession = {
  id: string;
  speakerName: string | null;
  speakerClerkUserId: string | null;
};

/**
 * The account a primary-speaker write must unlink (#2001 round 2): the
 * session's current link, when the next speaker name has a different strict
 * key. Null when the name isn't written, nothing is linked, or only letter
 * case or spacing changed.
 */
export function accountUnlinkedBySpeakerNameChange(
  current: Pick<LockedSession, "speakerName" | "speakerClerkUserId">,
  nextSpeakerName: string | null | undefined,
): string | null {
  if (nextSpeakerName === undefined || !current.speakerClerkUserId) return null;
  return strictSpeakerNameKey(current.speakerName) ===
    strictSpeakerNameKey(nextSpeakerName)
    ? null
    : current.speakerClerkUserId;
}

/** Spread into the Session write: clears the link when the speaker changed. */
export type SpeakerLinkClear = { speakerClerkUserId?: null };

/**
 * Every write that can change a session's primary speaker goes through here
 * (#2001 round 2). A speaker link belongs to a person, not to the session: when
 * an organizer replaces Ada with Grace, Ada's profile must not show on Grace's
 * page.
 *
 * With `nextSpeakerName` set, one transaction takes the same Session row lock
 * as link and unlink, then runs `write` with `{ speakerClerkUserId: null }`
 * when the strict name key changes (spread it into the Session data), and
 * clears every speaker row linked to that account. A pure formatting change
 * keeps the link. Without a name, `write` runs as before, with no lock.
 */
export async function writeSessionWithSpeakerLinkGuard<T>(
  sessionId: string,
  nextSpeakerName: string | null | undefined,
  write: (tx: Prisma.TransactionClient, clear: SpeakerLinkClear) => Promise<T>,
): Promise<T> {
  if (nextSpeakerName === undefined) return write(prisma, {});
  return prisma.$transaction(async (tx) => {
    const [session] = await tx.$queryRaw<LockedSession[]>(
      lockSessionForSpeakerLinkSql(sessionId),
    );
    const unlinked = session
      ? accountUnlinkedBySpeakerNameChange(session, nextSpeakerName)
      : null;
    const result = await write(tx, unlinked ? { speakerClerkUserId: null } : {});
    if (unlinked) {
      await tx.sessionSpeaker.updateMany({
        where: { sessionId, clerkUserId: unlinked },
        data: { clerkUserId: null },
      });
    }
    return result;
  });
}

/**
 * #2001 round 3: is the session's current primary speaker still the person
 * the caller saw? Strict key on both sides (trim, collapse whitespace,
 * lowercase), so a case or spacing edit still counts as the same person.
 */
export function speakerNameStillMatches(
  currentSpeakerName: string | null | undefined,
  expectedSpeakerName: string | null | undefined,
): boolean {
  return (
    strictSpeakerNameKey(currentSpeakerName) ===
    strictSpeakerNameKey(expectedSpeakerName)
  );
}

export const SPEAKER_CHANGED_WHILE_LINKING =
  "This session's speaker changed while you were linking. Reopen the session and try again.";
export const SPEAKER_CHANGED_WHILE_UNLINKING =
  "This session's speaker or account link changed while you were unlinking. Reopen the session and try again.";

type SessionLinkResult =
  | { status: "linked"; session: number; speakerRows: number }
  | { status: "not_found" }
  | { status: "other_account" }
  | { status: "speaker_changed" }
  | { status: "ambiguous" };

/**
 * Link one session's primary speaker and its matching speaker row to an
 * account, atomically. The session's CURRENT primary speaker must strictly
 * equal `expectedSpeakerName`, checked under the lock, so a speaker replaced
 * after the caller looked is never linked. `requireName` also refuses an
 * empty expected name (the /profile claim always has one).
 */
async function linkSessionToAccount(
  sessionId: string,
  clerkUserId: string,
  expectedSpeakerName: string,
  { requireName }: { requireName: boolean },
): Promise<SessionLinkResult> {
  return prisma.$transaction(async (tx) => {
    const [session] = await tx.$queryRaw<LockedSession[]>(
      lockSessionForSpeakerLinkSql(sessionId),
    );
    if (!session) return { status: "not_found" };
    if (
      (requireName && !strictSpeakerNameKey(expectedSpeakerName)) ||
      !speakerNameStillMatches(session.speakerName, expectedSpeakerName)
    ) {
      return { status: "speaker_changed" };
    }
    if (session.speakerClerkUserId && session.speakerClerkUserId !== clerkUserId) {
      return { status: "other_account" };
    }
    const rows = await tx.sessionSpeaker.findMany({
      where: { sessionId },
      select: { id: true, name: true },
    });
    const match = selectSpeakerRowByName(rows, session.speakerName);
    if (match.kind === "ambiguous") return { status: "ambiguous" };

    const linkedSession = await tx.session.updateMany({
      where: { id: sessionId, speakerClerkUserId: null },
      data: { speakerClerkUserId: clerkUserId },
    });
    const linkedRows =
      match.kind === "match"
        ? await tx.sessionSpeaker.updateMany({
            where: { id: match.id, sessionId, clerkUserId: null },
            data: { clerkUserId },
          })
        : { count: 0 };
    return {
      status: "linked",
      session: linkedSession.count,
      speakerRows: linkedRows.count,
    };
  });
}

export type SpeakerRecordLinkResult = {
  applicants: number;
  sessions: number;
  sessionSpeakers: number;
};

/**
 * /profile step: link this account's SpeakerApplicant by a literal verified
 * email match and, for each accepted CFP submission it owns, the session and
 * speaker row — only when the session's current primary speaker is still the
 * submitter by strict name. Mismatched or ambiguous sessions are skipped.
 *
 * Owning a submission is not proof of identity: anyone signed in can submit
 * on someone else's behalf. So a submission only counts when its stored email
 * literally matches one of this account's verified emails, too.
 */
export async function linkSpeakerRecordsForCurrentUser(): Promise<SpeakerRecordLinkResult> {
  const result = { applicants: 0, sessions: 0, sessionSpeakers: 0 };
  const user = await getCurrentUser();
  if (!user) return result;
  const verifiedEmails = actorVerifiedEmails(user);

  const applicantIds = await findIdsMatchingVerifiedEmails(
    "speakerApplicant",
    verifiedEmails,
  );
  if (applicantIds.length > 0) {
    result.applicants = (
      await prisma.speakerApplicant.updateMany({
        where: { id: { in: applicantIds }, clerkUserId: null },
        data: { clerkUserId: user.id },
      })
    ).count;
  }

  const emailVerifiedSubmissionIds = await findIdsMatchingVerifiedEmails(
    "cfpSubmission",
    verifiedEmails,
  );
  if (emailVerifiedSubmissionIds.length === 0) return result;
  const accepted = await prisma.cfpSubmission.findMany({
    where: {
      id: { in: emailVerifiedSubmissionIds },
      clerkUserId: user.id,
      status: { in: [...ACCEPTED_CFP_STATUSES] },
      sessionId: { not: null },
    },
    select: { sessionId: true, firstName: true, lastName: true },
  });
  for (const submission of accepted) {
    if (!submission.sessionId) continue;
    const linked = await linkSessionToAccount(
      submission.sessionId,
      user.id,
      `${submission.firstName} ${submission.lastName}`,
      { requireName: true },
    );
    if (linked.status !== "linked") continue;
    result.sessions += linked.session;
    result.sessionSpeakers += linked.speakerRows;
  }
  return result;
}

type AccountLookup =
  | { ok: true; clerkUserId: string }
  | { ok: false; error: string };

/**
 * The one account that has verified this exact email in Clerk. Addresses
 * stored on our own records prove nothing: anyone can type any email into a
 * registration or proposal. Clerk errors fail closed.
 */
export async function findSpeakerAccountByEmail(
  email: string,
): Promise<AccountLookup> {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) return { ok: false, error: "Enter a valid email address." };
  let owners: string[];
  try {
    owners = [...new Set(await findUserIdsWithVerifiedEmail(normalized))];
  } catch {
    return {
      ok: false,
      error: "Accounts couldn't be checked right now. Try again in a minute.",
    };
  }
  if (owners.length === 0) {
    return {
      ok: false,
      error:
        "No account has verified that email yet. Ask the speaker to sign in with it, then link again.",
    };
  }
  if (owners.length > 1) {
    return {
      ok: false,
      error: "More than one account has verified that email. Ask the speaker which account to link.",
    };
  }
  return { ok: true, clerkUserId: owners[0]! };
}

export type SpeakerAccountLinkOutcome =
  | {
      ok: true;
      linked: boolean;
      /** The session's account after the action, so the organizer modal can update its state. */
      clerkUserId: string | null;
      message: string;
      eventSlug: string;
    }
  | { ok: false; error: string };

async function sessionEventSlug(sessionId: string): Promise<string | null> {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { event: { select: { slug: true } } },
  });
  return session?.event.slug ?? null;
}

/**
 * Organizer link: the session's speaker and its one matching speaker row.
 *
 * `expectedSpeakerName` is the speaker the organizer saw in the modal (#2001
 * round 3). The Clerk lookup runs first, with no lock held across the network
 * call; then, under the Session lock, a speaker replaced in the meantime (Ada
 * → Grace) links nothing, so Ada's account never lands on Grace's session.
 */
export async function linkSessionSpeakerByEmail(
  sessionId: string,
  email: string,
  expectedSpeakerName: string,
): Promise<SpeakerAccountLinkOutcome> {
  const eventSlug = await sessionEventSlug(sessionId);
  if (!eventSlug) return { ok: false, error: "Session not found." };
  const account = await findSpeakerAccountByEmail(email);
  if (!account.ok) return account;

  const linked = await linkSessionToAccount(
    sessionId,
    account.clerkUserId,
    expectedSpeakerName,
    { requireName: false },
  );
  switch (linked.status) {
    case "not_found":
      return { ok: false, error: "Session not found." };
    case "other_account":
      return {
        ok: false,
        error: "This speaker is linked to a different account. Unlink it first.",
      };
    case "speaker_changed":
      return { ok: false, error: SPEAKER_CHANGED_WHILE_LINKING };
    case "ambiguous":
      return {
        ok: false,
        error:
          "More than one speaker on this session matches that name, so nothing was linked. Make the speaker names distinct, then link again.",
      };
    case "linked":
      return linked.session === 0 && linked.speakerRows === 0
        ? {
            ok: true,
            linked: true,
            clerkUserId: account.clerkUserId,
            eventSlug,
            message: "Already linked to that account.",
          }
        : {
            ok: true,
            linked: true,
            clerkUserId: account.clerkUserId,
            eventSlug,
            message: "Linked. The speaker's profile details now show on public speaker pages.",
          };
  }
}

/**
 * Organizer unlink: clears the session and every row linked to its account.
 *
 * `expected` is what the organizer saw (#2001 round 3): the speaker name and
 * the linked account. Under the Session lock, a different speaker or a
 * different account writes nothing, so a stale Unlink never clears a link
 * made for a new speaker.
 */
export async function unlinkSessionSpeaker(
  sessionId: string,
  expected: { speakerName: string; clerkUserId: string },
): Promise<SpeakerAccountLinkOutcome> {
  const eventSlug = await sessionEventSlug(sessionId);
  if (!eventSlug) return { ok: false, error: "Session not found." };
  const outcome = await prisma.$transaction(async (tx) => {
    const [session] = await tx.$queryRaw<LockedSession[]>(
      lockSessionForSpeakerLinkSql(sessionId),
    );
    if (!session) return "not_found" as const;
    if (!speakerNameStillMatches(session.speakerName, expected.speakerName)) {
      return "changed" as const;
    }
    const linkedTo = session.speakerClerkUserId;
    if (!linkedTo) return "not_linked" as const;
    if (linkedTo !== expected.clerkUserId) return "changed" as const;
    await tx.session.updateMany({
      where: { id: sessionId, speakerClerkUserId: linkedTo },
      data: { speakerClerkUserId: null },
    });
    await tx.sessionSpeaker.updateMany({
      where: { sessionId, clerkUserId: linkedTo },
      data: { clerkUserId: null },
    });
    return "unlinked" as const;
  });
  if (outcome === "not_found") return { ok: false, error: "Session not found." };
  if (outcome === "changed") {
    return { ok: false, error: SPEAKER_CHANGED_WHILE_UNLINKING };
  }
  return outcome === "unlinked"
    ? {
        ok: true,
        linked: false,
        clerkUserId: null,
        eventSlug,
        message: "Unlinked. Public speaker pages show the imported details again.",
      }
    : {
        ok: true,
        linked: false,
        clerkUserId: null,
        eventSlug,
        message: "Not linked to an account.",
      };
}
