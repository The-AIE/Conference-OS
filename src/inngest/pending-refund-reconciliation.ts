/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Surface PendingRefund rows that remain unresolved beyond the threshold after a captured-payment
 * rejection. Refund webhooks own resolution; this sweep only reports possible slow refunds or
 * missing deliveries and never changes their status.
 */

import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { paymentAuditData } from '@/lib/payments/payment-audit';
import { retryDueInvoiceRefunds } from '@/lib/payments/invoice-refund-retries';

const log = createLogger('inngest-pending-refund-reconciliation');

export const PENDING_REFUND_RECONCILE_REQUESTED =
  'pending-refund/reconcile' as const;

/** A refund sitting PENDING longer than this is worth a human look. */
export const PENDING_REFUND_STUCK_THRESHOLD_MS = 48 * 60 * 60 * 1000; // 48h

/** One step reads at most this many stuck rows. The next page uses the returned cursor. */
export const PENDING_REFUND_PAGE_SIZE = 100;

export type StuckPendingRefundCursor = { createdAt: string; id: string };

export type StuckPendingRefund = {
  stripeRefundId: string;
  paymentIntentId: string;
  subjectKind: string;
  subjectId: string;
  eventId: string;
  createdAt: Date;
  ageMs: number;
};

type StuckReader = {
  pendingRefund: {
    findMany: typeof prisma.pendingRefund.findMany;
    findFirst: typeof prisma.pendingRefund.findFirst;
  };
};

function stuckWhere(cutoff: Date, cursor?: StuckPendingRefundCursor | null) {
  const cursorAt = cursor ? new Date(cursor.createdAt) : null;
  return {
    status: 'PENDING' as const,
    createdAt: { lt: cutoff },
    ...(cursorAt ? {
      OR: [
        { createdAt: { gt: cursorAt } },
        { createdAt: cursorAt, id: { gt: cursor?.id } },
      ],
    } : {}),
  };
}

/**
 * Log one page of overdue PENDING refunds with a queryable error code. This discovery pass
 * performs no writes and never reads an unbounded set.
 */
export async function findStuckPendingRefunds(
  now: Date = new Date(),
  cursor?: StuckPendingRefundCursor,
  db: StuckReader = prisma,
): Promise<StuckPendingRefund[]> {
  const cutoff = new Date(now.getTime() - PENDING_REFUND_STUCK_THRESHOLD_MS);
  const rows = await db.pendingRefund.findMany({
    where: stuckWhere(cutoff, cursor),
    select: {
      id: true,
      stripeRefundId: true,
      paymentIntentId: true,
      subjectKind: true,
      subjectId: true,
      eventId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: PENDING_REFUND_PAGE_SIZE,
  });

  const stuck = rows.map(({ id: _id, ...row }) => ({
    ...row,
    ageMs: now.getTime() - row.createdAt.getTime(),
  }));

  for (const row of stuck) {
    log.error(
      'PendingRefund stuck PENDING past threshold — needs manual reconciliation',
      undefined,
      {
        code: 'ERR_PAY_LOG_PENDING_REFUND_STUCK',
        stripeRefundId: row.stripeRefundId,
        paymentIntent: row.paymentIntentId,
        subjectKind: row.subjectKind,
        subjectId: row.subjectId,
        eventId: row.eventId,
        ageHours: Math.round(row.ageMs / (60 * 60 * 1000)),
      }
    );
  }

  return stuck;
}

export type StuckPendingRefundPage = {
  stuckCount: number;
  stuck: StuckPendingRefund[];
  hasMore: boolean;
  cursor: StuckPendingRefundCursor | null;
  /** True when the advisory lock was already held. That result is not an empty successful page. */
  lockHeld: boolean;
};

/** Durable keyset cursor for the next reconcile invocation. Not a Prisma field. */
export const PENDING_REFUND_RECONCILE_CURSOR_ID = 'pending-refund-reconcile-cursor';

type SweepDb = {
  pendingRefund: {
    findMany: typeof prisma.pendingRefund.findMany;
    findFirst: typeof prisma.pendingRefund.findFirst;
  };
  auditLog?: {
    findUnique: typeof prisma.auditLog.findUnique;
    upsert: typeof prisma.auditLog.upsert;
  };
  $queryRaw: typeof prisma.$queryRaw;
};

function lockHeldPage(): StuckPendingRefundPage {
  return { stuckCount: 0, stuck: [], hasMore: false, cursor: null, lockHeld: true };
}

async function readSweepCursor(db: SweepDb): Promise<StuckPendingRefundCursor | null> {
  const row = await db.auditLog?.findUnique({
    where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID },
    select: { diff: true },
  });
  const diff = row?.diff;
  if (!diff || typeof diff !== 'object' || Array.isArray(diff)) return null;
  const cursor = (diff as { cursor?: unknown }).cursor;
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) return null;
  const createdAt = (cursor as { createdAt?: unknown }).createdAt;
  const id = (cursor as { id?: unknown }).id;
  if (typeof createdAt !== 'string' || typeof id !== 'string' || Number.isNaN(new Date(createdAt).getTime())) {
    return null;
  }
  return { createdAt, id };
}

