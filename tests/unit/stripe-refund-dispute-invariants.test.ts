/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1293 oracle — webhook replay / out-of-order suite.
 *
 * Each test attempts to VIOLATE one named invariant (I1–I7). A green
 * suite is proof the handlers refused the violation. This file is the
 * acceptance oracle; implement handlers against it, not the other way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { RegistrationStatus } from '@prisma/client';
import { createMemoryIdempotencyStore } from '@/lib/idempotency';
import { transferUnavailableReason } from '@/lib/ticket-transfer';
import { registrationGrantsWorkshopAccess } from '@/lib/workshop-access';
import { reconcileCheckInScan } from '@/lib/checkin-reconciliation';
import { activityRowId } from '@/lib/activity-write';
import {
  createMemoryPaymentStateStore,
  createPrismaPaymentStateStore,
  handlePaymentLifecycleEvent,
  isKnownStripeWebhookEventType,
  isPaymentLifecycleEventType,
  stripeObjectId,
  type CanonicalCharge,
  type CanonicalDispute,
  type CanonicalRefund,
  type LiveRegistration,
  type PendingRefundRecord,
  type StripeCanonicalReader,
  type StripeEventLike,
} from '@/lib/registration-payment-state';
import { prisma } from '@/lib/db';

const routeMocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {},
    auditLog: {},
    // #1584: every applyRefundState call checks for a matching PendingRefund
    // row first. Defaulting to "none found" here means every EXISTING test
    // in this file (none of which are about #1584) falls straight through
    // to its original code path, unaffected.
    pendingRefund: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
    domainEvent: {
      findUnique: vi.fn(async () => null),
      update: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/lib/stripe', () => ({
  stripe: {
    webhooks: { constructEvent: routeMocks.constructEvent },
    charges: { retrieve: vi.fn() },
    refunds: { retrieve: vi.fn() },
    disputes: { retrieve: vi.fn() },
  },
  getStripe: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  createLogger: (scope: string) => ({
    scope,
    debug: vi.fn(),
    info: routeMocks.logInfo,
    warn: routeMocks.logWarn,
    error: routeMocks.logError,
    appError: vi.fn(),
  }),
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
  retryFailedSlackRegistrationConfirmation: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

import { POST } from '@/app/api/webhooks/stripe/route';

const originalWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_invariants';
});

afterEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = originalWebhookSecret;
});

function soloReg(
  overrides: Partial<LiveRegistration> = {}
): LiveRegistration {
  return {
    id: 'reg_solo',
    eventId: 'evt_1',
    status: 'CONFIRMED',
    stripePaymentId: 'pi_solo',
    paidAmountCents: 12000,
    ...overrides,
  };
}

function groupRegs(): LiveRegistration[] {
  return [
    {
      id: 'reg_a',
      eventId: 'evt_1',
      status: 'CONFIRMED',
      stripePaymentId: 'pi_group',
      paidAmountCents: 8000,
    },
    {
      id: 'reg_b',
      eventId: 'evt_1',
      status: 'CONFIRMED',
      stripePaymentId: 'pi_group',
      paidAmountCents: 12000,
    },
  ];
}

function chargeFixture(
  overrides: Partial<CanonicalCharge> = {}
): CanonicalCharge {
  return {
    id: 'ch_1',
    amount: 12000,
    amount_refunded: 0,
    refunded: false,
    payment_intent: 'pi_solo',
    ...overrides,
  };
}

function refundFixture(
  overrides: Partial<CanonicalRefund> = {}
): CanonicalRefund {
  return {
    id: 're_1',
    amount: 12000,
    status: 'succeeded',
    payment_intent: 'pi_solo',
    charge: 'ch_1',
    metadata: {},
    ...overrides,
  };
}

function disputeFixture(
  overrides: Partial<CanonicalDispute> = {}
): CanonicalDispute {
  return {
    id: 'dp_1',
    amount: 12000,
    status: 'needs_response',
    charge: 'ch_1',
    payment_intent: 'pi_solo',
    ...overrides,
  };
}

function eventFixture(
  type: string,
  object: { id: string } & Record<string, unknown>,
  eventId = `evt_${type}_${object.id}`
): StripeEventLike {
  return {
    id: eventId,
    type,
    data: { object },
  };
}

function reader(objects: {
  charges?: Record<string, CanonicalCharge>;
  refunds?: Record<string, CanonicalRefund>;
  disputes?: Record<string, CanonicalDispute>;
}): StripeCanonicalReader {
  return {
    async retrieveCharge(id) {
      const found = objects.charges?.[id];
      if (!found) throw new Error(`missing charge ${id}`);
      return found;
    },
    async retrieveRefund(id) {
      const found = objects.refunds?.[id] ?? Object.values(objects.charges ?? {}).flatMap(charge => charge.refunds?.data ?? []).find(refund => refund.id === id);
      if (!found) throw new Error(`missing refund ${id}`);
      return found;
    },
    async retrieveDispute(id) {
      const found = objects.disputes?.[id];
      if (!found) throw new Error(`missing dispute ${id}`);
      return found;
    },
  };
}

async function apply(
  event: StripeEventLike,
  regs: LiveRegistration[],
  stripe: StripeCanonicalReader,
  idempotency = createMemoryIdempotencyStore(),
  pendingRefunds: PendingRefundRecord[] = []
) {
  const store = createMemoryPaymentStateStore(regs, pendingRefunds);
  const result = await handlePaymentLifecycleEvent({
    event,
    store,
    stripe,
    idempotencyStore: idempotency,
  });
  return { store, result, idempotency };
}

