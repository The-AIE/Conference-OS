/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { BULK_PUBLISH_TX, runSessionLockWaiter } from './session-lock-tx';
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

/** Serializable refusal returned by the organizer publish actions, so the
 * schedule builder can show the reason (thrown server-action messages are
 * redacted in production builds). */
export type PublishRefusal = { refused: typeof PRESENTER_CONFIRMATION_REQUIRED };

export function publishRefusal(error: unknown): PublishRefusal {
  if (error instanceof PresenterConfirmationRequiredError) return { refused: PRESENTER_CONFIRMATION_REQUIRED };
  throw error;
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

/** WHERE for a write that sets isPublished true. Publishing helpers take
 * lockSessionsForPublish on the session id in the same transaction, recheck
 * publishableConfirmationWhere, then apply this WHERE on the UPDATE. A decline
 * takes the same Session lock before it can mark the submission WITHDRAWN.
 * Already published sessions stay editable. Unpublishing does not use this WHERE. */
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

/**
 * Serialize a publish with every writer of the linked submission status.
 * The Session rows are locked first, in id order (the speaker decline and the
 * speaker-link writes take the same lock), then the linked CfpSubmission rows
 * (the CFP decision writer locks the submission row). Status is read after
 * both locks, so a decline or decision that committed first is seen, and one
 * that starts later waits until the publish commits.
 */
export async function lockSessionsForPublish(
  tx: Prisma.TransactionClient,
  sessionIds: readonly string[],
) {
  const ids = [...new Set(sessionIds)].sort();
  if (ids.length === 0) return;
  if (ids.length === 1) {
    await tx.$queryRaw(lockSessionForSpeakerLinkSql(ids[0]));
  } else {
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "Session" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`,
    );
  }
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "CfpSubmission" WHERE "sessionId" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`,
  );
}

/** Refuse a publish of an unpublished session whose linked submission is not
 * CONFIRMED. Call after lockSessionsForPublish in the same transaction. */
export async function assertPresenterConfirmedForPublish(tx: PublishReader, sessionId: string) {
  if (await refusedPublish(tx, { id: sessionId })) throw new PresenterConfirmationRequiredError();
}

/** Organizer session edit. When the edit publishes, the write itself requires
 * presenter confirmation; a refused publish throws instead of "not found". */
export async function updateSessionRowForPublishGuard(
  tx: Prisma.TransactionClient,
  where: { id: string; eventId: string },
  data: Prisma.SessionUncheckedUpdateManyInput,
  publishing: boolean,
) {
  if (publishing) {
    await lockSessionsForPublish(tx, [where.id]);
    if (await refusedPublish(tx, where)) throw new PresenterConfirmationRequiredError();
  }
  const updated = await tx.session.updateMany({
    where: publishing ? publishingWriteWhere(where) : where,
    data,
  });
  if (updated.count === 1) return;
  if (publishing && (await refusedPublish(tx, where))) throw new PresenterConfirmationRequiredError();
  throw new Error('Session not found for this event.');
}

/** Programmatic session update with the same publish rule. A publish locks the
 * Session row in this transaction and rechecks confirmation before the write. */
export async function updateSessionRowFromProgrammaticWrite<S extends Prisma.SessionSelect>(
  tx: Prisma.TransactionClient,
  sessionId: string,
  data: Prisma.SessionUpdateInput,
  publishing: boolean,
  select: S,
) {
  if (publishing) {
    await lockSessionsForPublish(tx, [sessionId]);
    if (await refusedPublish(tx, { id: sessionId })) throw new PresenterConfirmationRequiredError();
  }
  return tx.session.update({ where: { id: sessionId }, data, select });
}

/** Lock sessions and their submissions, then refuse if any unpublished one is
 * linked to a submission that is not CONFIRMED. Call inside the publishing transaction. */
async function assertPresenterConfirmationForPublish(
  tx: Prisma.TransactionClient,
  sessionIds: readonly string[],
) {
  await lockSessionsForPublish(tx, sessionIds);
  const ids = [...new Set(sessionIds)];
  if (ids.length > 0 && (await refusedPublish(tx, { id: { in: ids } }))) {
    throw new PresenterConfirmationRequiredError();
  }
}

/** Organizer publish toggle. After the Session lock is held, the live
 * isPublished bit is read in that same transaction and the write is its
 * opposite. Confirmation runs only when that live row is unpublished.
 * Unpublishing is never gated. Returns the refusal as data. The wasPublished
 * argument is the caller's pre-lock snapshot and is not the written bit. */
export async function toggleSessionPublishedWithConfirmation(sessionId: string, wasPublished: boolean) {
  try {
    return await runSessionLockWaiter(async (tx) => {
      // Callers still pass the pre-lock snapshot. It is not the written bit.
      void wasPublished;
      await lockSessionsForPublish(tx, [sessionId]);
      const live = await tx.session.findUnique({
        where: { id: sessionId },
        select: { isPublished: true },
      });
      if (!live) {
        // A missing row must not be published. The update throws the not-found
        // error and does not set isPublished true.
        return tx.session.update({
          where: { id: sessionId },
          data: { isPublished: false },
          include: { track: true, room: true },
        });
      }
      if (!live.isPublished) await assertPresenterConfirmationForPublish(tx, [sessionId]);
      return tx.session.update({
        where: { id: sessionId },
        data: { isPublished: !live.isPublished },
        include: { track: true, room: true },
      });
    });
  } catch (error) {
    return publishRefusal(error);
  }
}

/** Organizer bulk publish. Refuses the whole batch when any unpublished session
 * still awaits presenter confirmation, so it never lands partially. */
export async function bulkPublishSessionsWithConfirmation(sessionIds: string[]) {
  try {
    await prisma.$transaction(async (tx) => {
      await assertPresenterConfirmationForPublish(tx, sessionIds);
      await tx.session.updateMany({ where: { id: { in: sessionIds } }, data: { isPublished: true } });
    }, BULK_PUBLISH_TX);
    return null;
  } catch (error) {
    return publishRefusal(error);
  }
}
