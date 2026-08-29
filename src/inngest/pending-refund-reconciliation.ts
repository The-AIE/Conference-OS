/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1584 durable refund reconciliation sweep.
 *
 * PendingRefund rows are created by the reject-and-refund path (#1583,
 * src/app/api/webhooks/stripe/route.ts) when a refund doesn't resolve to
 * 'succeeded' synchronously, and closed out by the refund.updated/
 * refund.failed handler (registration-payment-state.ts,
 * resolvePendingRefundIfNeeded) as Stripe's eventual status arrives.
 *
 * This sweep does NOT resolve anything itself -- it only surfaces PENDING
 * rows that have sat unresolved past a threshold, which normally means
 * either the refund really is taking an unusually long time on Stripe's
 * side, or (more concerning) the closing webhook was never delivered.
 * Making that visible is the entire job here; auto-resolving by re-querying
 * Stripe directly is a reasonable future enhancement, deliberately out of
 * scope for #1584.
 */

import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger('inngest-pending-refund-reconciliation');

export const PENDING_REFUND_RECONCILE_REQUESTED =
  'pending-refund/reconcile' as const;

/** A refund sitting PENDING longer than this is worth a human look. */
export const PENDING_REFUND_STUCK_THRESHOLD_MS = 48 * 60 * 60 * 1000; // 48h

export type StuckPendingRefund = {
  stripeRefundId: string;
  paymentIntentId: string;
  subjectKind: string;
  subjectId: string;
  eventId: string;
  createdAt: Date;
  ageMs: number;
};

/**
 * Find every PendingRefund still PENDING past the threshold and log each
 * one loudly (the same `code:`-tagged, grep/query-able signal convention
 * #1583/#1584 already use for a definitively FAILED refund). Returns the
 * full list so the caller (the Inngest function, whose return value is
 * inspectable in the run history/dashboard) has a durable report of what
 * this run found -- this function performs no writes.
 */
export async function findStuckPendingRefunds(
  now: Date = new Date()
): Promise<StuckPendingRefund[]> {
  const cutoff = new Date(now.getTime() - PENDING_REFUND_STUCK_THRESHOLD_MS);
  const rows = await prisma.pendingRefund.findMany({
    where: { status: 'PENDING', createdAt: { lt: cutoff } },
    select: {
      stripeRefundId: true,
      paymentIntentId: true,
      subjectKind: true,
      subjectId: true,
      eventId: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  const stuck = rows.map((row) => ({
    ...row,
    ageMs: now.getTime() - row.createdAt.getTime(),
  }));

  for (const row of stuck) {
    log.error(
      'PendingRefund stuck non-succeeded past threshold — needs manual reconciliation',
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

export const pendingRefundReconcile = inngest.createFunction(
  {
    id: 'pending-refund-reconcile',
    triggers: { event: PENDING_REFUND_RECONCILE_REQUESTED },
    retries: 2,
  },
  async ({ step }) => {
    const stuck = await step.run('find-stuck-pending-refunds', async () => {
      return findStuckPendingRefunds();
    });
    return { stuckCount: stuck.length, stuck };
  },
);

/**
 * Daily sweep of every PendingRefund stuck past the threshold (UTC 14:00).
 * Complements the event-driven reconcile for operator/manual triggers.
 */
export const pendingRefundDailyReconcile = inngest.createFunction(
  {
    id: 'pending-refund-daily-reconcile',
    triggers: { cron: '0 14 * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const stuck = await step.run('find-stuck-pending-refunds', async () => {
      return findStuckPendingRefunds();
    });
    return { stuckCount: stuck.length, stuck };
  },
);