describe('oracle classification', () => {
  it('shares object-ID parsing for strings, expanded objects, and missing or malformed IDs', () => {
    expect(stripeObjectId('pi_shared')).toBe('pi_shared');
    expect(stripeObjectId({ id: 'pi_shared' })).toBe('pi_shared');
    for (const value of [null, undefined, {}, { id: 12 }, 12]) expect(stripeObjectId(value)).toBeNull();
  });
  it('treats refund and dispute types as lifecycle events', () => {
    expect(isPaymentLifecycleEventType('charge.refunded')).toBe(true);
    expect(isPaymentLifecycleEventType('refund.updated')).toBe(true);
    expect(isPaymentLifecycleEventType('charge.dispute.created')).toBe(true);
    expect(isPaymentLifecycleEventType('charge.dispute.closed')).toBe(true);
    expect(isPaymentLifecycleEventType('checkout.session.completed')).toBe(
      false
    );
  });
});

describe('I1 — no valid ticket without held money', () => {
  it.each(['pending', 'unknown', 'missing'])('historical aggregate authority respects the exact %s refund outcome', async status => {
    const refund = refundFixture({ status });
    const charge = chargeFixture({ amount_refunded: 12000, refunded: true,
      refunds: status === 'missing' ? undefined : { data: [refund] } });
    const { store, result } = await apply(eventFixture('charge.refunded', { id: charge.id }), [soloReg()],
      reader({ charges: { [charge.id]: charge }, refunds: { [refund.id]: refund } }));
    expect(store.registrations[0].status).toBe(status === 'missing' ? 'CANCELLED' : 'CONFIRMED');
    if (status === 'missing') {
      expect(result.transitions).toEqual([{ registrationId: 'reg_solo', from: 'CONFIRMED', to: 'CANCELLED' }]);
      expect(store.audits).toHaveLength(1);
      return;
    }
    expect(result.transitions).toEqual([]);
    expect(store.audits).toEqual([]);
  });
  it('violates I1 if a full charge.refunded leaves the registration CONFIRMED', async () => {
    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const { store } = await apply(
      eventFixture('charge.refunded', { id: 'ch_1', refunded: false }),
      [soloReg()],
      reader({ charges: { ch_1: full } })
    );

    expect(store.registrations[0].status).not.toBe('CONFIRMED');
    expect(store.registrations[0].status).toBe('CANCELLED');
  });

  it('violates I1 if CHECKED_IN stays live after a full refund', async () => {
    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const { store } = await apply(
      eventFixture('charge.refunded', { id: 'ch_1' }),
      [soloReg({ status: 'CHECKED_IN' })],
      reader({ charges: { ch_1: full } })
    );
    expect(store.registrations[0].status).toBe('CANCELLED');
  });

  it('violates I1 if a fully refunded group PaymentIntent leaves any seat CONFIRMED', async () => {
    const full = chargeFixture({
      id: 'ch_g',
      amount: 20000,
      amount_refunded: 20000,
      refunded: true,
      payment_intent: 'pi_group',
      refunds: {
        data: [
          refundFixture({
            id: 're_g',
            amount: 20000,
            payment_intent: 'pi_group',
            charge: 'ch_g',
          }),
        ],
      },
    });
    const { store } = await apply(
      eventFixture('charge.refunded', { id: 'ch_g' }),
      groupRegs(),
      reader({ charges: { ch_g: full } })
    );
    expect(store.registrations.every((row) => row.status === 'CANCELLED')).toBe(
      true
    );
  });
});

describe('I2 — partial refunds never silently degrade', () => {
  it('violates I2 if a partial refund cancels a still-funded solo registration', async () => {
    const partialCharge = chargeFixture({
      amount_refunded: 4000,
      refunded: false,
      refunds: { data: [refundFixture({ id: 're_part', amount: 4000 })] },
    });
    const { store } = await apply(
      eventFixture('charge.refunded', { id: 'ch_1' }),
      [soloReg()],
      reader({
        charges: { ch_1: partialCharge },
      })
    );
    expect(store.registrations[0].status).toBe('CONFIRMED');
    expect(
      store.audits.some(
        (entry) =>
          entry.action === 'registration.partial_refund' &&
          entry.diff.amountCents === 4000
      )
    ).toBe(true);
  });

  it('violates I2 if refund.updated that completes the refund leaves CONFIRMED', async () => {
    const completing = refundFixture({ id: 're_rest', amount: 12000 });
    const fullCharge = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
    });
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_rest' }),
      [soloReg()],
      reader({
        refunds: { re_rest: completing },
        charges: { ch_1: fullCharge },
      })
    );
    expect(store.registrations[0].status).toBe('CANCELLED');
  });

  it('violates I2 if an ambiguous group partial cancels a seat', async () => {
    const ambiguous = refundFixture({
      id: 're_amb',
      amount: 8000,
      payment_intent: 'pi_group',
      charge: 'ch_g',
      metadata: {},
    });
    const charge = chargeFixture({
      id: 'ch_g',
      amount: 16000,
      amount_refunded: 8000,
      refunded: false,
      payment_intent: 'pi_group',
    });
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_amb' }),
      [
        { ...groupRegs()[0], paidAmountCents: 8000 },
        { ...groupRegs()[1], paidAmountCents: 8000 },
      ],
      reader({
        refunds: { re_amb: ambiguous },
        charges: { ch_g: charge },
      })
    );
    expect(store.registrations.map((row) => row.status)).toEqual([
      'CONFIRMED',
      'CONFIRMED',
    ]);
    expect(
      store.audits.some(
        (entry) =>
          entry.action === 'registration.refund_unmapped' &&
          entry.diff.reconciliationRequired === true
      )
    ).toBe(true);
  });

  it('maps a group refund to the seat stamped in refund metadata', async () => {
    const stamped = refundFixture({
      id: 're_meta',
      amount: 5000,
      payment_intent: 'pi_group',
      charge: 'ch_g',
      metadata: { registrationId: 'reg_a' },
    });
    const charge = chargeFixture({
      id: 'ch_g',
      amount: 20000,
      amount_refunded: 5000,
      refunded: false,
      payment_intent: 'pi_group',
    });
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_meta' }),
      groupRegs(),
      reader({
        refunds: { re_meta: stamped },
        charges: { ch_g: charge },
      })
    );
    expect(store.registrations.find((row) => row.id === 'reg_a')?.status).toBe(
      'CONFIRMED'
    );
    expect(store.registrations.find((row) => row.id === 'reg_b')?.status).toBe(
      'CONFIRMED'
    );
    expect(
      store.audits.some(
        (entry) =>
          entry.entityId === 'reg_a' &&
          entry.action === 'registration.partial_refund' &&
          entry.diff.amountCents === 5000
      )
    ).toBe(true);
  });

  it('cancels only the uniquely matched group seat on a partial refund', async () => {
    const matched = refundFixture({
      id: 're_b',
      amount: 12000,
      payment_intent: 'pi_group',
      charge: 'ch_g',
    });
    const charge = chargeFixture({
      id: 'ch_g',
      amount: 20000,
      amount_refunded: 12000,
      refunded: false,
      payment_intent: 'pi_group',
    });
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_b' }),
      groupRegs(),
      reader({
        refunds: { re_b: matched },
        charges: { ch_g: charge },
      })
    );
    expect(store.registrations.find((row) => row.id === 'reg_a')?.status).toBe(
      'CONFIRMED'
    );
    expect(store.registrations.find((row) => row.id === 'reg_b')?.status).toBe(
      'CANCELLED'
    );
  });
});

