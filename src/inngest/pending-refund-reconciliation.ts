/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Surface PendingRefund rows that remain unresolved beyond the threshold after a captured-payment
 * rejection. Refund webhooks own resolution; this sweep only reports possible slow refunds or
 * missing deliveries and never changes their status.
 */

import { retryDueInvoiceRefunds } from '@/lib/payments/rejected-payment-refund';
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
 * Log each overdue PENDING refund with a queryable error code and return the full list for the
 * job's durable run report. This discovery pass performs no writes.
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


/** Retry only durable rejected captures; this never enables invoice issuance or changes seats. */
export const invoiceRefundRetries = inngest.createFunction(
  { id: 'invoice-refund-retries', triggers: { cron: '*/5 * * * *' }, retries: 2 },
  async ({ step }) => step.run('retry-due-invoice-refunds', retryDueInvoiceRefunds),
);
