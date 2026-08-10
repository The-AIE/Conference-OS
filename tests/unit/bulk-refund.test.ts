/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #20 admin bulk proactive refund — partial failure, per-seat amount,
 * shared-PI refusal, audit-first recording, batch cap.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationUpdate: vi.fn(),
  auditLogCreate: vi.fn(),
  transaction: vi.fn(),
  refundsCreate: vi.fn(),
  revalidatePath: vi.fn(),
  getStripe: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stripe', () => ({
  getStripe: mocks.getStripe,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: {
      findMany: mocks.registrationFindMany,
      update: mocks.registrationUpdate,
    },
    auditLog: { create: mocks.auditLogCreate },
    $transaction: mocks.transaction,
  },
}));

// inventory / notifications imports pulled by tickets/actions module graph
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

import { bulkRefundRegistrations } from '@/app/(admin)/organizer/events/[slug]/tickets/actions';

/** Mirrors server-action cap (not exported from "use server" module). */
const BULK_REFUND_MAX_BATCH = 20;

function paidReg(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: 'reg-ok',
    status: 'CONFIRMED',
    stripePaymentId: 'pi_ok',
    paidAmountCents: 14900,
    email: 'ok@example.com',
    groupSeat: null,
    ...overrides,
  };
}

/**
 * findMany is used twice: (1) selected registrations, (2) live siblings by PI.
 * Route by presence of stripePaymentId filter so tests don't depend on call order.
 */
function mockFindMany(args: {
  selected: Record<string, unknown>[];
  siblings?: Array<{ id: string; stripePaymentId: string | null }>;
}) {
  mocks.registrationFindMany.mockImplementation(
    async (query: { where?: { stripePaymentId?: unknown; id?: unknown } }) => {
      if (query?.where && 'stripePaymentId' in (query.where ?? {})) {
        return args.siblings ?? [];
      }
      return args.selected;
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-1',
    slug: 'test-conf',
  });
  mocks.auditLogCreate.mockResolvedValue({ id: 'audit_1' });
  mocks.registrationUpdate.mockResolvedValue({});
  // Default: interactive transaction runs callback with tx mirrors of mocks
  mocks.transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        auditLog: { create: mocks.auditLogCreate },
        registration: { update: mocks.registrationUpdate },
      })
  );
  mocks.getStripe.mockReturnValue({
    refunds: { create: mocks.refundsCreate },
  });
});

