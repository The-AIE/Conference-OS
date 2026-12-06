/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import type Stripe from 'stripe';
import { refundCapturedPayment } from '@/lib/payments/rejected-payment-refund';
import type {
  RefundOutcome,
  RefundReconciliationSubject,
} from '@/lib/payments/rejected-payment-refund';

const mocks = vi.hoisted(() => ({
  activityCreate: vi.fn(), log: vi.fn(), refundsCreate: vi.fn(),
  refundsRetrieve: vi.fn(),
  pendingRefundUpsert: vi.fn(),
  pendingRefundUpdateMany: vi.fn(),
}));

vi.mock('@/lib/logger', async importOriginal => ({ ...await importOriginal<Record<string, unknown>>(), createLogger: () => ({ info: mocks.log, warn: mocks.log, error: mocks.log, debug: mocks.log }) }));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
    domainEvent: { findUnique: async () => null, createMany: mocks.activityCreate },
    pendingRefund: {
      findFirst: async () => null, findUnique: async () => null, deleteMany: async () => ({ count: 0 }),
      upsert: mocks.pendingRefundUpsert,
      updateMany: mocks.pendingRefundUpdateMany,
    },
  },
}));

vi.mock('@/lib/stripe', () => ({
  stripe: {
    paymentIntents: { retrieve: async () => ({ latest_charge: 'ch_invoice' }) },
    charges: { retrieve: async () => ({ amount: 1000, amount_refunded: 0, refunded: false }) },
    refunds: {
      create: mocks.refundsCreate,
      retrieve: mocks.refundsRetrieve,
    },
  },
}));

type MemoryRow = Record<string, unknown>;
const pendingRefundRows: MemoryRow[] = [];

const subject: RefundReconciliationSubject = {
  kind: 'REGISTRATION',
  id: 'registration-1',
  eventId: 'event-1',
};

function paidSession(): Stripe.Checkout.Session {
  return {
    id: 'cs_test_1',
    payment_intent: 'pi_test_1',
  } as Stripe.Checkout.Session;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.activityCreate.mockResolvedValue({ count: 1 });
  pendingRefundRows.length = 0;
  mocks.pendingRefundUpdateMany.mockImplementation(async ({ where, data }: { where: MemoryRow; data: MemoryRow }) => {
    const matches = pendingRefundRows.filter(row => row.stripeRefundId === where.stripeRefundId && row.status === where.status);
    for (const row of matches) Object.assign(row, data);
    return { count: matches.length };
  });
  mocks.refundsCreate.mockResolvedValue({ id: 're_test_1', status: 'succeeded' });
  mocks.refundsRetrieve.mockResolvedValue({ id: 're_test_1', status: 'pending' });
  mocks.pendingRefundUpsert.mockImplementation(
    async ({
      where,
      create,
      update,
    }: {
      where: { stripeRefundId: string };
      create: MemoryRow;
      update: MemoryRow;
    }) => {
      const existing = pendingRefundRows.find(
        (item) => item.stripeRefundId === where.stripeRefundId
      );
      if (existing) {
        Object.assign(existing, update);
        return { ...existing };
      }
      const row = { ...create };
      pendingRefundRows.push(row);
      return { ...row };
    }
  );
});

