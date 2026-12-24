/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from './db';
import { lockSessionForSpeakerLinkSql } from './speaker-account-link';
import { runSessionLockWaiter } from './session-lock-tx';
import { speakerInvitationState } from './speaker-invitation';
import { strictSpeakerNameKey } from './speaker-display';
import { boundTalkSession, linkedSessionUnresolved } from './speaker-talk-identity';
import { parseCfpCoPresenters } from './cfp-validation';
import type { IdentityActor } from './identity/types';

export const SPEAKER_DECLINE_NOTE = 'Speaker declined the invitation.';

const presenterSessionSelect = {
  id: true,
  eventId: true,
  title: true,
  speakerName: true,
  speakerClerkUserId: true,
  speakers: { select: { id: true, name: true, clerkUserId: true } },
} as const;

type PresenterTalk = {
  firstName: string;
  lastName: string;
  coPresentersJson: string | null;
};

type PresenterSession = {
  id?: string;
  eventId: string;
  title?: string | null;
  speakerName: string | null;
  speakerClerkUserId: string | null;
  speakers: { id: string; name: string; clerkUserId: string | null }[];
};

/** Ids of unlinked SessionSpeaker rows that are the invited presenter themself.
 * A solo talk scheduled before the speaker links an account keeps such a row.
 * It is the presenter's own row only when it is the single row on the session,
 * its name matches the proposal, and the session's displayed primary name is
 * blank or the same person.
 * Any other unlinked row may be a co-presenter and counts as another presenter. */
function ownUnlinkedRowIds(talk: PresenterTalk, session: PresenterSession): string[] {
  if (session.speakers.length !== 1) return [];
  const [row] = session.speakers;
  if (row.clerkUserId !== null) return [];
  const rowKey = strictSpeakerNameKey(row.name);
  if (!rowKey) return [];
  const proposalKey = strictSpeakerNameKey(`${talk.firstName} ${talk.lastName}`);
  // A session displayed under a different primary name belongs to someone else.
  const primaryKey = strictSpeakerNameKey(session.speakerName);
  if (!proposalKey || (primaryKey && primaryKey !== proposalKey)) return [];
  return rowKey === proposalKey ? [row.id] : [];
}

/** Another presenter is: a proposal that names co-presenters (#723), a non-blank
 * co-presenter value that is not a schema-valid list, a non-blank displayed
 * primary name that differs from the proposal when Session.speakerClerkUserId
 * is null or a different account, a primary account link that belongs to
 * someone else, a speaker row linked to another account, or an unlinked speaker
 * row that is not the presenter's own.
 * When speakerClerkUserId is this actor, a differing display name is the
 * organizer's rename of the linked speaker and is not, by itself, another
 * presenter. */
function hasOtherPresenters(
  talk: PresenterTalk,
  session: PresenterSession | null | undefined,
  actorId: string
): boolean {
  if (talk.coPresentersJson?.trim()) {
    // Fail closed: only a readable, schema-valid, empty list is a solo
    // proposal. A non-empty array counts even when it fails the schema.
    let stored: unknown;
    try {
      stored = JSON.parse(talk.coPresentersJson);
    } catch {
      return true;
    }
    if (!Array.isArray(stored) || stored.length > 0) return true;
    if (parseCfpCoPresenters(talk.coPresentersJson).length !== stored.length) return true;
  }
  if (!session) return false;
  const primaryKey = strictSpeakerNameKey(session.speakerName);
  // A differing display name is another presenter only when this actor is not
  // the linked primary account. The organizer's rename of that linked speaker
  // is not, by itself, another presenter.
  if (primaryKey && primaryKey !== strictSpeakerNameKey(`${talk.firstName} ${talk.lastName}`) &&
      session.speakerClerkUserId !== actorId) return true;
  if (session.speakerClerkUserId !== null && session.speakerClerkUserId !== actorId) return true;
  const own = new Set(ownUnlinkedRowIds(talk, session));
  return session.speakers.some(row =>
    row.clerkUserId !== actorId && !(row.clerkUserId === null && own.has(row.id))
  );
}