describe('I3 — dispute freezes, never deletes', () => {
  it('violates I3 if charge.dispute.created cancels instead of freezing', async () => {
    const { store } = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }),
      [soloReg()],
      reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      })
    );
    expect(store.registrations[0].status).not.toBe('CANCELLED');
    expect(store.registrations[0].status).toBe('DISPUTED');
  });

  it('violates I3 if a disputed ticket can still check in or transfer', async () => {
    const { store } = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }),
      [soloReg()],
      reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      })
    );
    const status = store.registrations[0].status;
    expect(status).toBe('DISPUTED');
    expect(status === RegistrationStatus.CONFIRMED).toBe(false);
    expect(
      transferUnavailableReason({
        transfersEnabled: true,
        cutoffAt: new Date('2099-01-01T00:00:00.000Z'),
        status,
        checkInAt: null,
      })
    ).toBe('Only confirmed tickets can be transferred');
    expect(registrationGrantsWorkshopAccess('user_1', status)).toBe(false);

    const db = prisma as unknown as {
      registration: {
        findFirst: ReturnType<typeof vi.fn>;
        updateMany: ReturnType<typeof vi.fn>;
      };
    };
    db.registration.findFirst = vi.fn(async () => ({
      id: 'reg_solo',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      avatarUrl: null,
      status: 'DISPUTED',
      checkInAt: null,
      clerkUserId: 'user_1',
      ticketType: { name: 'General' },
    }));
    db.registration.updateMany = vi.fn(async () => ({ count: 0 }));
    const now = new Date('2026-07-19T16:00:00.000Z');
    const scan = await reconcileCheckInScan(
      'evt_1',
      {
        clientScanId: 'scan-1',
        scannedAt: '2026-07-19T15:55:00.000Z',
        qrCode: 'qr-1',
      },
      now
    );
    expect(scan).toMatchObject({
      status: 'conflict',
      code: 'REGISTRATION_DISPUTED',
    });
    expect(db.registration.updateMany).not.toHaveBeenCalled();
    expect(db.registration.findFirst).toHaveBeenCalled();
  });

  it('closure won restores CONFIRMED when the charge is still held', async () => {
    const idempotency = createMemoryIdempotencyStore();
    const stripe = reader({
      disputes: {
        dp_1: disputeFixture({ status: 'needs_response' }),
      },
      charges: { ch_1: chargeFixture() },
    });
    const first = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_open'),
      [soloReg()],
      stripe,
      idempotency
    );
    expect(first.store.registrations[0].status).toBe('DISPUTED');

    const closed = await handlePaymentLifecycleEvent({
      event: eventFixture(
        'charge.dispute.closed',
        { id: 'dp_1' },
        'evt_closed'
      ),
      store: first.store,
      stripe: reader({
        disputes: { dp_1: disputeFixture({ status: 'won' }) },
        charges: { ch_1: chargeFixture() },
      }),
      idempotencyStore: idempotency,
    });
    expect(closed.transitions.some((item) => item.to === 'CONFIRMED')).toBe(
      true
    );
    expect(first.store.registrations[0].status).toBe('CONFIRMED');
  });

  it('closure lost finalizes CANCELLED and does not leave a live ticket', async () => {
    const idempotency = createMemoryIdempotencyStore();
    const opened = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_open'),
      [soloReg()],
      reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      }),
      idempotency
    );
    await handlePaymentLifecycleEvent({
      event: eventFixture(
        'charge.dispute.closed',
        { id: 'dp_1' },
        'evt_lost'
      ),
      store: opened.store,
      stripe: reader({
        disputes: { dp_1: disputeFixture({ status: 'lost' }) },
        charges: {
          ch_1: chargeFixture({
            amount_refunded: 0,
            refunded: false,
          }),
        },
      }),
      idempotencyStore: idempotency,
    });
    expect(opened.store.registrations[0].status).toBe('CANCELLED');
  });

  it('a won dispute cannot restore a fully refunded charge', async () => {
    const idempotency = createMemoryIdempotencyStore();
    const opened = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_open_won'),
      [soloReg()],
      reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      }),
      idempotency
    );
    await handlePaymentLifecycleEvent({
      event: eventFixture(
        'charge.dispute.closed',
        { id: 'dp_1' },
        'evt_won_refunded'
      ),
      store: opened.store,
      stripe: reader({
        disputes: { dp_1: disputeFixture({ status: 'won' }) },
        charges: {
          ch_1: chargeFixture({
            amount_refunded: 12000,
            refunded: true,
          }),
        },
      }),
      idempotencyStore: idempotency,
    });
    expect(opened.store.registrations[0].status).toBe('CANCELLED');
  });
});