describe('refundCapturedPayment', () => {
  it('returns succeeded and does not upsert PendingRefund when Stripe returns succeeded', async () => {
    mocks.refundsCreate.mockResolvedValue({ id: 're_ok', status: 'succeeded' });

    const outcome: RefundOutcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    // refundCapturedPayment returns the lifecycle outcome. The Stripe refund id
    // stays on the Refund object; it is not part of this return value.
    expect(outcome).toBe('succeeded');
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.pendingRefundUpsert).not.toHaveBeenCalled();
    expect(pendingRefundRows).toEqual([]);
  });

  // Legacy title: no provider-backed refund row; the uncreated marker still records reconciliation.
  it('returns failed and writes no PendingRefund row when refunds.create throws', async () => {
    mocks.refundsCreate.mockRejectedValue(new Error('stripe unavailable'));

    const outcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    expect(outcome).toBe('failed');
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledTimes(1);
    expect(pendingRefundRows).toEqual([{
      stripeRefundId: 'uncreated:registration-1', paymentIntentId: 'pi_test_1',
      subjectKind: 'REGISTRATION', subjectId: 'registration-1', eventId: 'event-1', status: 'FAILED',
      lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.',
    }]);
  });

  it('writes a PENDING PendingRefund when Stripe returns pending', async () => {
    mocks.refundsCreate.mockResolvedValue({ id: 're_pending', status: 'pending' });
    mocks.refundsRetrieve.mockResolvedValue({ id: 're_pending', status: 'pending' });

    const outcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    expect(outcome).toBe('pending');
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith({
      where: { stripeRefundId: 're_pending' },
      create: {
        stripeRefundId: 're_pending',
        paymentIntentId: 'pi_test_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'registration-1',
        eventId: 'event-1',
        status: 'PENDING',
        lastError: null,
      },
      update: {},
    });
    expect(pendingRefundRows).toEqual([
      {
        stripeRefundId: 're_pending',
        paymentIntentId: 'pi_test_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'registration-1',
        eventId: 'event-1',
        status: 'PENDING',
        lastError: null,
      },
    ]);
  });

  it('writes a PENDING PendingRefund when Stripe returns requires_action', async () => {
    mocks.refundsCreate.mockResolvedValue({
      id: 're_action',
      status: 'requires_action',
    });
    mocks.refundsRetrieve.mockResolvedValue({
      id: 're_action',
      status: 'requires_action',
    });

    const outcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    expect(outcome).toBe('pending');
    expect(pendingRefundRows).toEqual([
      expect.objectContaining({
        stripeRefundId: 're_action',
        status: 'PENDING',
      }),
    ]);
  });

  it('writes a FAILED PendingRefund when Stripe returns failed', async () => {
    mocks.refundsCreate.mockResolvedValue({
      id: 're_failed',
      status: 'failed',
      failure_reason: 'lost_or_stolen_card',
    });

    const outcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    expect(outcome).toBe('failed');
    expect(mocks.refundsRetrieve).not.toHaveBeenCalled();
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith({
      where: { stripeRefundId: 're_failed' },
      create: {
        stripeRefundId: 're_failed',
        paymentIntentId: 'pi_test_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'registration-1',
        eventId: 'event-1',
        status: 'FAILED',
        lastError: 'lost_or_stolen_card',
      },
      update: {},
    });
    expect(pendingRefundRows).toEqual([
      expect.objectContaining({
        stripeRefundId: 're_failed',
        status: 'FAILED',
        lastError: 'lost_or_stolen_card',
      }),
    ]);
  });

  it('writes a FAILED PendingRefund when Stripe returns canceled', async () => {
    mocks.refundsCreate.mockResolvedValue({
      id: 're_canceled',
      status: 'canceled',
      failure_reason: 'expired_or_canceled_card',
    });

    const outcome = await refundCapturedPayment(
      paidSession(),
      'registration-1',
      subject
    );

    expect(outcome).toBe('failed');
    expect(pendingRefundRows).toEqual([
      expect.objectContaining({
        stripeRefundId: 're_canceled',
        status: 'FAILED',
        lastError: 'expired_or_canceled_card',
      }),
    ]);
  });

  it('calls refunds.create twice with idempotency key conference-os-refund-<scope>', async () => {
    const scope = 'registration-1';
    await refundCapturedPayment(paidSession(), scope, subject);
    await refundCapturedPayment(paidSession(), scope, subject);

    const key = `conference-os-refund-${scope}`;
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(2);
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      1,
      { payment_intent: 'pi_test_1' },
      { idempotencyKey: key }
    );
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      2,
      { payment_intent: 'pi_test_1' },
      { idempotencyKey: key }
    );
  });

  it('uses the passed scope in the idempotency key', async () => {
    await refundCapturedPayment(paidSession(), 'group-order-9', {
      kind: 'GROUP_ORDER',
      id: 'order-9',
      eventId: 'event-1',
    });

    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_test_1' },
      { idempotencyKey: 'conference-os-refund-group-order-9' }
    );
  });
});

it('records invoice refund identity without inventing a checkout session (#525)', async () => {
  await refundCapturedPayment({ invoiceId: 'in_invoice', payment_intent: 'pi_invoice', amount_total: 1000 }, 'invoice-refund', subject);
  const written = JSON.stringify(mocks.activityCreate.mock.calls);
  expect(written).toContain('"stripeInvoiceId":"in_invoice"');
  expect(written).not.toContain('"sessionId"');
});
it.each(['succeeded', 'pending', 'failed'])('keeps refund %s logs free of payment and subject identifiers (#525)', async status => {
  mocks.refundsCreate.mockResolvedValue({ id: 're_private', status });
  await refundCapturedPayment(paidSession(), 'registration-1', subject);
  expect(mocks.log).toHaveBeenCalled();
  const logged = JSON.stringify(mocks.log.mock.calls);
  for (const identifier of ['pi_test_1', 'cs_test_1', 're_private', subject.id, subject.eventId]) expect(logged).not.toContain(identifier);
});
