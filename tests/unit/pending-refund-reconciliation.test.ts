/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sweepMocks = vi.hoisted(() => ({
  retry: vi.fn(),
  findMany: vi.fn(),
  logError: vi.fn(),
  createFunction: vi.fn(
    (config: unknown, handler: unknown) => ({ config, handler })
  ),
}));

vi.mock('@/lib/payments/rejected-payment-refund', async original => ({
  ...await original<typeof import('@/lib/payments/rejected-payment-refund')>(),
  retryDueInvoiceRefunds: sweepMocks.retry,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pendingRefund: { findMany: sweepMocks.findMany },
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
  PENDING_REFUND_STUCK_THRESHOLD_MS,
} from '@/inngest/pending-refund-reconciliation';

describe('#1584 pending-refund reconciliation sweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('the five-minute timer invokes durable invoice retries through a retryable step', async () => {
    sweepMocks.retry.mockResolvedValue({ attempted: 2 });
    const job = invoiceRefundRetries as unknown as { config: unknown; handler: (ctx: unknown) => Promise<unknown> };
    expect(job.config).toEqual({ id: 'invoice-refund-retries', triggers: { cron: '*/5 * * * *' }, retries: 2 });
    const run = vi.fn(async (_name, work) => work());
    await expect(job.handler({ step: { run } })).resolves.toEqual({ attempted: 2 });
    expect(sweepMocks.retry).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('retry-due-invoice-refunds', sweepMocks.retry);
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
        stripeRefundId: true,
        paymentIntentId: true,
        subjectKind: true,
        subjectId: true,
        eventId: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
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
});