async function writeSweepCursor(db: SweepDb, cursor: StuckPendingRefundCursor | null): Promise<void> {
  const diff = { cursor };
  await db.auditLog?.upsert({
    where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID },
    update: { diff },
    create: paymentAuditData(
      PENDING_REFUND_RECONCILE_CURSOR_ID,
      'pending-refund-reconcile-cursor',
      'pending-refund-reconcile',
      diff,
    ),
  });
}

async function readStuckPage(
  db: SweepDb,
  now: Date,
  cursor?: StuckPendingRefundCursor | null,
): Promise<Omit<StuckPendingRefundPage, 'lockHeld'>> {
  const cutoff = new Date(now.getTime() - PENDING_REFUND_STUCK_THRESHOLD_MS);
  const rows = await db.pendingRefund.findMany({
    where: stuckWhere(cutoff, cursor),
    select: {
      id: true,
      stripeRefundId: true,
      paymentIntentId: true,
      subjectKind: true,
      subjectId: true,
      eventId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: PENDING_REFUND_PAGE_SIZE,
  });
  const last = rows.at(-1);
  let hasMore = false;
  if (last && rows.length === PENDING_REFUND_PAGE_SIZE) {
    const next = await db.pendingRefund.findFirst({
      where: stuckWhere(cutoff, { createdAt: last.createdAt.toISOString(), id: last.id }),
      select: { id: true },
    });
    hasMore = next != null;
  }
  const stuck = rows.map(({ id: _id, ...row }) => ({
    ...row,
    ageMs: now.getTime() - row.createdAt.getTime(),
  }));
  for (const row of stuck) {
    log.error(
      'PendingRefund stuck PENDING past threshold — needs manual reconciliation',
      undefined,
      {
        code: 'ERR_PAY_LOG_PENDING_REFUND_STUCK',
        stripeRefundId: row.stripeRefundId,
        paymentIntent: row.paymentIntentId,
        subjectKind: row.subjectKind,
        subjectId: row.subjectId,
        eventId: row.eventId,
        ageHours: Math.round(row.ageMs / (60 * 60 * 1000)),
      }
    );
  }
  return {
    stuckCount: stuck.length,
    stuck,
    hasMore,
    cursor: last ? { createdAt: last.createdAt.toISOString(), id: last.id } : cursor ?? null,
  };
}

/**
 * Read one page under a non-blocking lock. A held lock returns without scanning
 * and does not advance a stored cursor. Further pages are a later call.
 */
export async function sweepStuckPendingRefunds(
  now: Date = new Date(),
  cursor?: StuckPendingRefundCursor | null,
): Promise<StuckPendingRefundPage> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('pending-refund-reconcile', 0)) AS locked
    `;
    if (locked[0]?.locked !== true) return lockHeldPage();
    return { ...(await readStuckPage(tx, now, cursor)), lockHeld: false };
  });
}

/**
 * One reconcile invocation. Reads the stored keyset cursor, passes it to the
 * page query, and stores the next cursor only after a scan. A held lock does
 * not scan, does not write PendingRefund.status, and does not advance the cursor.
 */
export async function reconcileStuckPendingRefunds(
  now: Date = new Date(),
): Promise<StuckPendingRefundPage> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('pending-refund-reconcile', 0)) AS locked
    `;
    if (locked[0]?.locked !== true) return lockHeldPage();
    const cursor = await readSweepCursor(tx);
    const page = await readStuckPage(tx, now, cursor);
    await writeSweepCursor(tx, page.hasMore ? page.cursor : null);
    return { ...page, lockHeld: false };
  });
}

export const pendingRefundReconcile = inngest.createFunction(
  {
    id: 'pending-refund-reconcile',
    triggers: { event: PENDING_REFUND_RECONCILE_REQUESTED },
    concurrency: { limit: 1 },
    retries: 2,
  },
  async ({ step }) => {
    return step.run('sweep-stuck-pending-refunds', async () => reconcileStuckPendingRefunds());
  },
);

/**
 * Daily report of one page of PendingRefund rows stuck past the threshold (UTC 14:00).
 * The step reads the stored keyset cursor and passes it to the page query.
 */
export const pendingRefundDailyReconcile = inngest.createFunction(
  {
    id: 'pending-refund-daily-reconcile',
    triggers: { cron: '0 14 * * *' },
    concurrency: { limit: 1 },
    retries: 2,
  },
  async ({ step }) => {
    return step.run('sweep-stuck-pending-refunds', async () => reconcileStuckPendingRefunds());
  },
);

/** One page of due failed capture-owned refunds. Dark unless the due-date hold flag is exactly true. */
export const invoiceRefundRetries = inngest.createFunction(
  {
    id: 'invoice-refund-retries',
    triggers: { cron: '*/5 * * * *' },
    concurrency: { limit: 1 },
    retries: 2,
  },
  async ({ step }) => {
    return step.run('retry-due-invoice-refunds', async () => retryDueInvoiceRefunds());
  },
);
