/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { lockSessionForSpeakerLinkSql } from './speaker-account-link';

/** Shown to organizers and programmatic callers when a publish is refused. */
export const PRESENTER_CONFIRMATION_REQUIRED =
  'This session cannot be published until its presenter confirms the invitation.';

export class PresenterConfirmationRequiredError extends Error {
  constructor() {
    super(PRESENTER_CONFIRMATION_REQUIRED);
    this.name = 'PresenterConfirmationRequiredError';
  }
}

/**
 * A session linked to a CFP submission may be published only while that
 * submission is CONFIRMED. Sessions with no linked submission (organizer-made
 * talks, breaks, lunches and other sessions that need no presenter) are not
 * gated here (#819).
 */
export const publishableConfirmationWhere: Prisma.SessionWhereInput = {
  OR: [
    { cfpSubmission: { is: null } },
    { cfpSubmission: { is: { status: 'CONFIRMED' } } },
  ],
};

/** WHERE for a write that sets isPublished true. The publishing UPDATE takes
 * the Session row lock itself and evaluates this condition while holding it.
 * The speaker decline takes the same lock before it marks the submission
 * WITHDRAWN and unpublishes, so a decline and a publish serialize: whichever
 * commits second sees the other's result. Already published sessions stay
 * editable. */
export function publishingWriteWhere(where: Prisma.SessionWhereInput): Prisma.SessionWhereInput {
  return { AND: [where, { OR: [{ isPublished: true }, publishableConfirmationWhere] }] };
}

type PublishReader = Pick<Prisma.TransactionClient, 'session'>;

async function refusedPublish(db: PublishReader, where: Prisma.SessionWhereInput) {
  const blocked = await db.session.count({
    where: { AND: [where, { isPublished: false }, { NOT: publishableConfirmationWhere }] },
  });
  return blocked > 0;
}

/** Organizer session edit. When the edit publishes, the write itself requires
 * presenter confirmation; a refused publish throws instead of "not found". */
export async function updateSessionRowForPublishGuard(
  tx: Prisma.TransactionClient,
  where: { id: string; eventId: string },
  data: Prisma.SessionUncheckedUpdateManyInput,
  publishing: boolean,
) {
  const updated = await tx.session.updateMany({
    where: publishing ? publishingWriteWhere(where) : where,
    data,
  });
  if (updated.count === 1) return;
  if (publishing && (await refusedPublish(tx, where))) throw new PresenterConfirmationRequiredError();
  throw new Error('Session not found for this event.');
}

/** Programmatic (MCP) session update with the same publish rule. */
export async function updateSessionRowFromProgrammaticWrite<S extends Prisma.SessionSelect>(
  tx: Prisma.TransactionClient,
  sessionId: string,
  data: Prisma.SessionUncheckedUpdateManyInput,
  publishing: boolean,
  select: S,
) {
  if (!publishing) return tx.session.update({ where: { id: sessionId }, data, select });
  const updated = await tx.session.updateMany({ where: publishingWriteWhere({ id: sessionId }), data });
  if (updated.count !== 1) {
    if (await refusedPublish(tx, { id: sessionId })) throw new PresenterConfirmationRequiredError();
    throw new Error('Session not found');
  }
  return tx.session.findUniqueOrThrow({ where: { id: sessionId }, select });
}

/** Lock sessions in id order and refuse if any unpublished one is linked to a
 * submission that is not CONFIRMED. Call inside the publishing transaction. */
async function assertPresenterConfirmationForPublish(
  tx: Prisma.TransactionClient,
  sessionIds: readonly string[],
) {
  const ids = [...new Set(sessionIds)].sort();
  for (const id of ids) await tx.$queryRaw(lockSessionForSpeakerLinkSql(id));
  if (ids.length > 0 && (await refusedPublish(tx, { id: { in: ids } }))) {
    throw new PresenterConfirmationRequiredError();
  }
}

/** Organizer publish toggle. Publishing locks, rechecks confirmation and writes
 * in one transaction; unpublishing is never gated. */
export async function toggleSessionPublishedWithConfirmation(sessionId: string, wasPublished: boolean) {
  return prisma.$transaction(async (tx) => {
    if (!wasPublished) await assertPresenterConfirmationForPublish(tx, [sessionId]);
    return tx.session.update({
      where: { id: sessionId },
      data: { isPublished: !wasPublished },
      include: { track: true, room: true },
    });
  });
}

/** Organizer bulk publish. Refuses the whole batch when any unpublished session
 * still awaits presenter confirmation, so it never lands partially. */
export async function bulkPublishSessionsWithConfirmation(sessionIds: string[]) {
  await prisma.$transaction(async (tx) => {
    await assertPresenterConfirmationForPublish(tx, sessionIds);
    await tx.session.updateMany({ where: { id: { in: sessionIds } }, data: { isPublished: true } });
  });
}
