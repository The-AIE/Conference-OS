/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sweepMocks = vi.hoisted(() => {
  const state = { cursor: null as { createdAt: string; id: string } | null };
  return {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    queryRaw: vi.fn(async () => [{ locked: true }]),
    retry: vi.fn(),
    logError: vi.fn(),
    createFunction: vi.fn(
      (config: unknown, handler: unknown) => ({ config, handler })
    ),
    state,
    auditFindUnique: vi.fn(async () => (state.cursor ? { diff: { cursor: state.cursor } } : null)),
    auditUpsert: vi.fn(async (args: {
      update?: { diff?: { cursor?: { createdAt: string; id: string } | null } };
      create?: { diff?: { cursor?: { createdAt: string; id: string } | null } };
    }) => {
      state.cursor = args.update?.diff?.cursor ?? args.create?.diff?.cursor ?? null;
      return {};
    }),
  };
});

vi.mock('@/lib/payments/invoice-refund-retries', () => ({
  retryDueInvoiceRefunds: sweepMocks.retry,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pendingRefund: { findMany: sweepMocks.findMany, findFirst: sweepMocks.findFirst },
    $queryRaw: sweepMocks.queryRaw,
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      pendingRefund: { findMany: sweepMocks.findMany, findFirst: sweepMocks.findFirst },
      auditLog: { findUnique: sweepMocks.auditFindUnique, upsert: sweepMocks.auditUpsert },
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
  reconcileStuckPendingRefunds,
  sweepStuckPendingRefunds,
} from '@/inngest/pending-refund-reconciliation';

describe('#1584 pending-refund reconciliation sweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sweepMocks.state.cursor = null;
    sweepMocks.findMany.mockReset();
    sweepMocks.findFirst.mockReset();
    sweepMocks.queryRaw.mockReset();
    sweepMocks.queryRaw.mockResolvedValue([{ locked: true }]);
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

  it('stores the keyset cursor so the other reconcile job reads the next page without a cursor argument', async () => {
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
    const rest = Array.from({ length: 50 }, (_, index) => ({
      id: `row_${String(index + 100).padStart(3, '0')}`,
      stripeRefundId: `re_${index + 100}`,
      paymentIntentId: `pi_${index + 100}`,
      subjectKind: 'REGISTRATION',
      subjectId: `reg_${index + 100}`,
      eventId: 'evt_1',
      createdAt,
    }));
    sweepMocks.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce(rest);
    sweepMocks.findFirst.mockResolvedValueOnce({ id: 'row_100' }).mockResolvedValueOnce(null);
    const run = vi.fn(async (_name: string, work: () => Promise<unknown>) => work());
    const hourly = (pendingRefundReconcile as unknown as { handler: (ctx: unknown) => Promise<unknown> }).handler;
    const daily = (pendingRefundDailyReconcile as unknown as { handler: (ctx: unknown) => Promise<unknown> }).handler;

    const page = await hourly({ step: { run } });
    expect(page).toMatchObject({ stuckCount: 100, hasMore: true, lockHeld: false });
    expect(sweepMocks.state.cursor).toEqual({ createdAt: createdAt.toISOString(), id: 'row_099' });

    const next = await daily({ step: { run } });
    expect(next).toMatchObject({ stuckCount: 50, hasMore: false, lockHeld: false });
    expect(sweepMocks.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [
          { createdAt: { gt: createdAt } },
          { createdAt, id: { gt: 'row_099' } },
        ],
      }),
    }));
    expect(sweepMocks.state.cursor).toBeNull();
  });

  it('a held lock does not scan or advance the stored cursor', async () => {
    const now = new Date('2026-08-29T14:00:00.000Z');
    const createdAt = new Date('2026-08-26T12:00:00.000Z');
    const stored = { createdAt: createdAt.toISOString(), id: 'row_000' };
    sweepMocks.state.cursor = stored;
    sweepMocks.queryRaw.mockResolvedValueOnce([{ locked: false }]);

    const held = await reconcileStuckPendingRefunds(now);

    expect(held.lockHeld).toBe(true);
    expect(held).not.toEqual({ stuckCount: 0, stuck: [], hasMore: false, cursor: null, lockHeld: false });
    expect(sweepMocks.findMany).not.toHaveBeenCalled();
    expect(sweepMocks.logError).not.toHaveBeenCalled();
    expect(sweepMocks.auditFindUnique).not.toHaveBeenCalled();
    expect(sweepMocks.auditUpsert).not.toHaveBeenCalled();
    expect(sweepMocks.state.cursor).toEqual(stored);

    sweepMocks.queryRaw.mockResolvedValue([{ locked: true }]);
    sweepMocks.findMany.mockResolvedValue([{
      id: 'row_000',
      stripeRefundId: 're_same',
      paymentIntentId: 'pi_same',
      subjectKind: 'REGISTRATION',
      subjectId: 'reg_same',
      eventId: 'evt_1',
      createdAt,
    }]);
    sweepMocks.findFirst.mockResolvedValue(null);
    const freed = await reconcileStuckPendingRefunds(now);
    expect(freed.lockHeld).toBe(false);
    expect(freed.stuck.map(row => row.stripeRefundId)).toEqual(['re_same']);
    expect(sweepMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [
          { createdAt: { gt: createdAt } },
          { createdAt, id: { gt: 'row_000' } },
        ],
      }),
    }));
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