/** True when the signed-in speaker may accept or decline this invitation now. */
export function speakerInvitationResponseOpen(
  talk: PresenterTalk & {
    eventId: string;
    sessionId?: string | null;
    talkTitle?: string | null;
    clerkUserId: string | null;
  },
  session: PresenterSession | null | undefined,
  actorId: string,
  startDate: Date,
  now: Date,
): boolean {
  if (!(startDate > now)) return false;
  if (linkedSessionUnresolved(talk, session, actorId)) return false;
  const bound = boundTalkSession(
    { ...talk, clerkUserId: talk.clerkUserId ?? actorId },
    session,
  );
  return !hasOtherPresenters(talk, bound, actorId);
}

/** Outbound mail has no signed-in actor. Use the submission's linked account,
 * or none, and treat every other presenter as an ambiguous recipient. */
export function speakerInvitationHasOtherPresenters(
  talk: PresenterTalk & {
    eventId: string;
    sessionId?: string | null;
    talkTitle?: string | null;
    clerkUserId: string | null;
  },
  session: PresenterSession | null | undefined,
): boolean {
  if (linkedSessionUnresolved(talk, session)) return true;
  return hasOtherPresenters(
    talk,
    boundTalkSession(talk, session),
    talk.clerkUserId ?? '',
  );
}

export async function loadSpeakerInvitation(id: string, actor: IdentityActor) {
  const invitation = await prisma.speakerComm.findUnique({
    where: { id: `cfp-accepted-${id}` },
    select: {
      recipientEmail: true, commType: true, sentAt: true, status: true, eventId: true,
      cfpSubmission: { select: {
        id: true, eventId: true, sessionId: true, email: true, status: true, clerkUserId: true, talkTitle: true, updatedAt: true,
        firstName: true, lastName: true, coPresentersJson: true,
        event: { select: { name: true, slug: true, demoMode: true, startDate: true } },
        session: { select: presenterSessionSelect },
      } },
    },
  });
  const talk = invitation?.cfpSubmission;
  if (!invitation || !talk || talk.id !== id || talk.eventId !== invitation.eventId ||
      invitation.commType !== 'CFP_ACCEPTED' || talk.event.demoMode ||
      talk.email.toLowerCase() !== invitation.recipientEmail.toLowerCase() ||
      !actor.verifiedEmails.includes(talk.email.toLowerCase()) ||
      (talk.clerkUserId && talk.clerkUserId !== actor.id)) return null;

  const now = new Date();
  const window = speakerInvitationState({ ...invitation, submissionStatus: talk.status }, now);
  // The existing CFP record has one accountable presenter. Never confirm on
  // another presenter's behalf until per-presenter responses are available.
  // A linked session that no longer binds to this talk is unresolved: do not
  // treat that as a solo invitation while publication still trusts CONFIRMED.
  const session = boundTalkSession(
    { ...talk, clerkUserId: talk.clerkUserId ?? actor.id },
    talk.session,
  );
  const unresolvedLink = linkedSessionUnresolved(talk, talk.session, actor.id);
  const otherPresenters = hasOtherPresenters(talk, session, actor.id);
  return {
    talk: { ...talk, session },
    window,
    available: !unresolvedLink && !otherPresenters && talk.event.startDate > now,
  };
}

