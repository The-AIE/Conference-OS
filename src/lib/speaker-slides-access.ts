/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import {
  loadSpeakerSessionEditor,
  speakerMayWriteTalkInTx,
  speakerSessionEditBlockReason,
} from '@/lib/speaker-session-edit';
import type { SpeakerPortalActor } from '@/lib/speaker-portal';
import {
  speakerSlidesServeUrl,
  uploadThingKeyFromUrl,
} from '@/lib/speaker-slides-upload';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

export async function authorizeSpeakerSlidesUpload(
  actor: SpeakerPortalActor,
  submissionId: string,
) {
  const loaded = await loadSpeakerSessionEditor(actor, submissionId);
  if (!loaded?.editor?.hasSession) return null;
  const row = await prisma.cfpSubmission.findFirst({
    where: { id: submissionId },
    select: {
      id: true,
      sessionId: true,
      eventId: true,
      status: true,
      updatedAt: true,
      event: {
        select: {
          cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true,
        },
      },
    },
  });
  if (!row?.sessionId) return null;
  if (speakerSessionEditBlockReason(row.status, row.event, new Date())) return null;
  return {
    submissionId: row.id,
    sessionId: row.sessionId,
    eventId: row.eventId,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function persistSpeakerSlidesUpload(input: {
  actor: SpeakerPortalActor;
  submissionId: string;
  sessionId: string;
  providerUrl: string;
  expectedUpdatedAt: string;
  expectedSessionSlidesUrl: string | null;
}) {
  const serveUrl = speakerSlidesServeUrl(input.sessionId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${input.sessionId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "CfpSubmission" WHERE id = ${input.submissionId} FOR UPDATE`;
    if (!await speakerMayWriteTalkInTx(tx, input.actor, input.submissionId, input.sessionId)) {
      return null;
    }
    const row = await tx.cfpSubmission.findUnique({
      where: { id: input.submissionId },
      select: { sessionId: true, updatedAt: true },
    });
    const session = await tx.session.findUnique({
      where: { id: input.sessionId },
      select: { slidesUrl: true },
    });
    if (!row || row.sessionId !== input.sessionId || !session) return null;
    if (row.updatedAt.toISOString() !== input.expectedUpdatedAt) return null;
    if (session.slidesUrl !== input.expectedSessionSlidesUrl) return null;
    const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
    await tx.session.update({
      where: { id: input.sessionId },
      data: { slidesUrl: serveUrl },
    });
    await tx.cfpSubmission.update({
      where: { id: input.submissionId },
      data: { slidesUrl: input.providerUrl, updatedAt },
    });
    return { serveUrl, updatedAt: updatedAt.toISOString() };
  });
}

export async function loadSpeakerSlidesFile(sessionId: string) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      eventId: true,
      isPublished: true,
      slidesUrl: true,
      event: { select: { scheduleStatus: true, slug: true } },
      cfpSubmission: { select: { id: true, slidesUrl: true, status: true } },
    },
  });
  if (!session?.cfpSubmission) return null;
  const providerUrl = session.cfpSubmission.slidesUrl;
  if (!providerUrl || !isAllowedUploadThingUrl(providerUrl)) return null;
  return {
    sessionId: session.id,
    eventId: session.eventId,
    eventSlug: session.event.slug,
    submissionId: session.cfpSubmission.id,
    providerUrl,
    fileKey: uploadThingKeyFromUrl(providerUrl),
    published: session.isPublished && isSchedulePublished(session.event.scheduleStatus),
  };
}

export async function speakerSlidesDownloadAllowed(input: {
  actor: SpeakerPortalActor | null;
  sessionId: string;
  eventId: string;
  submissionId: string;
  published: boolean;
}): Promise<boolean> {
  if (input.actor?.id) {
    const editor = await loadSpeakerSessionEditor(input.actor, input.submissionId);
    if (editor) return true;
    const organizer = await requireEventMemberAction(input.eventId, 'event:manage');
    if (organizer) return true;
  }
  return input.published;
}
