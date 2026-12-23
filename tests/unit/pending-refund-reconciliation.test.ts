/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sweepMocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  queryRaw: vi.fn(async () => [{ locked: true }]),
  retry: vi.fn(),
  logError: vi.fn(),
  createFunction: vi.fn(
    (config: unknown, handler: unknown) => ({ config, handler })
  ),
}));

vi.mock('@/lib/payments/invoice-refund-retries', () => ({
  retryDueInvoiceRefunds: sweepMocks.retry,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pendingRefund: { findMany: sweepMocks.findMany, findFirst: sweepMocks.findFirst },
    $queryRaw: sweepMocks.queryRaw,
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      pendingRefund: { findMany: sweepMocks.findMany, findFirst: sweepMocks.findFirst },
      $queryRaw: sweepMocks.queryRaw,
    }),
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: sweepMocks.logError,
  }),
}));

vi.mock('@/inngest/client', () => ({
  inngest: { createFunction: sweepMocks.createFunction },
}));

import {
  findStuckPendingRefunds,
  invoiceRefundRetries,
  pendingRefundDailyReconcile,
  pendingRefundReconcile,
  PENDING_REFUND_STUCK_THRESHOLD_MS,
  sweepStuckPendingRefunds,
} from '@/inngest/pending-refund-reconciliation';

describe('#1584 pending-refund reconciliation sweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries only PENDING rows older than 48 hours and reports them oldest first', async () => {
    const now = new Date('2026-08-29T14:00:00.000Z');
    const createdAt = new Date('2026-08-26T12:00:00.000Z');
    sweepMocks.findMany.mockResolvedValue([
      {
        stripeRefundId: 're_stuck',
        paymentIntentId: 'pi_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'reg_1',
        eventId: 'evt_1',
        createdAt,
      },
    ]);

    const result = await findStuckPendingRefunds(now);

    expect(PENDING_REFUND_STUCK_THRESHOLD_MS).toBe(48 * 60 * 60 * 1000);
    expect(sweepMocks.findMany).toHaveBeenCalledWith({
      where: {
        status: 'PENDING',
        createdAt: { lt: new Date('2026-08-27T14:00:00.000Z') },
      },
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
      take: 100,
    });
    expect(result).toEqual([
      {
        stripeRefundId: 're_stuck',
        paymentIntentId: 'pi_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'reg_1',
        eventId: 'evt_1',
        createdAt,
        ageMs: now.getTime() - createdAt.getTime(),
      },
    ]);
    expect(sweepMocks.logError).toHaveBeenCalledWith(
      'PendingRefund stuck PENDING past threshold — needs manual reconciliation',
      undefined,
      expect.objectContaining({
        code: 'ERR_PAY_LOG_PENDING_REFUND_STUCK',
        stripeRefundId: 're_stuck',
        eventId: 'evt_1',
        ageHours: 74,
      })
    );
  });

  it('returns a clean empty report when no old PENDING row matches', async () => {
    sweepMocks.findMany.mockResolvedValue([]);

    await expect(
      findStuckPendingRefunds(new Date('2026-08-29T14:00:00.000Z'))
    ).resolves.toEqual([]);
    expect(sweepMocks.logError).not.toHaveBeenCalled();
  });

  it('reads at most one bounded page and reports a further page through the returned cursor', async () => {
    const now = new Date('2026-08-29T14:00:00.000Z');
    const createdAt = new Date('2026-08-26T12:00:00.000Z');
    const first = Array.from({ length: 100 }, (_, index) => ({
      id: `row_${String(index).padStart(3, '0')}`,
      stripeRefundId: `re_${index}`,
      paymentIntentId: `pi_${index}`,
      subjectKind: 'REGISTRATION',
      subjectId: `reg_${index}`,
      eventId: 'evt_1',
      createdAt,
    }));
    sweepMocks.findMany.mockResolvedValueOnce(first);
    sweepMocks.findFirst.mockResolvedValueOnce({ id: 'row_100' });

    const page = await sweepStuckPendingRefunds(now);

    expect(page.stuck).toHaveLength(100);
    expect(page.stuckCount).toBe(100);
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toEqual({ createdAt: createdAt.toISOString(), id: 'row_099' });
    expect(sweepMocks.findMany).toHaveBeenCalledTimes(1);
    for (const [query] of sweepMocks.findMany.mock.calls) {
      expect(query.take).toBe(100);
    }
    expect(sweepMocks.findMany.mock.calls.some(([query]) => query.take === undefined)).toBe(false);

    const rest = Array.from({ length: 50 }, (_, index) => ({
      id: `row_${String(index + 100).padStart(3, '0')}`,
      stripeRefundId: `re_${index + 100}`,
      paymentIntentId: `pi_${index + 100}`,
      subjectKind: 'REGISTRATION',
      subjectId: `reg_${index + 100}`,
      eventId: 'evt_1',
      createdAt,
    }));
    sweepMocks.findMany.mockResolvedValueOnce(rest);
    const next = await sweepStuckPendingRefunds(now, page.cursor);
    expect(next.stuck).toHaveLength(50);
    expect(next.hasMore).toBe(false);
    expect(sweepMocks.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      take: 100,
      where: expect.objectContaining({
        OR: [
          { createdAt: { gt: createdAt } },
          { createdAt, id: { gt: 'row_099' } },
        ],
      }),
    }));
  });

  it('keeps both reconcile jobs to a single concurrent run and one page per step', async () => {
    for (const job of [pendingRefundReconcile, pendingRefundDailyReconcile]) {
      expect((job as unknown as { config: { concurrency: { limit: number }; retries: number } }).config).toEqual(
        expect.objectContaining({ concurrency: { limit: 1 }, retries: 2 }),
      );
    }
    sweepMocks.findMany.mockResolvedValue([]);
    const run = vi.fn(async (_name: string, work: () => Promise<unknown>) => work());
    const handler = (pendingRefundReconcile as unknown as { handler: (ctx: unknown) => Promise<unknown> }).handler;
    await handler({ step: { run } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(sweepMocks.findMany).toHaveBeenCalledTimes(1);
  });

  it('registers the flag-dark invoice refund retry cron once', () => {
    expect((invoiceRefundRetries as unknown as { config: unknown }).config).toEqual({
      id: 'invoice-refund-retries',
      triggers: { cron: '*/5 * * * *' },
      concurrency: { limit: 1 },
      retries: 2,
    });
  });
});
