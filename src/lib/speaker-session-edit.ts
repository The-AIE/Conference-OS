/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import type { Event, Prisma } from '@prisma/client';
import { resolveCfpEligibility } from '@/lib/cfp-eligibility';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { actorVerifiedEmails, normalizeEmailAddress } from '@/lib/identity/verified-emails';
import {
  speakerPortalReadAccess,
  speakerPortalSubmissionWhere,
  type SpeakerPortalActor,
} from '@/lib/speaker-portal';
import {
  speakerSessionEditSchema,
  type SpeakerSessionEditInput,
} from '@/lib/speaker-session-edit-schema';
import { sessionTypeForTalkFormat } from '@/lib/schedule-editor';
import { speakerSlidesServeUrl } from '@/lib/speaker-slides-upload';
import { boundTalkSession, linkedSessionUnresolved } from '@/lib/speaker-talk-identity';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

export { speakerSessionEditSchema, type SpeakerSessionEditInput };

export const SPEAKER_SESSION_EDIT = 'SPEAKER_SESSION_EDIT';

const ELIGIBLE_STATUSES = ['ACCEPTED', 'CONFIRMED'] as const;
const BLOCKED_STATUSES = new Set(['DECLINED', 'WITHDRAWN']);

type EditEvent = Pick<Event, 'cfpOpen' | 'cfpCloseDate' | 'endDate' | 'demoMode'> & {
  status: string;
};

export type SpeakerSessionEditResult =
  | { ok: true; updatedAt: string }
  | { ok: false; error: string; code?: 'CONFLICT' };

const denied = { ok: false, error: 'You can only edit your own accepted talks.' } as const;
const conflict = {
  ok: false, code: 'CONFLICT' as const,
  error: 'This talk changed. Reload the latest version before saving again.',
} as const;

class SessionEditConflict extends Error {
  readonly result = conflict;
}

type SessionAccessType =
  | 'TALK' | 'KEYNOTE' | 'WORKSHOP' | 'PANEL' | 'BREAK' | 'LUNCH' | 'NETWORKING' | 'LIGHTNING';

type SessionAccess = {
  id: string;
  eventId: string;
  title: string;
  description: string | null;
  slidesUrl: string | null;
  sessionType: SessionAccessType;
  speakerName: string | null;
  speakerClerkUserId: string | null;
  speakers: { clerkUserId: string | null }[];
};

type TalkAccess = {
  id: string;
  eventId: string;
  status: string;
  email: string;
  clerkUserId: string | null;
  firstName: string;
  lastName: string;
  sessionId: string | null;
  session: SessionAccess | null;
};

export function speakerSessionEditBlockReason(
  status: string,
  event: EditEvent,
  now: Date,
): string | null {
  if (BLOCKED_STATUSES.has(status)) {
    return 'Rejected or withdrawn talks cannot be edited.';
  }
  if (status !== 'ACCEPTED' && status !== 'CONFIRMED') {
    return 'Only accepted or confirmed talks can be edited after the CFP cutoff.';
  }
  if (event.demoMode) return 'Sessions cannot be edited in demo mode.';
  const eligibility = resolveCfpEligibility({ ...event, now });
  if (eligibility.eligible) {
    return 'Session details can be edited after the CFP submission deadline.';
  }
  if (eligibility.reason === 'event-cancelled') {
    return 'This event has been cancelled';
  }
  return null;
}

function submissionOwned(
  row: { clerkUserId: string | null; email: string },
  actor: SpeakerPortalActor,
) {
  if (row.clerkUserId !== null) return row.clerkUserId === actor.id;
  const email = normalizeEmailAddress(row.email);
  return email !== null && actorVerifiedEmails(actor).includes(email);
}

function linkedOnSession(session: SessionAccess | null, actorId: string) {
  if (!session) return false;
  if (session.speakerClerkUserId === actorId) return true;
  return session.speakers.some((speaker) => speaker.clerkUserId === actorId);
}

export async function speakerMayWriteTalkInTx(
  tx: Prisma.TransactionClient,
  actor: SpeakerPortalActor,
  submissionId: string,
  sessionId: string,
) {
  const row = await tx.cfpSubmission.findUnique({
    where: { id: submissionId },
    select: talkSelect,
  });
  if (!row || row.sessionId !== sessionId || !actorMayEditTalk(row, actor)) return false;
  return speakerSessionEditBlockReason(row.status, row.event, new Date()) === null;
}

function actorMayEditTalk(talk: TalkAccess, actor: SpeakerPortalActor) {
  const session = talk.session;
  if (talk.sessionId && !session) return false;
  if (session && session.eventId !== talk.eventId) return false;
  if (session && talk.sessionId && session.id !== talk.sessionId) return false;

  if (submissionOwned(talk, actor)) {
    if (talk.sessionId && linkedSessionUnresolved(talk, session, actor.id)) {
      return false;
    }
    return true;
  }
  return linkedOnSession(session, actor.id);
}