export async function respondToSpeakerInvitation(id: string, actor: IdentityActor, response: string) {
  if (response !== 'accept' && response !== 'decline') return;
  const invite = await loadSpeakerInvitation(id, actor);
  if (!invite?.available || invite.window.state !== 'pending') return;
  const { talk } = invite;
  const stage = response === 'accept' ? 'CONFIRMED' : 'WITHDRAWN';
  const deadline = invite.window.deadline;
  await runSessionLockWaiter(async tx => {
    const sessionId = await lockLinkedSession(tx, id, talk.eventId);
    // Recheck immediately after the lock wait, before any write. The wait can
    // cross the loaded event start or the response deadline. The loaded start
    // is only a fast path: an organizer can move Event.startDate earlier
    // without changing the submission.
    const checkedAt = new Date();
    if (checkedAt >= talk.event.startDate || checkedAt >= deadline) return;
    // Presenter changes do not touch the submission row, so recheck them here
    // under the Session lock that the presenter link, unlink and lineup
    // writers take. A session scheduled after the load changes the
    // submission's updatedAt, so the conditional write below rejects it.
    // The event start is read here, through tx, after the lock returns.
    const current = await tx.cfpSubmission.findFirst({
      where: { id, eventId: talk.eventId },
      select: {
        eventId: true, clerkUserId: true, talkTitle: true,
        firstName: true, lastName: true, coPresentersJson: true, sessionId: true,
        session: { select: presenterSessionSelect },
        event: { select: { startDate: true } },
      },
    });
    if (!current || current.sessionId !== sessionId) return;
    if (current.event == null || checkedAt >= current.event.startDate) return;
    if (linkedSessionUnresolved(current, current.session, actor.id)) return;
    const session = boundTalkSession(
      { ...current, clerkUserId: current.clerkUserId ?? actor.id },
      current.session,
    );
    if (hasOtherPresenters(current, session, actor.id)) return;
    const result = await tx.cfpSubmission.updateMany({
      where: {
        id, eventId: talk.eventId, status: 'ACCEPTED', email: talk.email,
        clerkUserId: talk.clerkUserId, updatedAt: talk.updatedAt,
      },
      data: { status: stage, clerkUserId: actor.id },
    });
    if (result.count !== 1) return;
    if (response === 'decline' && sessionId && session) {
      await unpublishDeclinedSession(tx, talk.eventId, sessionId, current, actor.id);
    }
    await tx.cfpSubmissionNote.create({ data: {
      submissionId: id, authorClerkId: actor.id, authorName: actor.firstName || 'Speaker', stage,
      body: response === 'accept' ? 'Speaker accepted the invitation.' : SPEAKER_DECLINE_NOTE,
    } });
  });
}

type SpeakerResponseTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Serializes the response with presenter writers. When a concurrent
 * scheduling links a new session, this read does not see it yet, but that link
 * updates the submission, so the conditional write on updatedAt fails. */
async function lockLinkedSession(tx: SpeakerResponseTx, id: string, eventId: string) {
  const linked = await tx.cfpSubmission.findFirst({
    where: { id, eventId },
    select: { sessionId: true },
  });
  if (linked?.sessionId) await tx.$queryRaw(lockSessionForSpeakerLinkSql(linked.sessionId));
  return linked?.sessionId ?? null;
}


/** A declined invitation must not leave the presenter in the published program:
 * public schedule, session, speaker directory and search readers filter on
 * Session.isPublished, not on submission status. Runs in the decline
 * transaction. Multi-speaker safeguard: takes the same Session row lock as the
 * speaker-link path before reading speakers, and repeats the co-presenter
 * exclusion in the publication update so a concurrent co-presenter link under
 * READ COMMITTED can never have its session unpublished by one decline. */
async function unpublishDeclinedSession(
  tx: SpeakerResponseTx,
  eventId: string,
  sessionId: string,
  talk: PresenterTalk,
  actorId: string
) {
  // The caller already holds the Session lock and has confirmed that no other
  // presenter remains. Repeat the exclusion in the update, allowing only the
  // presenter's own unlinked row.
  const session = await tx.session.findFirst({
    where: { id: sessionId, eventId },
    select: presenterSessionSelect,
  });
  const bound = boundTalkSession(
    { ...talk, eventId, clerkUserId: actorId },
    session,
  );
  if (!bound || hasOtherPresenters(talk, bound, actorId)) return;
  const own = ownUnlinkedRowIds(talk, bound);
  await tx.session.updateMany({
    where: {
      id: sessionId,
      eventId,
      isPublished: true,
      OR: [{ speakerClerkUserId: null }, { speakerClerkUserId: actorId }],
      speakers: { none: {
        id: { notIn: own },
        OR: [{ clerkUserId: null }, { clerkUserId: { not: actorId } }],
      } },
    },
    data: { isPublished: false },
  });
}