describe('I4 — idempotent replay', () => {
  it('violates I4 if replaying charge.refunded double-applies or duplicates the audit', async () => {
    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const store = createMemoryPaymentStateStore([soloReg()]);
    const idempotency = createMemoryIdempotencyStore();
    const event = eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_replay');
    const stripe = reader({ charges: { ch_1: full } });

    await handlePaymentLifecycleEvent({
      event,
      store,
      stripe,
      idempotencyStore: idempotency,
    });
    await handlePaymentLifecycleEvent({
      event,
      store,
      stripe,
      idempotencyStore: idempotency,
    });
    await handlePaymentLifecycleEvent({
      event,
      store,
      stripe,
      idempotencyStore: idempotency,
    });

    expect(store.registrations[0].status).toBe('CANCELLED');
    expect(
      store.audits.filter((entry) => entry.diff.stripeEventId === 'evt_replay')
    ).toHaveLength(1);
  });

  it('violates I4 if replaying dispute.created writes two freeze audits', async () => {
    const store = createMemoryPaymentStateStore([soloReg()]);
    const idempotency = createMemoryIdempotencyStore();
    const event = eventFixture(
      'charge.dispute.created',
      { id: 'dp_1' },
      'evt_dp_replay'
    );
    const stripe = reader({
      disputes: { dp_1: disputeFixture() },
      charges: { ch_1: chargeFixture() },
    });
    await handlePaymentLifecycleEvent({
      event,
      store,
      stripe,
      idempotencyStore: idempotency,
    });
    await handlePaymentLifecycleEvent({
      event,
      store,
      stripe,
      idempotencyStore: idempotency,
    });
    expect(store.registrations[0].status).toBe('DISPUTED');
    expect(
      store.audits.filter((entry) => entry.action === 'registration.dispute_opened')
    ).toHaveLength(1);
  });
});

describe('I5 — out-of-order safety', () => {
  it('violates I5 if a stale charge.refunded payload is trusted over the current Charge', async () => {
    const current = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const { store } = await apply(
      eventFixture('charge.refunded', {
        id: 'ch_1',
        refunded: false,
        amount_refunded: 0,
      }),
      [soloReg()],
      reader({ charges: { ch_1: current } })
    );
    expect(store.registrations[0].status).toBe('CANCELLED');
  });

  it('violates I5 if refund.updated arriving before charge.refunded corrupts state', async () => {
    const store = createMemoryPaymentStateStore([soloReg()]);
    const idempotency = createMemoryIdempotencyStore();
    const fullRefund = refundFixture({ id: 're_1', amount: 12000 });
    const fullCharge = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
    });

    await handlePaymentLifecycleEvent({
      event: eventFixture('refund.updated', { id: 're_1' }, 'evt_ru_first'),
      store,
      stripe: reader({
        refunds: { re_1: fullRefund },
        charges: { ch_1: fullCharge },
      }),
      idempotencyStore: idempotency,
    });
    expect(store.registrations[0].status).toBe('CANCELLED');

    await handlePaymentLifecycleEvent({
      event: eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_cr_second'),
      store,
      stripe: reader({
        charges: {
          ch_1: {
            ...fullCharge,
            refunds: { data: [fullRefund] },
          },
        },
      }),
      idempotencyStore: idempotency,
    });
    expect(store.registrations[0].status).toBe('CANCELLED');
    expect(
      store.audits.filter((entry) => entry.diff.status === 'CANCELLED')
    ).toHaveLength(1);
  });

  it('violates I5 if a dispute-before-refund sequence cancels instead of freezing', async () => {
    const store = createMemoryPaymentStateStore([soloReg()]);
    const idempotency = createMemoryIdempotencyStore();

    await handlePaymentLifecycleEvent({
      event: eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_dp'),
      store,
      stripe: reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      }),
      idempotencyStore: idempotency,
    });
    expect(store.registrations[0].status).toBe('DISPUTED');

    await handlePaymentLifecycleEvent({
      event: eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_rf'),
      store,
      stripe: reader({
        charges: {
          ch_1: chargeFixture({
            amount_refunded: 12000,
            refunded: true,
            refunds: { data: [refundFixture()] },
          }),
        },
      }),
      idempotencyStore: idempotency,
    });
    expect(store.registrations[0].status).toBe('DISPUTED');
    expect(store.registrations[0].status).not.toBe('CANCELLED');
  });

  it('does not cancel when the current Refund status is failed', async () => {
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_fail' }),
      [soloReg()],
      reader({
        refunds: {
          re_fail: refundFixture({
            id: 're_fail',
            status: 'failed',
          }),
        },
        charges: { ch_1: chargeFixture() },
      })
    );
    expect(store.registrations[0].status).toBe('CONFIRMED');
  });
});

