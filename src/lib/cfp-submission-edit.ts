/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import type { CfpSubmission, Event } from '@prisma/client';
import type { z } from 'zod';
import { cfpIneligibleMessage, resolveCfpEligibility } from '@/lib/cfp-eligibility';
import {
  cfpEditSchema, parseCfpCoPresenters, serializeCfpCoPresenters,
} from '@/lib/cfp-validation';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { actorVerifiedEmails, normalizeEmailAddress } from '@/lib/identity/verified-emails';
import { speakerPortalSubmissionWhere, type SpeakerPortalActor } from '@/lib/speaker-portal';

export const CFP_SPEAKER_EDIT = 'CFP_SPEAKER_EDIT';

type EditEvent = Pick<Event, 'cfpOpen' | 'cfpCloseDate' | 'endDate' | 'demoMode'> & { status: string };

export function cfpEditBlockReason(status: string, event: EditEvent, now: Date): string | null {
  if (status !== 'SUBMITTED' && status !== 'UNDER_REVIEW') {
    return 'Only proposals awaiting a decision can be edited.';
  }
  if (event.demoMode) return 'Proposals cannot be edited in demo mode.';
  const eligibility = resolveCfpEligibility({ ...event, now });
  return eligibility.eligible ? null : cfpIneligibleMessage(eligibility.reason);
}

const denied = { ok: false, error: 'You can only edit your own proposals.' } as const;
const conflict = {
  ok: false, code: 'CONFLICT',
  error: 'This proposal changed. Reload the latest version before saving again.',
} as const;

export type CfpEditResult =
  | { ok: true; updatedAt: string }
  | { ok: false; error: string; code?: 'CONFLICT' };

type Edit = z.output<typeof cfpEditSchema>;

function stillOwned(row: CfpSubmission, actor: SpeakerPortalActor) {
  if (row.clerkUserId !== null) return row.clerkUserId === actor.id;
  const email = normalizeEmailAddress(row.email);
  return email !== null && actorVerifiedEmails(actor).includes(email);
}

/** Caller supplies the authenticated actor, never an owner or event from the payload. */
export async function saveCfpEdit(actor: SpeakerPortalActor, input: Edit): Promise<CfpEditResult> {
  const { submissionId: id, fields, expectedUpdatedAt } = input;
  const access = await speakerPortalSubmissionWhere(actor);
  const candidate = await prisma.cfpSubmission.findFirst({
    where: { id, ...access }, select: { eventId: true },
  });
  if (!candidate) return denied;
  const { eventId } = candidate;
  await assertNotDemoEvent(eventId);

  return prisma.$transaction(async (tx): Promise<CfpEditResult> => {
    // Keep closures and demo-mode changes serialized with edits. Other speakers
    // on the event can still save while we lock this proposal against decisions.
    await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "CfpSubmission"
      WHERE id = ${id} AND "eventId" = ${eventId} FOR UPDATE`;
    const row = await tx.cfpSubmission.findUnique({ where: { id, eventId } });
    if (!row || !stillOwned(row, actor)) return denied;
    if (row.updatedAt.toISOString() !== expectedUpdatedAt) return conflict;
    const event = await tx.event.findUniqueOrThrow({
      where: { id: eventId },
      select: { cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true },
    });
    if (event.demoMode) throw new DemoModeMutationError();

    const { coPresenters, trackPreference, ...profile } = fields;
    const data = Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value ?? null]));
    if (Object.hasOwn(fields, 'trackPreference')) {
      if (trackPreference) {
        const [track] = await tx.$queryRaw<Array<{ name: string }>>`
          SELECT name FROM "Track" WHERE id = ${trackPreference} AND "eventId" = ${eventId} FOR SHARE`;
        if (!track) return { ok: false, error: 'Choose a track from this event.' };
        data.trackPreference = track.name;
      } else data.trackPreference = null;
    }
    if (Object.hasOwn(fields, 'coPresenters')) {
      data.coPresentersJson = serializeCfpCoPresenters(coPresenters);
    } else if (row.coPresentersJson && (fields.firstName !== row.firstName || fields.lastName !== row.lastName)) {
      // A renamed speaker cannot become their own retained co-presenter.
      const check = cfpEditSchema.shape.fields.safeParse({
        ...fields, coPresenters: parseCfpCoPresenters(row.coPresentersJson),
      });
      if (!check.success) return { ok: false, error: 'Check the co-presenter list.' };
    }

    const now = new Date();
    const blocked = cfpEditBlockReason(row.status, event, now);
    if (blocked) return { ok: false, error: blocked };
    const changedFields = Object.keys(data)
      .filter(key => row[key as keyof CfpSubmission] !== data[key])
      .map(key => key === 'coPresentersJson' ? 'coPresenters' : key).sort();
    if (!changedFields.length) return { ok: true, updatedAt: expectedUpdatedAt };

    const updatedAt = new Date(Math.max(now.getTime(), row.updatedAt.getTime() + 1));
    const saved = await tx.cfpSubmission.updateMany({
      where: { id, eventId, status: row.status, updatedAt: row.updatedAt,
        clerkUserId: row.clerkUserId, email: row.email },
      data: { ...data, updatedAt },
    });
    if (saved.count !== 1) return conflict;
    await tx.auditLog.create({ data: {
      actorType: 'HUMAN', actorId: actor.id, action: CFP_SPEAKER_EDIT,
      entityType: 'cfp_submission', entityId: id, diff: { changedFields },
      // PostgreSQL now() is the transaction start, possibly before a lock wait.
      createdAt: now,
    } });
    return { ok: true, updatedAt: updatedAt.toISOString() };
  });
}
