/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #20 admin bulk proactive refund — partial failure, per-seat amount,
 * shared-PI refusal, audit-first recording, batch cap.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationUpdate: vi.fn(),
  auditLogCreate: vi.fn(),
  auditLogFindMany: vi.fn(),
  transaction: vi.fn(),
  refundsCreate: vi.fn(),
  revalidatePath: vi.fn(),
  getStripe: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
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
    auditLog: { create: mocks.auditLogCreate, findMany: mocks.auditLogFindMany },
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

type MemoryRow = Record<string, unknown>;

const registrationTable: MemoryRow[] = [];
const auditTable: MemoryRow[] = [];

function isPlainObject(value: unknown): value is MemoryRow {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function matchesWhere(row: MemoryRow, where: unknown): boolean {
  if (!isPlainObject(where)) return true;
  for (const [key, expected] of Object.entries(where)) {
    const actual = row[key];
    if (isPlainObject(expected)) {
      if ('in' in expected && Array.isArray(expected.in)) {
        if (!expected.in.includes(actual)) return false;
        continue;
      }
      if ('not' in expected) {
        if (actual === expected.not) return false;
        continue;
      }
    }
    if (actual !== expected) return false;
  }
  return true;
}

function applySelect(row: MemoryRow, select: unknown): MemoryRow {
  if (!isPlainObject(select)) return { ...row };
  const out: MemoryRow = {};
  for (const [key, spec] of Object.entries(select)) {
    if (spec === false) continue;
    if (spec === true) {
      out[key] = row[key];
      continue;
    }
    if (isPlainObject(spec)) {
      const nested = row[key];
      const nestedSelect = isPlainObject(spec.select) ? spec.select : spec;
      out[key] =
        nested == null ? nested : applySelect(nested as MemoryRow, nestedSelect);
    }
  }
  return out;
}

function paidReg(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: 'reg-ok',
    eventId: 'event-1',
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
 * The fake applies `where` and `select` to an in-memory table so a mutant
 * that drops `eventId` or `groupSeat` is visible in the returned rows.
 */
function mockFindMany(args: {
  selected: Record<string, unknown>[];
  siblings?: Array<{ id: string; stripePaymentId: string | null }>;
}) {
  registrationTable.length = 0;
  for (const row of args.selected) {
    registrationTable.push({ eventId: 'event-1', ...row });
  }
  for (const sibling of args.siblings ?? []) {
    if (!registrationTable.some((row) => row.id === sibling.id)) {
      registrationTable.push({
        eventId: 'event-1',
        status: 'CONFIRMED',
        ...sibling,
      });
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  registrationTable.length = 0;
  auditTable.length = 0;
  mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-1',
    slug: 'test-conf',
  });
  mocks.registrationFindMany.mockImplementation(
    async (query: { where?: unknown; select?: unknown }) =>
      registrationTable
        .filter((row) => matchesWhere(row, query?.where))
        .map((row) => applySelect(row, query?.select))
  );
  mocks.auditLogCreate.mockImplementation(async ({ data }: { data: MemoryRow }) => {
    const row = { id: `audit_${auditTable.length + 1}`, ...data };
    auditTable.push(row);
    return row;
  });
  mocks.registrationUpdate.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: MemoryRow }) => {
      const row = registrationTable.find((item) => item.id === where.id);
      if (!row) throw new Error(`registration ${where.id} not found`);
      Object.assign(row, data);
      return { ...row };
    }
  );
  // Default: interactive transaction runs callback with tx mirrors of mocks
  mocks.transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        auditLog: { create: mocks.auditLogCreate, findMany: mocks.auditLogFindMany },
        registration: { update: mocks.registrationUpdate },
      })
  );
  mocks.getStripe.mockReturnValue({
    refunds: { create: mocks.refundsCreate },
  });
});