describe('refund restoration and operational alert regressions (#665)', () => {
  it.each(['refund', 'dispute', 'unmapped'])('round 6 emits actionable safe %s alerts', async kind => {
    const refund = refundFixture({ amount: 17, metadata: { registrationId: 'PrivateSentinel@example.com' } });
    const dispute = disputeFixture({ payment_intent: null, status: 'PrivateSentinel@example.com' });
    await apply(eventFixture(kind === 'dispute' ? 'charge.dispute.created' : 'refund.updated', { id: kind === 'dispute' ? 'dp_1' : 're_1' }),
      kind === 'unmapped' ? [soloReg(), soloReg({ id: 'second' })] : [], reader({
        charges: { ch_1: chargeFixture({ payment_intent: kind === 'dispute' ? null : 'pi_solo' }) },
        refunds: { re_1: refund }, disputes: { dp_1: dispute },
      }));
    const calls = kind === 'unmapped' ? routeMocks.logError.mock.calls : routeMocks.logWarn.mock.calls;
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).toContain(kind === 'dispute' ? 'dp_1' : 'pi_solo');
    if (kind === 'unmapped') expect(JSON.stringify(calls)).toContain('re_1');
    expect(JSON.stringify([routeMocks.logInfo.mock.calls, calls])).not.toContain('PrivateSentinel');
    expect(JSON.stringify(calls)).not.toContain('"paymentId":null');
  });

  it.each(['failed', 'canceled'])('keeps historical pending-A seats cancelled after B fully refunds and A becomes %s', async status => {
    const store = createMemoryPaymentStateStore([soloReg({ status: 'CANCELLED' })]);
    // Persisted cancellation from the historical pending-refund handler.
    await store.createAudit({ action: 'registration.external_refund', entityId: 'reg_solo', diff: {
      stripeRefundId: 're_1', refundStatus: 'pending', previousStatus: 'CONFIRMED', status: 'CANCELLED',
    } });
    const idempotencyStore = createMemoryIdempotencyStore();
    const charge = chargeFixture();
    const refunds = { re_1: refundFixture({ status: 'pending' }), re_b: refundFixture({ id: 're_b' }) };
    const stripe = reader({ charges: { ch_1: charge }, refunds });
    const deliver = (id: string, eventId: string) => handlePaymentLifecycleEvent({
      event: eventFixture('refund.updated', { id }, eventId), store, stripe, idempotencyStore,
    });
    expect((await deliver('re_1', 'evt_pending')).transitions).toEqual([]);
    charge.amount_refunded = charge.amount; // Exercise the totals guard even if refunded is false.
    expect((await deliver('re_b', 'evt_success_b')).transitions).toEqual([]);
    refunds.re_1.status = status;
    for (const eventId of ['evt_failed_a', 'evt_failed_a', 'evt_failed_a_again']) {
      expect((await deliver('re_1', eventId)).transitions).toEqual([]);
      expect(store.registrations[0].status).toBe('CANCELLED');
      expect(store.audits).toHaveLength(1);
    }
  });

  it.each(['failed', 'canceled'])('restores failed/cancelled A exactly once when money remains: %s', async status => {
    const store = createMemoryPaymentStateStore([soloReg()]);
    const charge = chargeFixture();
    const refund = refundFixture();
    const stripe = reader({ charges: { ch_1: charge }, refunds: { re_1: refund } });
    const idempotencyStore = createMemoryIdempotencyStore();
    const deliver = (eventId: string) => handlePaymentLifecycleEvent({
      event: eventFixture('refund.updated', { id: 're_1' }, eventId), store, stripe, idempotencyStore,
    });
    expect((await deliver('evt_cancel')).transitions).toHaveLength(1);
    refund.status = status;
    expect((await deliver('evt_restore')).transitions).toEqual([{ registrationId: 'reg_solo', from: 'CANCELLED', to: 'CONFIRMED' }]);
    expect((await deliver('evt_restore')).replayed).toBe(true);
    expect((await deliver('evt_restore_again')).transitions).toEqual([]);
    expect(store.registrations[0].status).toBe('CONFIRMED');
    expect(store.audits).toHaveLength(2);
  });

  it.each(['failed', 'canceled'])('alerts once at error with approved reconciliation context for pending refund %s', async status => {
    const pending: PendingRefundRecord = { stripeRefundId: 're_1', subjectKind: 'GROUP_ORDER', subjectId: 'order_1', eventId: 'evt_1', status: 'PENDING' };
    const store = createMemoryPaymentStateStore([soloReg({ status: 'CANCELLED' })], [pending]);
    const stripe = reader({ charges: { ch_1: chargeFixture() }, refunds: { re_1: refundFixture({
      status, failure_reason: 'RawProviderTextSentinel', metadata: { registrationId: 'UnrelatedSubjectSentinel', token: 'PrivateTokenSentinel' },
    }) } });
    const idempotencyStore = createMemoryIdempotencyStore();
    for (const eventId of ['evt_alert', 'evt_alert', 'evt_alert_again']) await handlePaymentLifecycleEvent({
      event: eventFixture('refund.failed', { id: 're_1' }, eventId), store, stripe, idempotencyStore,
    });
    expect(routeMocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Pending refund resolved: FAILED — manual reconciliation required', undefined,
      { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED', stripeEventId: 'evt_alert', stripeRefundId: 're_1',
        subjectKind: 'GROUP_ORDER', subjectId: 'order_1', eventId: 'evt_1', failureReason: 'refund_failed' },
    );
    expect(routeMocks.logInfo).not.toHaveBeenCalled();
    const logs = JSON.stringify([routeMocks.logError.mock.calls, routeMocks.logInfo.mock.calls, routeMocks.logWarn.mock.calls]);
    for (const sentinel of ['RawProviderTextSentinel', 'UnrelatedSubjectSentinel', 'PrivateTokenSentinel', 'pi_solo', 'reg_solo']) expect(logs).not.toContain(sentinel);
    expect(store.refundActivities).toHaveLength(1);
    expect(store.registrations[0].status).toBe('CANCELLED');
  });

  it('alerts for an opened dispute at error with affected registrations and no unrelated context', async () => {
    const store = createMemoryPaymentStateStore([soloReg(), soloReg({ id: 'UnrelatedSubjectSentinel', stripePaymentId: 'pi_unrelated' })]);
    const stripe = reader({ charges: { ch_1: chargeFixture() }, disputes: { dp_1: {
      ...disputeFixture(), ...{ metadata: { token: 'PrivateTokenSentinel' }, reason: 'RawProviderTextSentinel' },
    } } });
    const input = { event: eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_dispute_alert'), store, stripe, idempotencyStore: createMemoryIdempotencyStore() };
    expect((await handlePaymentLifecycleEvent(input)).transitions).toHaveLength(1);
    expect((await handlePaymentLifecycleEvent(input)).replayed).toBe(true);
    expect(routeMocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Stripe dispute opened — registration frozen, not cancelled', undefined,
      { code: 'PAY_DISPUTE', stripeEventId: 'evt_dispute_alert', paymentIntentId: 'pi_solo', disputeId: 'dp_1',
        disputeStatus: 'needs_response', registrationIds: ['reg_solo'] },
    );
    expect(routeMocks.logInfo).not.toHaveBeenCalled();
    const logs = JSON.stringify([routeMocks.logError.mock.calls, routeMocks.logInfo.mock.calls, routeMocks.logWarn.mock.calls]);
    for (const sentinel of ['RawProviderTextSentinel', 'UnrelatedSubjectSentinel', 'PrivateTokenSentinel', 'pi_unrelated']) expect(logs).not.toContain(sentinel);
    expect(store.registrations.map(row => row.status)).toEqual(['DISPUTED', 'CONFIRMED']);
  });

  it('keeps successful pending-refund reconciliation and unrelated dispute diagnostics below error', async () => {
    await apply(eventFixture('refund.updated', { id: 're_1' }), [], reader({
      charges: { ch_1: chargeFixture() }, refunds: { re_1: refundFixture() },
    }), createMemoryIdempotencyStore(), [{ stripeRefundId: 're_1', subjectKind: 'REGISTRATION', subjectId: 'reg_solo', eventId: 'evt_1', status: 'PENDING' }]);
    await apply(eventFixture('charge.dispute.created', { id: 'dp_1' }), [], reader({
      charges: { ch_1: chargeFixture() }, disputes: { dp_1: disputeFixture() },
    }));
    expect(routeMocks.logError).not.toHaveBeenCalled();
    expect(routeMocks.logInfo.mock.calls.map(call => call[1].classification)).toEqual(['succeeded']);
    expect(routeMocks.logWarn).toHaveBeenCalledWith('Payment lifecycle', { code: 'PAY_DISPUTE', classification: 'unrelated_payment', paymentId: 'pi_solo', disputeId: 'dp_1' });
  });
});