describe('bulkRefundRegistrations (#20)', () => {
  it('refunds successes independently when one Stripe call fails (partial failure)', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-ok',
          stripePaymentId: 'pi_ok',
          paidAmountCents: 10000,
        }),
        paidReg({
          id: 'reg-fail',
          stripePaymentId: 'pi_fail',
          paidAmountCents: 10000,
          email: 'fail@example.com',
        }),
      ],
      siblings: [
        { id: 'reg-ok', stripePaymentId: 'pi_ok' },
        { id: 'reg-fail', stripePaymentId: 'pi_fail' },
      ],
    });

    mocks.refundsCreate
      .mockResolvedValueOnce({ id: 're_success_1' })
      .mockRejectedValueOnce(new Error('Stripe: charge already refunded'));

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-ok', 'reg-fail'],
      reason: 'Event cancelled — proactive refunds',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'reg-ok',
            ok: true,
            refundId: 're_success_1',
            previousStatus: 'CONFIRMED',
            amountCents: 10000,
          },
          {
            registrationId: 'reg-fail',
            ok: false,
            error: 'Stripe: charge already refunded',
          },
        ],
      },
    });

    // Success path still ran: AuditLog FIRST then registration cancelled
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registrationUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.registrationUpdate.mock.invocationCallOrder[0]
    );
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'reg-ok' },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'registration.refund',
        entityType: 'Registration',
        entityId: 'reg-ok',
        diff: {
          previousStatus: 'CONFIRMED',
          status: 'CANCELLED',
          eventId: 'event-1',
          stripePaymentId: 'pi_ok',
          stripeRefundId: 're_success_1',
          amountCents: 10000,
          reason: 'Event cancelled — proactive refunds',
        },
      },
    });

    // Both Stripe refunds were attempted (partial failure does not short-circuit)
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(2);
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        payment_intent: 'pi_ok',
        amount: 10000,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-reg-ok',
      })
    );
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        payment_intent: 'pi_fail',
        amount: 10000,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-reg-fail',
      })
    );
  });

  it('skips registrations without a stripePaymentId without calling Stripe', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-free',
          stripePaymentId: null,
          paidAmountCents: null,
          email: 'free@example.com',
        }),
      ],
      siblings: [],
    });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-free'],
      reason: 'test',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'reg-free',
            ok: false,
            error: 'No Stripe payment intent on this registration',
          },
        ],
      },
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('passes per-seat amount for group seats sharing a PaymentIntent', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'seat-1',
          stripePaymentId: 'pi_group',
          paidAmountCents: null,
          groupSeat: { groupOrder: { unitPriceCents: 29900 } },
        }),
      ],
      siblings: [
        { id: 'seat-1', stripePaymentId: 'pi_group' },
        { id: 'seat-2', stripePaymentId: 'pi_group' },
        { id: 'seat-3', stripePaymentId: 'pi_group' },
      ],
    });

    mocks.refundsCreate.mockResolvedValue({ id: 're_seat_1' });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['seat-1'],
      reason: 'Partial group refund',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'seat-1',
            ok: true,
            refundId: 're_seat_1',
            previousStatus: 'CONFIRMED',
            amountCents: 29900,
          },
        ],
      },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_intent: 'pi_group',
        amount: 29900,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-seat-1',
      })
    );
  });

  it('refuses shared-PI refunds when no reliable per-seat amount exists', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'seat-mystery',
          stripePaymentId: 'pi_shared',
          paidAmountCents: null,
          groupSeat: null,
        }),
      ],
      siblings: [
        { id: 'seat-mystery', stripePaymentId: 'pi_shared' },
        { id: 'seat-other', stripePaymentId: 'pi_shared' },
      ],
    });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['seat-mystery'],
      reason: 'try refund',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'seat-mystery',
            ok: false,
            error: expect.stringMatching(/Shared PaymentIntent|manual/i),
          },
        ],
      },
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('reports REFUNDED-BUT-UNRECORDED when DB fails after Stripe success', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-dbfail',
          stripePaymentId: 'pi_db',
          paidAmountCents: 5000,
        }),
      ],
      siblings: [{ id: 'reg-dbfail', stripePaymentId: 'pi_db' }],
    });

    mocks.refundsCreate.mockResolvedValue({ id: 're_money_moved' });
    mocks.transaction.mockRejectedValue(new Error('connection reset'));

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-dbfail'],
      reason: 'db flake path',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'reg-dbfail',
            ok: false,
            unrecorded: true,
            refundId: 're_money_moved',
            error: expect.stringMatching(
              /REFUNDED-BUT-UNRECORDED.*re_money_moved/
            ),
          },
        ],
      },
    });
    // Stripe still called; money moved is not reported as a plain Stripe failure
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });

  it('rejects batches larger than the serverless-safe cap', async () => {
    const ids = Array.from(
      { length: BULK_REFUND_MAX_BATCH + 1 },
      (_, i) => `reg-${i}`
    );

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ids,
      reason: 'too many',
    });

    expect(result).toEqual({
      error: expect.stringMatching(
        new RegExp(`at most ${BULK_REFUND_MAX_BATCH}`, 'i')
      ),
    });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it('allows a full refund (no amount) only when the PI is unique and amount unknown', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-legacy',
          stripePaymentId: 'pi_solo',
          paidAmountCents: null,
          groupSeat: null,
        }),
      ],
      siblings: [{ id: 'reg-legacy', stripePaymentId: 'pi_solo' }],
    });

    mocks.refundsCreate.mockResolvedValue({ id: 're_full' });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-legacy'],
      reason: 'legacy full',
    });

    expect(result).toMatchObject({
      data: {
        results: [
          {
            registrationId: 'reg-legacy',
            ok: true,
            refundId: 're_full',
          },
        ],
      },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_solo' }),
      expect.any(Object)
    );
    // amount must NOT be present on a unique unknown-amount refund
    const createArg = mocks.refundsCreate.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg).not.toHaveProperty('amount');
  });
});