const talkSelect = {
  id: true,
  eventId: true,
  status: true,
  email: true,
  clerkUserId: true,
  firstName: true,
  lastName: true,
  sessionId: true,
  talkTitle: true,
  talkAbstract: true,
  talkFormat: true,
  talkLevel: true,
  speakerNotes: true,
  avNeeds: true,
  videoUrl: true,
  slidesUrl: true,
  updatedAt: true,
  event: {
    select: {
      name: true,
      slug: true,
      cfpOpen: true,
      cfpCloseDate: true,
      endDate: true,
      status: true,
      demoMode: true,
    },
  },
  session: {
    select: {
      id: true,
      eventId: true,
      title: true,
      description: true,
      slidesUrl: true,
      sessionType: true,
      speakerName: true,
      speakerClerkUserId: true,
      speakers: { select: { clerkUserId: true } },
    },
  },
} as const;

async function loadTalkForActor(actor: SpeakerPortalActor, submissionId: string) {
  const access = await speakerPortalSubmissionWhere(actor);
  const owned = await prisma.cfpSubmission.findFirst({
    where: { id: submissionId, ...access },
    select: talkSelect,
  });
  if (owned && actorMayEditTalk(owned, actor)) return owned;

  const linked = await prisma.cfpSubmission.findFirst({
    where: {
      id: submissionId,
      status: { in: [...ELIGIBLE_STATUSES] },
      session: {
        is: {
          OR: [
            { speakerClerkUserId: actor.id },
            { speakers: { some: { clerkUserId: actor.id } } },
          ],
        },
      },
    },
    select: talkSelect,
  });
  if (linked && actorMayEditTalk(linked, actor)) return linked;
  return null;
}

export async function loadSpeakerSessionEditor(actor: SpeakerPortalActor, id: string) {
  const parsed = speakerSessionEditSchema.shape.submissionId.safeParse(id);
  if (!actor.id.trim() || !parsed.success || parsed.data !== id) return null;
  const row = await loadTalkForActor(actor, id);
  if (!row) return null;

  const summary = {
    eventName: row.event.name,
    status: row.status,
    title: row.session?.title ?? row.talkTitle,
    sessionId: row.sessionId,
  };
  const reason = speakerSessionEditBlockReason(row.status, row.event, new Date());
  if (reason) return { ...summary, reason, editor: null };

  const session = boundTalkSession(
    { ...row, clerkUserId: row.clerkUserId ?? actor.id },
    row.session,
  ) ?? (linkedOnSession(row.session, actor.id) ? row.session : null);

  return {
    ...summary,
    reason: null,
    editor: {
      submissionId: row.id,
      expectedUpdatedAt: row.updatedAt.toISOString(),
      expectedSession: session
        ? {
          title: session.title,
          description: session.description,
          slidesUrl: session.slidesUrl,
          sessionType: session.sessionType,
        }
        : null,
      hasSession: Boolean(session),
      fields: {
        talkTitle: session?.title ?? row.talkTitle,
        talkAbstract: row.talkAbstract,
        description: session ? (session.description ?? '') : row.talkAbstract,
        talkFormat: row.talkFormat,
        talkLevel: row.talkLevel,
        speakerNotes: row.speakerNotes ?? '',
        avNeeds: row.avNeeds ?? '',
        videoUrl: row.videoUrl ?? '',
        slidesUrl: session?.slidesUrl ?? row.slidesUrl ?? '',
      },
    },
  };
}

export type SpeakerSessionEditor = NonNullable<
  NonNullable<Awaited<ReturnType<typeof loadSpeakerSessionEditor>>>['editor']
>;

export type SpeakerSessionEditLink = {
  id: string;
  talkTitle: string;
  status: string;
  eventName: string;
  canEdit: boolean;
  reason: string | null;
  ownedTalk: boolean;
};