describe('I6 — unknown events are ignored loudly', () => {
  it('does not classify invoice.paid as a known or lifecycle type', () => {
    expect(isKnownStripeWebhookEventType('invoice.paid')).toBe(false);
    expect(isPaymentLifecycleEventType('invoice.paid')).toBe(false);
    expect(isKnownStripeWebhookEventType('charge.refunded')).toBe(true);
  });

  it('violates I6 if an unknown event type returns 500 or is silently dropped without a log', async () => {
    routeMocks.constructEvent.mockReturnValue({
      id: 'evt_unknown',
      type: 'invoice.created',
      data: { object: { id: 'in_1' } },
    });
    const response = await POST(
      new NextRequest('http://localhost:3000/api/webhooks/stripe', {
        method: 'POST',
        body: '{}',
        headers: { 'stripe-signature': 'test-signature' },
      })
    );
    expect(response.status).toBe(200);
    expect(routeMocks.logWarn).toHaveBeenCalledWith(
      'Ignoring unhandled Stripe event type',
      expect.objectContaining({
        eventType: 'invoice.created',
        eventId: 'evt_unknown',
      })
    );
  });
});

describe('I7 — audit trail carries the Stripe event id', () => {
  it('violates I7 if a refund transition is written without the event id', async () => {
    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const { store, result } = await apply(
      eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_i7_refund'),
      [soloReg()],
      reader({ charges: { ch_1: full } })
    );
    expect(result.transitions).toHaveLength(1);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0].diff.stripeEventId).toBe('evt_i7_refund');
  });

  it('violates I7 if a dispute freeze is written without the event id', async () => {
    const { store } = await apply(
      eventFixture('charge.dispute.created', { id: 'dp_1' }, 'evt_i7_dp'),
      [soloReg()],
      reader({
        disputes: { dp_1: disputeFixture() },
        charges: { ch_1: chargeFixture() },
      })
    );
    expect(store.audits[0].diff.stripeEventId).toBe('evt_i7_dp');
    expect(store.audits[0].action).toBe('registration.dispute_opened');
  });

  it('rolls back the registration write when the audit write fails inside the transition transaction', async () => {
    const table = {
      registrations: [
        {
          id: 'reg_solo',
          eventId: 'evt_1',
          status: 'CONFIRMED' as RegistrationStatus,
          stripePaymentId: 'pi_solo',
          paidAmountCents: 12000,
        },
      ],
      audits: [] as Array<{
        action: string;
        entityId: string;
        diff: Record<string, unknown>;
      }>,
    };

    function lazyPrismaOp<T>(run: () => T): Promise<T> {
      return {
        then(
          onFulfilled?: ((value: T) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null
        ) {
          return Promise.resolve()
            .then(run)
            .then(onFulfilled ?? undefined, onRejected ?? undefined);
        },
      } as Promise<T>;
    }

    const db = prisma as unknown as {
      registration: {
        findMany: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
      };
      auditLog: {
        create: ReturnType<typeof vi.fn>;
        findMany: ReturnType<typeof vi.fn>;
      };
      $transaction: ReturnType<typeof vi.fn>;
    };

    db.registration.findMany = vi.fn(async () =>
      table.registrations.map((row) => ({ ...row }))
    );
    db.registration.update = vi.fn(
      (args: { where: { id: string }; data: { status: RegistrationStatus } }) =>
        lazyPrismaOp(() => {
          const row = table.registrations.find((item) => item.id === args.where.id);
          if (!row) throw new Error('missing registration');
          row.status = args.data.status;
          return { id: row.id, status: row.status };
        })
    );
    db.auditLog.create = vi.fn(() =>
      lazyPrismaOp(() => {
        throw new Error('audit write failed');
      })
    );
    db.auditLog.findMany = vi.fn(async () => table.audits.map((row) => ({ ...row })));
    db.$transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => {
      const snapshot = {
        registrations: table.registrations.map((row) => ({ ...row })),
        audits: table.audits.map((row) => ({ ...row })),
      };
      try {
        return await operation({
          registration: {
            findUniqueOrThrow: async () => ({ ...table.registrations[0] }),
            update: db.registration.update,
          },
          groupSeat: { findUnique: async () => null },
          auditLog: { create: db.auditLog.create },
        });
      } catch (error) {
        table.registrations = snapshot.registrations;
        table.audits = snapshot.audits;
        throw error;
      }
    });

    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });

    await expect(
      handlePaymentLifecycleEvent({
        event: eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_tx_rollback'),
        store: createPrismaPaymentStateStore(),
        stripe: reader({ charges: { ch_1: full } }),
        idempotencyStore: createMemoryIdempotencyStore(),
      })
    ).rejects.toThrow('audit write failed');

    expect(table.registrations[0]?.status).toBe('CONFIRMED');
    expect(table.audits).toHaveLength(0);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$transaction.mock.calls[0][0]).toBeTypeOf('function');
    expect(db.$transaction.mock.calls[0][1]).toMatchObject({ isolationLevel: 'Serializable' });
  });
});

