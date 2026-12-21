/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from './db';
import { lockSessionForSpeakerLinkSql } from './speaker-account-link';
import { speakerInvitationState } from './speaker-invitation';
import type { IdentityActor } from './identity/types';

export async function loadSpeakerInvitation(id: string, actor: IdentityActor) {
  const invitation = await prisma.speakerComm.findUnique({
    where: { id: `cfp-accepted-${id}` },
    select: {
      recipientEmail: true, commType: true, sentAt: true, status: true, eventId: true,
      cfpSubmission: { select: {
        id: true, eventId: true, email: true, status: true, clerkUserId: true, talkTitle: true, updatedAt: true,
        event: { select: { name: true, slug: true, demoMode: true, startDate: true } },
        session: { select: { id: true, speakers: { select: { clerkUserId: true } } } },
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
  const otherPresenters = talk.session?.speakers.some(s => s.clerkUserId !== actor.id);
  return { talk, window, available: !otherPresenters && talk.event.startDate > now };
}

export async function respondToSpeakerInvitation(id: string, actor: IdentityActor, response: string) {
  if (response !== 'accept' && response !== 'decline') return;
  const invite = await loadSpeakerInvitation(id, actor);
  if (!invite?.available || invite.window.state !== 'pending') return;
  const { talk } = invite;
  const stage = response === 'accept' ? 'CONFIRMED' : 'WITHDRAWN';
  const deadline = invite.window.deadline;
  await prisma.$transaction(async tx => {
    if (new Date() >= deadline) return;
    const result = await tx.cfpSubmission.updateMany({
      where: {
        id, eventId: talk.eventId, status: 'ACCEPTED', email: talk.email,
        clerkUserId: talk.clerkUserId, updatedAt: talk.updatedAt,
      },
      data: { status: stage, clerkUserId: actor.id },
    });
    if (result.count !== 1) return;
    if (response === 'decline') await unpublishDeclinedSession(tx, talk, actor.id);
    await tx.cfpSubmissionNote.create({ data: {
      submissionId: id, authorClerkId: actor.id, authorName: actor.firstName || 'Speaker', stage,
      body: response === 'accept' ? 'Speaker accepted the invitation.' : 'Speaker declined the invitation.',
    } });
  });
}

type SpeakerResponseTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** A declined invitation must not leave the presenter in the published program:
 * public schedule, session, speaker directory and search readers filter on
 * Session.isPublished, not on submission status. Runs in the decline
 * transaction. Multi-speaker safeguard: takes the same Session row lock as the
 * speaker-link path before reading speakers, and repeats the co-presenter
 * exclusion in the publication update so a concurrent co-presenter link under
 * READ COMMITTED can never have its session unpublished by one decline. */
async function unpublishDeclinedSession(
  tx: SpeakerResponseTx,
  talk: { eventId: string; session: { id: string } | null },
  actorId: string
) {
  if (!talk.session) return;
  await tx.$queryRaw(lockSessionForSpeakerLinkSql(talk.session.id));
  const session = await tx.session.findFirst({
    where: { id: talk.session.id, eventId: talk.eventId },
    select: { speakerClerkUserId: true, speakers: { select: { clerkUserId: true } } },
  });
  if (!session) return;
  const othersRemain =
    session.speakers.some(s => s.clerkUserId !== actorId) ||
    (session.speakerClerkUserId !== null && session.speakerClerkUserId !== actorId);
  if (othersRemain) return;
  await tx.session.updateMany({
    where: {
      id: talk.session.id,
      eventId: talk.eventId,
      isPublished: true,
      OR: [{ speakerClerkUserId: null }, { speakerClerkUserId: actorId }],
      speakers: { none: { OR: [{ clerkUserId: null }, { clerkUserId: { not: actorId } }] } },
    },
    data: { isPublished: false },
  });
}