describe('bulkRefundRegistrations (#20)', () => {
  it('does not read or write when requireAdmin denies bulkRefundRegistrations', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-ok'],
      reason: 'Event cancelled',
    });
    expect(result).toEqual({ error: 'Failed to process refunds' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });

  it('refunds successes independently when one Stripe call fails (partial failure)', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-fail',
          stripePaymentId: 'pi_fail',
          paidAmountCents: 10000,
          email: 'fail@example.com',
        }),
        paidReg({
          id: 'reg-ok',
          stripePaymentId: 'pi_ok',
          paidAmountCents: 10000,
        }),
        paidReg({
          id: 'reg-ok-2',
          stripePaymentId: 'pi_ok_2',
          paidAmountCents: 8000,
          email: 'ok2@example.com',
        }),
      ],
      siblings: [
        { id: 'reg-fail', stripePaymentId: 'pi_fail' },
        { id: 'reg-ok', stripePaymentId: 'pi_ok' },
        { id: 'reg-ok-2', stripePaymentId: 'pi_ok_2' },
      ],
    });

    mocks.refundsCreate
      .mockRejectedValueOnce(new Error('Stripe: charge already refunded'))
      .mockResolvedValueOnce({ id: 're_success_1' })
      .mockResolvedValueOnce({ id: 're_success_2' });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-fail', 'reg-ok', 'reg-ok-2'],
      reason: 'Event cancelled — proactive refunds',
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'reg-fail',
            ok: false,
            error: 'Stripe: charge already refunded',
          },
          {
            registrationId: 'reg-ok',
            ok: true,
            refundId: 're_success_1',
            previousStatus: 'CONFIRMED',
            amountCents: 10000,
          },
          {
            registrationId: 'reg-ok-2',
            ok: true,
            refundId: 're_success_2',
            previousStatus: 'CONFIRMED',
            amountCents: 8000,
          },
        ],
      },
    });

    expect(registrationTable.find((row) => row.id === 'reg-fail')?.status).toBe(
      'CONFIRMED'
    );
    expect(registrationTable.find((row) => row.id === 'reg-ok')?.status).toBe(
      'CANCELLED'
    );
    expect(registrationTable.find((row) => row.id === 'reg-ok-2')?.status).toBe(
      'CANCELLED'
    );

    // Success path still ran: AuditLog FIRST then registration cancelled
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(2);
    expect(mocks.registrationUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.auditLogCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.registrationUpdate.mock.invocationCallOrder[0]
    );
    // Persisted audit rows (not spy args): refund id, never the PaymentIntent.
    expect(auditTable).toEqual([
      {
        id: 'audit_1',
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
      {
        id: 'audit_2',
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'registration.refund',
        entityType: 'Registration',
        entityId: 'reg-ok-2',
        diff: {
          previousStatus: 'CONFIRMED',
          status: 'CANCELLED',
          eventId: 'event-1',
          stripePaymentId: 'pi_ok_2',
          stripeRefundId: 're_success_2',
          amountCents: 8000,
          reason: 'Event cancelled — proactive refunds',
        },
      },
    ]);

    // All Stripe refunds were attempted (partial failure does not short-circuit)
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(3);
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        payment_intent: 'pi_fail',
        amount: 10000,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-reg-fail',
      })
    );
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        payment_intent: 'pi_ok',
        amount: 10000,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-reg-ok',
      })
    );
    expect(mocks.refundsCreate).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        payment_intent: 'pi_ok_2',
        amount: 8000,
      }),
      expect.objectContaining({
        idempotencyKey: 'conference-os-refund-reg-ok-2',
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
    expect(registrationTable.find((row) => row.id === 'seat-1')?.status).toBe(
      'CANCELLED'
    );
    expect(registrationTable.find((row) => row.id === 'seat-2')?.status).toBe(
      'CONFIRMED'
    );
  });

  it.each([null, { groupOrder: { unitPriceCents: 5000 } }])('refuses an explicit zero paid amount without falling back to a full or group refund: %j', async groupSeat => {
    mockFindMany({ selected: [paidReg({ id: 'zero-seat', paidAmountCents: 0, groupSeat })], siblings: [] });
    expect(await bulkRefundRegistrations({ eventId: 'event-1', registrationIds: ['zero-seat'], reason: 'Zero allocation' })).toEqual({
      data: { results: [{ registrationId: 'zero-seat', ok: false, error: 'No paid amount to refund on this registration' }] },
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled(); expect(auditTable).toEqual([]);
    expect(registrationTable.find(row => row.id === 'zero-seat')?.status).toBe('CONFIRMED');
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
        paidReg({
          id: 'seat-shared',
          stripePaymentId: 'pi_shared',
          paidAmountCents: null,
          groupSeat: null,
          email: 'shared@example.com',
        }),
      ],
      siblings: [
        { id: 'reg-legacy', stripePaymentId: 'pi_solo' },
        { id: 'seat-shared', stripePaymentId: 'pi_shared' },
        { id: 'seat-other', stripePaymentId: 'pi_shared' },
      ],
    });

    mocks.refundsCreate.mockResolvedValue({ id: 're_full' });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-legacy', 'seat-shared'],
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
          {
            registrationId: 'seat-shared',
            ok: false,
            error: expect.stringMatching(/Shared PaymentIntent|manual/i),
          },
        ],
      },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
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
    expect(registrationTable.find((row) => row.id === 'reg-legacy')?.status).toBe(
      'CANCELLED'
    );
    expect(
      registrationTable.find((row) => row.id === 'seat-shared')?.status
    ).toBe('CONFIRMED');
  });

  it('refuses an ID belonging to another event and does not refund it', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'reg-foreign',
          eventId: 'event-other',
          stripePaymentId: 'pi_foreign',
          paidAmountCents: 5000,
        }),
      ],
    });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['reg-foreign'],
      reason: 'wrong event',
    });

    expect(result).toEqual({
      data: {
        results: [
          {
            registrationId: 'reg-foreign',
            ok: false,
            error: 'Registration not found for this event',
          },
        ],
      },
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(registrationTable.find((row) => row.id === 'reg-foreign')?.status).toBe(
      'CONFIRMED'
    );
  });

  it('refunds the immutable paid amount when group unit price disagrees', async () => {
    mockFindMany({
      selected: [
        paidReg({
          id: 'seat-paid',
          stripePaymentId: 'pi_group',
          paidAmountCents: 5000,
          groupSeat: { groupOrder: { unitPriceCents: 29900 } },
        }),
      ],
      siblings: [
        { id: 'seat-paid', stripePaymentId: 'pi_group' },
        { id: 'seat-2', stripePaymentId: 'pi_group' },
      ],
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_paid' });

    const result = await bulkRefundRegistrations({
      eventId: 'event-1',
      registrationIds: ['seat-paid'],
      reason: 'paid wins',
    });

    expect(result).toMatchObject({
      data: { results: [{ registrationId: 'seat-paid', ok: true, amountCents: 5000 }] },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_group', amount: 5000 }),
      expect.any(Object)
    );
  });
});

it('multi-capture bulk refunds identify the invoice but refuse invented seat attribution', async () => {
  registrationTable.push({ id: 'reg-capture', eventId: 'evt-1', status: 'CONFIRMED', stripePaymentId: null, paidAmountCents: 1000, groupSeat: null, ticketOrder: { stripeInvoiceId: 'in_bulk', paymentStatus: 'PAID' } });
  mocks.auditLogFindMany.mockResolvedValue(['pi_first', 'pi_second'].map(id => ({ id: `stripe-invoice-reconciliation:in_bulk:${id}`, diff: { amountCents: 1000 } })));
  const result = await bulkRefundRegistrations({ eventId: 'evt-1', registrationIds: ['reg-capture'], reason: 'Requested' });
  expect(result).toEqual({ data: { results: [{ registrationId: 'reg-capture', ok: false, error: 'This invoice has multiple captures. Refund its captures in Stripe; a per-seat refund cannot be safely attributed.' }] } });
  expect(mocks.refundsCreate).not.toHaveBeenCalled(); expect(registrationTable[0].status).toBe('CONFIRMED'); expect(auditTable).toEqual([]);
});

it('round4 bulk capture reads are cached per request and invoice within the batch cap', async () => {
  registrationTable.push(...Array.from({ length: 201 }, (_, i) => ({ id: `reg-${i}`, eventId: 'evt-1', status: 'CONFIRMED', stripePaymentId: null, paidAmountCents: 1000, groupSeat: null, ticketOrder: { stripeInvoiceId: i === 200 ? 'in_second' : 'in_bulk', paymentStatus: 'PAID' } })));
  mocks.auditLogFindMany.mockImplementation(async ({ where }) => ['pi_first', 'pi_second'].map(id => ({ id: `stripe-invoice-reconciliation:${where.entityId}:${id}`, diff: { amountCents: 1000 } })));
  const ids = [...Array.from({ length: 19 }, (_, i) => `reg-${i}`), 'reg-200'];
  for (let n = 1; n <= 2; n++) { const result = await bulkRefundRegistrations({ eventId: 'evt-1', registrationIds: ids, reason: 'Requested' });
    expect(result).toEqual({ data: { results: ids.map(registrationId => ({ registrationId, ok: false, error: 'This invoice has multiple captures. Refund its captures in Stripe; a per-seat refund cannot be safely attributed.' })) } }); expect(mocks.auditLogFindMany).toHaveBeenCalledTimes(2 * n); }
  expect(mocks.refundsCreate).not.toHaveBeenCalled(); expect(registrationTable.every(row => row.status === 'CONFIRMED')).toBe(true); expect(auditTable).toEqual([]);
});