describe('I8 — #1584 pending-refund reconciliation closes out a reject-and-refund (#1583) refund', () => {
  function pendingRefundFixture(
    overrides: Partial<PendingRefundRecord> = {}
  ): PendingRefundRecord {
    return {
      stripeRefundId: 're_1',
      subjectKind: 'REGISTRATION',
      subjectId: 'reg_solo',
      eventId: 'evt_1',
      status: 'PENDING',
      ...overrides,
    };
  }

  it('resolves a matching PendingRefund to SUCCEEDED on refund.updated, and does NOT touch the LIVE_PAID path (the registration stays CANCELLED, no audit written)', async () => {
    // The registration is already CANCELLED by #1583 -- not in LIVE_PAID --
    // so without the #1584 branch this event would be silently ignored by
    // the existing `live.length === 0 return`. This proves i8 catches it
    // via PendingRefund instead, and proves it's a CLEAN addition: no
    // registration status change, no AuditLog row (that machinery is
    // untouched).
    const cancelledReg: LiveRegistration = {
      id: 'reg_solo',
      eventId: 'evt_1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_solo',
      paidAmountCents: 12000,
    };
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_1' }, 'evt_i8_resolved'),
      [cancelledReg],
      reader({
        charges: { ch_1: chargeFixture() },
        refunds: { re_1: refundFixture({ status: 'succeeded' }) },
      }),
      createMemoryIdempotencyStore(),
      [pendingRefundFixture()]
    );
    const resolved = await store.findPendingRefund('re_1');
    expect(resolved?.status).toBe('SUCCEEDED');
    expect(store.registrations[0].status).toBe('CANCELLED');
    expect(store.audits).toHaveLength(0);
    expect(store.refundActivities).toHaveLength(1);
    expect(store.refundActivities[0].payload).toMatchObject({
      summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
      refundStatus: 'succeeded',
      stripeRefundId: 're_1',
      registrationId: 'reg_solo',
    });
  });

  it('resolves a matching PendingRefund to FAILED (with the failure reason) on refund.failed', async () => {
    const cancelledReg: LiveRegistration = {
      id: 'reg_solo',
      eventId: 'evt_1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_solo',
      paidAmountCents: 12000,
    };
    const { store } = await apply(
      eventFixture('refund.failed', { id: 're_1' }, 'evt_i8_failed'),
      [cancelledReg],
      reader({
        charges: { ch_1: chargeFixture() },
        refunds: {
          re_1: refundFixture({
            status: 'failed',
            failure_reason: 'insufficient_funds',
          }),
        },
      }),
      createMemoryIdempotencyStore(),
      [pendingRefundFixture()]
    );
    const resolved = await store.findPendingRefund('re_1');
    expect(resolved?.status).toBe('FAILED');
    expect(resolved?.lastError).toBe('insufficient_funds');
    expect(store.refundActivities).toHaveLength(1);
    expect(store.refundActivities[0].payload).toMatchObject({
      refundStatus: 'failed',
      stripeRefundId: 're_1',
      refundFailureReason: 'insufficient_funds',
    });
  });

  it('is a clean no-op redelivery once already resolved -- does not re-fire or flip status back', async () => {
    const cancelledReg: LiveRegistration = {
      id: 'reg_solo',
      eventId: 'evt_1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_solo',
      paidAmountCents: 12000,
    };
    // Deliver the SAME resolving event twice (different Stripe event ids --
    // Stripe does not guarantee it will reuse the same event id for a
    // logically-repeated notification, so this deliberately does not rely
    // on the outer withIdempotency(event.id) layer to prove the point).
    const store = createMemoryPaymentStateStore([cancelledReg], [
      pendingRefundFixture(),
    ]);
    const innerResolve = store.resolvePendingRefund.bind(store);
    store.resolvePendingRefund = async (input) => {
      const row = store.pendingRefunds.find(
        (item) => item.stripeRefundId === input.stripeRefundId
      );
      if (row) row.status = 'PENDING';
      return innerResolve(input);
    };
    const stripeReader = reader({
      charges: { ch_1: chargeFixture() },
      refunds: { re_1: refundFixture({ status: 'succeeded' }) },
    });
    await handlePaymentLifecycleEvent({
      event: eventFixture('refund.updated', { id: 're_1' }, 'evt_first'),
      store,
      stripe: stripeReader,
      idempotencyStore: createMemoryIdempotencyStore(),
    });
    await handlePaymentLifecycleEvent({
      event: eventFixture('refund.updated', { id: 're_1' }, 'evt_second'),
      store,
      stripe: stripeReader,
      idempotencyStore: createMemoryIdempotencyStore(),
    });
    await handlePaymentLifecycleEvent({
      event: eventFixture('refund.failed', { id: 're_1' }, 'evt_conflict'),
      store,
      stripe: reader({
        charges: { ch_1: chargeFixture() },
        refunds: {
          re_1: refundFixture({
            status: 'failed',
            failure_reason: 'stolen_card',
          }),
        },
      }),
      idempotencyStore: createMemoryIdempotencyStore(),
    });
    const resolved = await store.findPendingRefund('re_1');
    expect(resolved?.status).toBe('SUCCEEDED');
    expect(resolved?.status).not.toBe('FAILED');
    // The terminal feed activity is written exactly once; neither delivery
    // touches the registration/AuditLog transition machinery.
    expect(store.registrations[0].status).toBe('CANCELLED');
    expect(store.audits).toHaveLength(0);
    expect(store.refundActivities).toHaveLength(1);
  });

  it('uses the existing group-order activity identity and terminalizes the group feed row', async () => {
    const { store } = await apply(
      eventFixture('refund.updated', { id: 're_1' }, 'evt_i8_group'),
      [],
      reader({
        charges: { ch_1: chargeFixture() },
        refunds: { re_1: refundFixture({ status: 'succeeded' }) },
      }),
      createMemoryIdempotencyStore(),
      [
        pendingRefundFixture({
          subjectKind: 'GROUP_ORDER',
          subjectId: 'order_1',
        }),
      ]
    );

    expect(store.refundActivities).toHaveLength(1);
    const name = 'registration.captured_payment_rejected';
    const idempotencyKey = `${name}:group:order_1`;
    expect(store.refundActivities[0].id).toBe(
      'act_03adae6f1515c0ea3ef9e3a767acfd9e'
    );
    expect(store.refundActivities[0].id).toBe(
      activityRowId('evt_1', name, idempotencyKey)
    );
    expect(store.refundActivities[0].id).not.toBe(
      activityRowId('evt_1', name, `${idempotencyKey}:terminal`)
    );
    expect(store.refundActivities[0].payload).toMatchObject({
      summary: 'Captured payment not confirmed: group order is CANCELLED (refunded)',
      subjectKind: 'group_order',
      subjectId: 'order_1',
      idempotencyKey,
      refundStatus: 'succeeded',
    });
  });

  it('updates the existing feed payload in the same guarded transaction as terminal status', async () => {
    const existingPayload = {
      summary:
        'Captured payment not confirmed: registration is CANCELLED (refund pending)',
      reason: 'already_cancelled',
      refundStatus: 'pending',
    };
    const tx = {
      pendingRefund: {
        findUnique: vi.fn(async () => pendingRefundFixture()),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      domainEvent: {
        findUnique: vi.fn(async () => ({ payload: existingPayload })),
        update: vi.fn(async () => ({ id: 'activity_1' })),
        createMany: vi.fn(),
      },
    };
    const db = prisma as unknown as {
      $transaction: {
        mockImplementationOnce(
          implementation: (
            callback: (client: typeof tx) => Promise<unknown>
          ) => Promise<unknown>
        ): void;
      };
    };
    db.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
    );

    const resolved = await createPrismaPaymentStateStore().resolvePendingRefund({
      stripeRefundId: 're_1',
      status: 'SUCCEEDED',
    });

    expect(resolved).toBe(true);
    expect(tx.pendingRefund.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeRefundId: 're_1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'SUCCEEDED', lastError: null }),
      })
    );
    expect(tx.domainEvent.update).toHaveBeenCalledWith({
      where: { id: expect.stringMatching(/^act_/) },
      data: {
        payload: expect.objectContaining({
          reason: 'already_cancelled',
          refundStatus: 'succeeded',
          stripeRefundId: 're_1',
        }),
      },
    });
    expect(tx.domainEvent.createMany).not.toHaveBeenCalled();
  });

  it('creates a terminal feed row when the initial fail-soft activity write is absent', async () => {
    const tx = {
      pendingRefund: {
        findUnique: vi.fn(async () =>
          pendingRefundFixture({
            subjectKind: 'GROUP_ORDER',
            subjectId: 'order_1',
          })
        ),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      domainEvent: {
        findUnique: vi.fn(async () => null),
        update: vi.fn(),
        createMany: vi.fn(async () => ({ count: 1 })),
      },
    };
    const db = prisma as unknown as {
      $transaction: {
        mockImplementationOnce(
          implementation: (
            callback: (client: typeof tx) => Promise<unknown>
          ) => Promise<unknown>
        ): void;
      };
    };
    db.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
    );

    const resolved = await createPrismaPaymentStateStore().resolvePendingRefund({
      stripeRefundId: 're_1',
      status: 'FAILED',
      lastError: 'insufficient_funds',
    });

    expect(resolved).toBe(true);
    expect(tx.domainEvent.createMany).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: expect.stringMatching(/^act_/),
        eventId: 'evt_1',
        name: 'registration.captured_payment_rejected',
        actorType: 'SYSTEM',
        payload: expect.objectContaining({
          subjectKind: 'group_order',
          subjectId: 'order_1',
          refundStatus: 'failed',
          refundFailureReason: 'insufficient_funds',
        }),
      }),
      skipDuplicates: true,
    });
    expect(tx.domainEvent.update).not.toHaveBeenCalled();
  });

  it('does not write activity when another delivery wins the guarded transition', async () => {
    const tx = {
      pendingRefund: {
        findUnique: vi.fn(async () => pendingRefundFixture()),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      domainEvent: {
        findUnique: vi.fn(),
        update: vi.fn(),
        createMany: vi.fn(),
      },
    };
    const db = prisma as unknown as {
      $transaction: {
        mockImplementationOnce(
          implementation: (
            callback: (client: typeof tx) => Promise<unknown>
          ) => Promise<unknown>
        ): void;
      };
    };
    db.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
    );

    await expect(
      createPrismaPaymentStateStore().resolvePendingRefund({
        stripeRefundId: 're_1',
        status: 'SUCCEEDED',
      })
    ).resolves.toBe(false);
    expect(tx.domainEvent.findUnique).not.toHaveBeenCalled();
    expect(tx.domainEvent.update).not.toHaveBeenCalled();
    expect(tx.domainEvent.createMany).not.toHaveBeenCalled();
  });

  it('does not disturb an UNRELATED external refund on a LIVE_PAID registration -- I1-I7 still run when no PendingRefund matches', async () => {
    // No PendingRefund row for 're_1' at all -- this must fall straight
    // through to the pre-existing external-refund path untouched.
    const full = chargeFixture({
      amount_refunded: 12000,
      refunded: true,
      refunds: { data: [refundFixture()] },
    });
    const { store, result } = await apply(
      eventFixture('charge.refunded', { id: 'ch_1' }, 'evt_i8_unrelated'),
      [soloReg()],
      reader({ charges: { ch_1: full } })
    );
    expect(result.transitions).toHaveLength(1);
    expect(result.transitions[0]?.to).toBe('CANCELLED');
    expect(store.registrations[0].status).toBe('CANCELLED');
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]?.action).toBe('registration.external_refund');
  });
});