export async function loadSpeakerSessionEditLinks(
  actor: SpeakerPortalActor,
): Promise<SpeakerSessionEditLink[]> {
  if (!actor.id.trim()) return [];
  const now = new Date();
  const { where, owns } = await speakerPortalReadAccess(actor);
  const [ownedRows, linkedRows] = await Promise.all([
    prisma.cfpSubmission.findMany({
      where: { status: { in: [...ELIGIBLE_STATUSES] }, ...where },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: talkSelect,
    }),
    prisma.cfpSubmission.findMany({
      where: {
        status: { in: [...ELIGIBLE_STATUSES] },
        session: {
          is: {
            OR: [
              { speakerClerkUserId: actor.id },
              { speakers: { some: { clerkUserId: actor.id } } },
            ],
          },
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: talkSelect,
    }),
  ]);

  const seen = new Set<string>();
  const links: SpeakerSessionEditLink[] = [];
  for (const row of [...ownedRows.filter(owns), ...linkedRows]) {
    if (seen.has(row.id) || !actorMayEditTalk(row, actor)) continue;
    seen.add(row.id);
    const reason = speakerSessionEditBlockReason(row.status, row.event, now);
    links.push({
      id: row.id,
      talkTitle: row.session?.title ?? row.talkTitle,
      status: row.status,
      eventName: row.event.name,
      canEdit: reason === null,
      reason,
      ownedTalk: submissionOwned(row, actor),
    });
  }
  return links;
}

export async function saveSpeakerSessionEdit(
  actor: SpeakerPortalActor,
  input: SpeakerSessionEditInput,
): Promise<SpeakerSessionEditResult> {
  const { submissionId: id, fields, expectedUpdatedAt, expectedSession } = input;
  const candidate = await loadTalkForActor(actor, id);
  if (!candidate) return denied;
  const { eventId } = candidate;
  await assertNotDemoEvent(eventId);

  return prisma.$transaction(async (tx): Promise<SpeakerSessionEditResult> => {
    await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR SHARE`;
    if (candidate.sessionId) {
      await tx.$queryRaw`SELECT id FROM "Session"
        WHERE id = ${candidate.sessionId} AND "eventId" = ${eventId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT id FROM "CfpSubmission"
      WHERE id = ${id} AND "eventId" = ${eventId} FOR UPDATE`;

    const row = await tx.cfpSubmission.findUnique({
      where: { id, eventId },
      select: talkSelect,
    });
    if (!row || !actorMayEditTalk(row, actor)) return denied;
    if (row.sessionId !== candidate.sessionId) return conflict;
    if (row.updatedAt.toISOString() !== expectedUpdatedAt) return conflict;

    const event = await tx.event.findUniqueOrThrow({
      where: { id: eventId },
      select: {
        cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true,
      },
    });
    if (event.demoMode) throw new DemoModeMutationError();
    const blocked = speakerSessionEditBlockReason(row.status, event, new Date());
    if (blocked) return { ok: false, error: blocked };

    const requestedSlidesUrl = fields.slidesUrl ? fields.slidesUrl : null;
    const sessionServeUrl = row.sessionId ? speakerSlidesServeUrl(row.sessionId) : null;
    const slidesUrl = requestedSlidesUrl;
    const submissionSlidesUrl = sessionServeUrl && requestedSlidesUrl === sessionServeUrl
      && row.slidesUrl && isAllowedUploadThingUrl(row.slidesUrl)
      ? row.slidesUrl
      : requestedSlidesUrl;
    const videoUrl = fields.videoUrl ? fields.videoUrl : null;
    const speakerNotes = fields.speakerNotes ? fields.speakerNotes : null;
    const avNeeds = fields.avNeeds ? fields.avNeeds : null;
    const description = fields.description ? fields.description : null;

    const session = row.session && (
      boundTalkSession({ ...row, clerkUserId: row.clerkUserId ?? actor.id }, row.session)
      || linkedOnSession(row.session, actor.id)
    ) ? row.session : null;
    if (session) {
      if (!expectedSession
        || session.title !== expectedSession.title
        || session.description !== expectedSession.description
        || session.slidesUrl !== expectedSession.slidesUrl
        || session.sessionType !== expectedSession.sessionType) {
        return conflict;
      }
    }

    const submissionData = {
      talkTitle: fields.talkTitle,
      talkAbstract: fields.talkAbstract,
      talkFormat: fields.talkFormat,
      talkLevel: fields.talkLevel,
      speakerNotes,
      avNeeds,
      videoUrl,
      slidesUrl: submissionSlidesUrl,
    };
    const sessionData = session
      ? {
        title: fields.talkTitle,
        description,
        slidesUrl,
        sessionType: fields.talkFormat !== row.talkFormat
          ? sessionTypeForTalkFormat(fields.talkFormat)
          : session.sessionType,
      }
      : null;

    const changedFields = [
      ...Object.entries(submissionData)
        .filter(([key, value]) => row[key as keyof typeof submissionData] !== value)
        .map(([key]) => key),
      ...(sessionData
        ? Object.entries(sessionData)
          .filter(([key, value]) => session![key as keyof typeof sessionData] !== value)
          .map(([key]) => `session.${key}`)
        : []),
    ].sort();
    if (!changedFields.length) return { ok: true, updatedAt: expectedUpdatedAt };

    const now = new Date();
    const updatedAt = new Date(Math.max(now.getTime(), row.updatedAt.getTime() + 1));
    const saved = await tx.cfpSubmission.updateMany({
      where: {
        id, eventId, status: row.status, updatedAt: row.updatedAt,
        clerkUserId: row.clerkUserId, email: row.email, sessionId: row.sessionId,
      },
      data: { ...submissionData, updatedAt },
    });
    if (saved.count !== 1) throw new SessionEditConflict();

    if (session && sessionData) {
      const wrote = await tx.session.updateMany({
        where: {
          id: session.id,
          eventId,
          speakerClerkUserId: session.speakerClerkUserId,
        },
        data: sessionData,
      });
      if (wrote.count !== 1) throw new SessionEditConflict();
    }

    await tx.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: actor.id,
        action: SPEAKER_SESSION_EDIT,
        entityType: 'cfp_submission',
        entityId: id,
        diff: { changedFields },
        createdAt: now,
      },
    });
    return { ok: true, updatedAt: updatedAt.toISOString() };
  }).catch((error: unknown) => {
    if (error instanceof SessionEditConflict) return error.result;
    throw error;
  });
}
