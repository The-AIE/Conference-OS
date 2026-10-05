/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  transaction: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationCount: vi.fn(),
  registrationUpdate: vi.fn(),
  registrationUpdateMany: vi.fn(),
  groupOrderFindUnique: vi.fn(),
  groupOrderUpdate: vi.fn(),
  refundsCreate: vi.fn(),
  refundsRetrieve: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
  retryFailedSlackRegistrationConfirmation: vi.fn(),
  notifyDiscordRegistrationConfirmed: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
  recordActivity: vi.fn(),
  pendingRefundUpsert: vi.fn(),
  pendingRefundFindUnique: vi.fn(),
  pendingRefundUpdateMany: vi.fn(),
  domainEventFindUnique: vi.fn(),
  domainEventUpdate: vi.fn(),
  domainEventCreateMany: vi.fn(),
  domainEventCreate: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction,
    registration: {
      updateMany: mocks.registrationUpdateMany,
    },
    // #1584: persistPendingRefund upserts here whenever a refund doesn't
    // resolve to 'succeeded' synchronously.
    pendingRefund: {
      upsert: mocks.pendingRefundUpsert,
      findUnique: mocks.pendingRefundFindUnique,
      updateMany: mocks.pendingRefundUpdateMany,
    },
    domainEvent: {
      findUnique: mocks.domainEventFindUnique,
      update: mocks.domainEventUpdate,
      createMany: mocks.domainEventCreateMany,
      create: mocks.domainEventCreate,
    },
  },
}));

vi.mock('@/lib/stripe', () => ({
  stripe: {
    webhooks: { constructEvent: mocks.constructEvent },
    refunds: { create: mocks.refundsCreate, retrieve: mocks.refundsRetrieve },
  },
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlackRegistrationConfirmed,
  retryFailedSlackRegistrationConfirmation:
    mocks.retryFailedSlackRegistrationConfirmation,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: mocks.notifyDiscordRegistrationConfirmed,
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation:
    mocks.retryFailedDiscordRegistrationConfirmation,
}));
vi.mock('@/lib/activity-write-server', async (importOriginal) => {
  const actual = await importOriginal<
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- Vitest's documented partial-mock type pattern requires a module import type here.
    typeof import('@/lib/activity-write-server')
  >();
  return {
    ...actual,
    recordActivity: async (
      input: Parameters<(typeof actual)['recordActivity']>[0],
      db?: Parameters<(typeof actual)['recordActivity']>[1]
    ) => {
      mocks.recordActivity(input);
      return actual.recordActivity(input, db);
    },
  };
});

import { POST } from '@/app/api/webhooks/stripe/route';

const originalWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

type MemoryRow = Record<string, unknown>;

const durableActivities: MemoryRow[] = [];
const pendingRefundRows: MemoryRow[] = [];

function isPlainObject(value: unknown): value is MemoryRow {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function matchesWhere(row: MemoryRow, where: unknown): boolean {
  if (!isPlainObject(where)) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (key === 'OR' && Array.isArray(expected)) {
      if (!expected.some((part) => matchesWhere(row, part))) return false;
      continue;
    }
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
      if ('gt' in expected) {
        const bound =
          expected.gt instanceof Date ? expected.gt.getTime() : Number(expected.gt);
        const value = actual instanceof Date ? actual.getTime() : Number(actual);
        if (!(value > bound)) return false;
        continue;
      }
    }
    if (actual !== expected) return false;
  }
  return true;
}

function createInventoryMemory(seed: { registrations: MemoryRow[] }) {
  const registrations = seed.registrations.map((row) => ({ ...row }));
  let serialChain = Promise.resolve();

  function liveClient(countSource?: MemoryRow[]) {
    const sourceForCount = countSource ?? registrations;
    return {
      registration: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const row = registrations.find((item) => item.id === where.id);
          return row ? { ...row } : null;
        },
        count: async ({ where }: { where: unknown }) =>
          sourceForCount.filter((row) => matchesWhere(row, where)).length,
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: MemoryRow;
        }) => {
          const row = registrations.find((item) => item.id === where.id);
          if (!row) throw new Error(`registration ${where.id} not found`);
          Object.assign(row, data);
          return { ...row };
        },
        updateMany: async ({ where, data }: { where: unknown; data: MemoryRow }) => {
          let count = 0;
          for (const row of registrations) {
            if (matchesWhere(row, where)) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        },
      },
      groupOrder: {
        findUnique: mocks.groupOrderFindUnique,
        update: mocks.groupOrderUpdate,
      },
      pendingRefund: {
        findUnique: mocks.pendingRefundFindUnique,
        updateMany: mocks.pendingRefundUpdateMany,
      },
      domainEvent: {
        findUnique: mocks.domainEventFindUnique,
        update: mocks.domainEventUpdate,
        createMany: mocks.domainEventCreateMany,
        create: mocks.domainEventCreate,
      },
    };
  }

  async function transaction(
    operation: (tx: ReturnType<typeof liveClient>) => Promise<unknown>,
    options?: { isolationLevel?: string }
  ) {
    if (options?.isolationLevel === 'Serializable') {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const previous = serialChain;
      serialChain = previous.then(
        () => gate,
        () => gate
      );
      await previous.catch(() => undefined);
      try {
        return await operation(liveClient());
      } finally {
        release();
      }
    }
    const snapshot = registrations.map((row) => ({ ...row }));
    await Promise.resolve();
    return operation(liveClient(snapshot));
  }

  return { registrations, transaction };
}

beforeEach(() => {
  vi.clearAllMocks();
  durableActivities.length = 0;
  pendingRefundRows.length = 0;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_inventory';
  // Default: refunds succeed. #1569 reject paths refund the captured payment;
  // tests that assert pending/failed outcomes override this per case. Stripe's
  // Refund carries a lifecycle `status` the handler must read (Codex #1583).
  mocks.refundsCreate.mockResolvedValue({ id: 're_test_1', status: 'succeeded' });
  // #1584 round-2: closeOutIfAlreadyResolved re-checks a 'pending' outcome
  // immediately. Default to "still pending, nothing changed" so existing
  // tests reflect realistic no-op behavior; the dedicated race tests below
  // override this per-case to prove the fix actually closes the race.
  mocks.refundsRetrieve.mockResolvedValue({ status: 'pending' });
  mocks.pendingRefundFindUnique.mockImplementation(async (query: { where?: { stripeRefundId?: string } }) => {
    const id = query?.where?.stripeRefundId;
    const row = pendingRefundRows.find((item) => item.stripeRefundId === id);
    return row ? { ...row } : null;
  });
  mocks.pendingRefundUpdateMany.mockImplementation(async ({
    where,
    data,
  }: {
    where: MemoryRow;
    data: MemoryRow;
  }) => {
    let count = 0;
    for (const row of pendingRefundRows) {
      if (matchesWhere(row, where)) {
        Object.assign(row, data);
        count += 1;
      }
    }
    return { count };
  });
  mocks.pendingRefundUpsert.mockImplementation(async ({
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
  });
  mocks.domainEventFindUnique.mockResolvedValue(null);
  mocks.domainEventUpdate.mockResolvedValue({ id: 'activity-1' });
  mocks.domainEventCreateMany.mockResolvedValue({ count: 1 });
  mocks.domainEventCreate.mockImplementation(async ({ data }: { data: MemoryRow }) => {
    const row = { id: data.id ?? `act_${durableActivities.length + 1}`, ...data };
    durableActivities.push(row);
    return { id: row.id };
  });
  mocks.transaction.mockImplementation(
    async (operation: (tx: unknown) => Promise<unknown>) =>
      operation({
        registration: {
          findUnique: mocks.registrationFindUnique,
          count: mocks.registrationCount,
          update: mocks.registrationUpdate,
          updateMany: mocks.registrationUpdateMany,
        },
        groupOrder: {
          findUnique: mocks.groupOrderFindUnique,
          update: mocks.groupOrderUpdate,
        },
        pendingRefund: {
          findUnique: mocks.pendingRefundFindUnique,
          updateMany: mocks.pendingRefundUpdateMany,
        },
        domainEvent: {
          findUnique: mocks.domainEventFindUnique,
          update: mocks.domainEventUpdate,
          createMany: mocks.domainEventCreateMany,
          create: mocks.domainEventCreate,
        },
      })
  );
});

afterEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = originalWebhookSecret;
});

function webhookRequest() {
  return new NextRequest('http://localhost:3000/api/webhooks/stripe', {
    method: 'POST',
    body: '{}',
    headers: { 'stripe-signature': 'test-signature' },
  });
}

/** A webhook POST with NO stripe-signature header (unsigned request). */
function unsignedWebhookRequest() {
  return new NextRequest('http://localhost:3000/api/webhooks/stripe', {
    method: 'POST',
    body: '{}',
  });
}

function completedEvent() {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        payment_status: 'paid',
        amount_total: 12000,
        payment_intent: 'pi_test_1',
        metadata: {
          registrationId: 'registration-1',
          eventId: 'event-1',
        },
      },
    },
  };
}

function completedGroupEvent() {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_group_1',
        payment_status: 'paid',
        amount_total: 24000,
        payment_intent: 'pi_group_1',
        metadata: {
          groupOrderId: 'group-order-1',
          eventId: 'event-1',
        },
      },
    },
  };
}

function pendingGroupOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'group-order-1',
    eventId: 'event-1',
    quantity: 2,
    status: 'PENDING',
    paymentStatus: 'PENDING',
    stripePaymentId: null,
    stripeCheckoutSessionId: 'cs_group_1',
    event: { totalCapacity: 10 },
    seats: [
      {
        registration: {
          id: 'registration-1',
          status: 'PENDING',
          ticketTypeId: 'ticket-1',
          inventoryExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
          ticketType: { name: 'General', quantity: 10 },
        },
      },
      {
        registration: {
          id: 'registration-2',
          status: 'PENDING',
          ticketTypeId: 'ticket-1',
          inventoryExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
          ticketType: { name: 'General', quantity: 10 },
        },
      },
    ],
    ...overrides,
  };
}

function pendingRegistration(
  overrides: Record<string, unknown> = {}
) {
  return {
    id: 'registration-1',
    eventId: 'event-1',
    status: 'PENDING',
    stripePaymentId: null,
    paidAmountCents: null,
    stripeCheckoutSessionId: 'cs_test_1',
    ticketTypeId: 'ticket-1',
    createdAt: new Date(),
    inventoryExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
    ticketType: { quantity: 1 },
    event: { totalCapacity: 1 },
    ...overrides,
  };
}

describe('Stripe inventory webhook', () => {
  it('confirms a paid registration once and accepts an exact duplicate', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique
      .mockResolvedValueOnce(pendingRegistration())
      .mockResolvedValueOnce({
        ...pendingRegistration(),
        status: 'CONFIRMED',
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      });
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CONFIRMED',
    });

    const first = await POST(webhookRequest());
    const duplicate = await POST(webhookRequest());

    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: {
        status: 'CONFIRMED',
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
        stripeCheckoutSessionId: 'cs_test_1',
        inventoryExpiresAt: null,
      },
    });
    expect(mocks.notifySlackRegistrationConfirmed).toHaveBeenCalledTimes(1);
    expect(mocks.notifySlackRegistrationConfirmed).toHaveBeenCalledWith({
      eventId: 'event-1',
      sourceKey: 'registration:registration-1',
    });
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).toHaveBeenCalledTimes(1);
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).toHaveBeenCalledWith({
      eventId: 'event-1',
      sourceKey: 'registration:registration-1',
    });
  });

  it('backfills the paid amount on an exact confirmed-session replay', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue({
      ...pendingRegistration(),
      status: 'CONFIRMED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: null,
    });
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CONFIRMED',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: { paidAmountCents: 12000 },
    });
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).toHaveBeenCalledWith({
      eventId: 'event-1',
      sourceKey: 'registration:registration-1',
    });
  });

  it('notifies once when a group order becomes paid and not on replay', async () => {
    mocks.constructEvent.mockReturnValue(completedGroupEvent());
    mocks.groupOrderFindUnique
      .mockResolvedValueOnce(pendingGroupOrder())
      .mockResolvedValueOnce(
        pendingGroupOrder({
          status: 'ACTIVE',
          paymentStatus: 'PAID',
          stripePaymentId: 'pi_group_1',
        })
      );
    mocks.registrationUpdate.mockResolvedValue({});
    mocks.groupOrderUpdate.mockResolvedValue(
      pendingGroupOrder({
        status: 'ACTIVE',
        paymentStatus: 'PAID',
        stripePaymentId: 'pi_group_1',
      })
    );

    const first = await POST(webhookRequest());
    const duplicate = await POST(webhookRequest());

    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(mocks.groupOrderUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.notifySlackRegistrationConfirmed).toHaveBeenCalledTimes(1);
    expect(mocks.notifySlackRegistrationConfirmed).toHaveBeenCalledWith({
      eventId: 'event-1',
      sourceKey: 'group-order:group-order-1',
      registrationCount: 2,
    });
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).toHaveBeenCalledTimes(1);
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).toHaveBeenCalledWith({
      eventId: 'event-1',
      sourceKey: 'group-order:group-order-1',
      registrationCount: 2,
    });
  });

  it('rejects a paid session without a trustworthy total amount', async () => {
    mocks.constructEvent.mockReturnValue({
      ...completedEvent(),
      data: {
        object: {
          ...completedEvent().data.object,
          amount_total: null,
        },
      },
    });
    mocks.registrationFindUnique.mockResolvedValue(pendingRegistration());

    const response = await POST(webhookRequest());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toMatchObject({ code: 'ERR_API_004' });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });

  it('releases only the registration linked to an expired session', async () => {
    mocks.constructEvent.mockReturnValue({
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired',
          metadata: { registrationId: 'registration-1' },
        },
      },
    });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'registration-1',
        status: 'PENDING',
        OR: [
          { stripeCheckoutSessionId: 'cs_expired' },
          { stripeCheckoutSessionId: null },
        ],
      },
      data: { status: 'CANCELLED' },
    });
  });

  it('does not revive a cancelled registration after a late payment event', async () => {
    // #1464 round-2: a CANCELLED registration must never be revived to
    // CONFIRMED by a late payment, but it also must not 500-loop Stripe's
    // retries with the charge unrecorded — it records the payment ids and
    // returns 200 without setting `status` (it stays CANCELLED).
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue({
      ...pendingRegistration(),
      status: 'CANCELLED',
    });
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
  });

  it('does not oversell when a paid webhook arrives after inventory was reassigned', async () => {
    const expired = new Date(Date.now() - 1_000);
    const mem = createInventoryMemory({
      registrations: [
        pendingRegistration({
          id: 'registration-1',
          stripeCheckoutSessionId: 'cs_a',
          inventoryExpiresAt: expired,
        }),
        pendingRegistration({
          id: 'registration-2',
          stripeCheckoutSessionId: 'cs_b',
          inventoryExpiresAt: expired,
        }),
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent
      .mockReturnValueOnce({
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_a',
            payment_status: 'paid',
            amount_total: 12000,
            payment_intent: 'pi_a',
            metadata: { registrationId: 'registration-1', eventId: 'event-1' },
          },
        },
      })
      .mockReturnValueOnce({
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_b',
            payment_status: 'paid',
            amount_total: 12000,
            payment_intent: 'pi_b',
            metadata: { registrationId: 'registration-2', eventId: 'event-1' },
          },
        },
      });

    const [first, second] = await Promise.all([
      POST(webhookRequest()),
      POST(webhookRequest()),
    ]);

    const confirmed = mem.registrations.filter(
      (row) => row.status === 'CONFIRMED'
    );
    expect(confirmed).toHaveLength(1);
    expect([first.status, second.status].sort()).toEqual([200, 500]);
    expect(
      mem.registrations.filter((row) => row.status === 'PENDING')
    ).toHaveLength(1);
  });

  it('confirms a delayed payment when serialized capacity is still available', async () => {
    const mem = createInventoryMemory({
      registrations: [
        pendingRegistration({
          inventoryExpiresAt: new Date(Date.now() - 1_000),
        }),
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CONFIRMED');
    expect(mem.registrations[0]?.paidAmountCents).toBe(12000);
    expect(mem.registrations[0]?.stripePaymentId).toBe('pi_test_1');
    expect(mem.registrations[0]?.inventoryExpiresAt).toBeNull();
  });
});

describe('Stripe webhook demoMode backstop (#1464)', () => {
  it('rejects a PENDING registration on a demoMode event as CANCELLED and keeps payment ids', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({
        event: { totalCapacity: 1, demoMode: true },
      })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: {
        status: 'CANCELLED',
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    expect(mocks.notifyDiscordRegistrationConfirmed).not.toHaveBeenCalled();
    expect(
      mocks.retryFailedSlackRegistrationConfirmation
    ).not.toHaveBeenCalled();
    expect(
      mocks.retryFailedDiscordRegistrationConfirmation
    ).not.toHaveBeenCalled();
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        fields: expect.objectContaining({ reason: 'demo_mode', refundStatus: 'succeeded' }),
      })
    );
    // #1569 (Codex #1574): the captured charge must be refunded, not just
    // cancelled — keyed on the stable registration id so retries never double.
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_test_1' },
      { idempotencyKey: 'conference-os-refund-registration-registration-1' }
    );
  });

  it('does not demote a CONFIRMED registration when the event is in demoMode', async () => {
    const mem = createInventoryMemory({
      registrations: [
        {
          ...pendingRegistration({
            event: { totalCapacity: 1, demoMode: true },
          }),
          status: 'CONFIRMED',
          stripePaymentId: 'pi_test_1',
          paidAmountCents: 12000,
        },
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CONFIRMED');
    expect(mem.registrations[0]?.stripePaymentId).toBe('pi_test_1');
    expect(mem.registrations[0]?.paidAmountCents).toBe(12000);
  });

  it('records payment ids on an already-CANCELLED demoMode registration instead of 500', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({
        status: 'CANCELLED',
        event: { totalCapacity: 1, demoMode: true },
      })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        fields: expect.objectContaining({ reason: 'already_cancelled' }),
      })
    );
  });

  it('records payment ids on an already-CANCELLED registration even after demoMode has been toggled back OFF (round-2 review regression)', async () => {
    // A demo-mode sweep cancelled this registration earlier. If the admin
    // then flips demoMode back off before the delayed `completed` webhook for
    // that same session arrives, the backstop must still catch it — gating
    // on the event's CURRENT demoMode would let this fall through to the
    // pre-existing `status !== 'PENDING'` throw and 500-loop Stripe forever
    // with the charge never recorded.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({
        status: 'CANCELLED',
        event: { totalCapacity: 1, demoMode: false },
      })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
  });

  it('reports a non-demo CANCELLED registration under a cause-neutral activity name, not falsely as demo_mode (round-3 review regression)', async () => {
    // An ordinary, non-demo cancellation (e.g. a normal session expiry) whose
    // payment arrives late must never be misclassified as a demo-mode reject
    // in the audit trail — reconciliation depends on `reason` being accurate.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({
        status: 'CANCELLED',
        event: { totalCapacity: 1, demoMode: false },
      })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        fields: expect.objectContaining({ reason: 'already_cancelled' }),
      })
    );
    const calledNames = mocks.recordActivity.mock.calls.map(
      (call) => (call[0] as { name?: string }).name
    );
    expect(calledNames).not.toContain('registration.demo_mode_payment_rejected');
  });

  it('records a durable REFUND-FAILED reconciliation signal and acks when the refund throws', async () => {
    // Codex #1583: returning non-2xx to "retry" the refund is wrong — Stripe
    // redelivers against the SAME idempotency key and can replay the cached
    // failure, and there is no in-app signal. Instead: ack (200), and record a
    // durable failed-refund audit row (code CAPTURED_PAYMENT_REFUND_FAILED,
    // refundStatus 'failed') so an operator can reconcile.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockRejectedValue(new Error('stripe unavailable'));

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    const stored = durableActivities.find(
      (row) => row.name === 'registration.captured_payment_rejected'
    );
    expect(stored).toBeDefined();
    expect(stored?.eventId).toBe('event-1');
    const payload = stored?.payload as MemoryRow | undefined;
    expect(payload?.refundStatus).toBe('failed');
    expect(payload?.code).toBe('ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED');
    expect(String(payload?.summary ?? '')).toContain('REFUND FAILED');
  });

  it('treats a Stripe-rejected (status: failed) refund as failed, not refunded', async () => {
    // A resolved Refund can carry status 'failed'/'canceled' — the money did
    // NOT come back. The handler must not record a false "(refunded)" row.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_x', status: 'failed' });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.stringContaining('REFUND FAILED'),
        fields: expect.objectContaining({
          refundStatus: 'failed',
          code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        }),
      })
    );
  });

  it('records a pending refund honestly, never as a confirmed "refunded"', async () => {
    // Codex #1583 finding 1: a created refund can be `pending` (e.g. insufficient
    // balance). The audit must say "refund pending", not falsely claim refunded.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_p', status: 'pending' });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    const activity = mocks.recordActivity.mock.calls[0]?.[0] as {
      summary?: string;
      fields?: { refundStatus?: string };
    };
    expect(activity?.fields?.refundStatus).toBe('pending');
    expect(activity?.summary).toContain('refund pending');
    expect(activity?.summary).not.toContain('(refunded)');
  });

  it('#1584: persists a PendingRefund tracking row when the refund is pending', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_p', status: 'pending' });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeRefundId: 're_p' },
        create: expect.objectContaining({
          stripeRefundId: 're_p',
          paymentIntentId: 'pi_test_1',
          subjectKind: 'REGISTRATION',
          subjectId: 'registration-1',
          eventId: 'event-1',
          status: 'PENDING',
        }),
        update: {},
      })
    );
  });

  it('#1584: persists a FAILED PendingRefund row (with the failure reason) when Stripe rejects the refund', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({
      id: 're_f',
      status: 'failed',
      failure_reason: 'insufficient_funds',
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeRefundId: 're_f' },
        create: expect.objectContaining({
          stripeRefundId: 're_f',
          status: 'FAILED',
          lastError: 'insufficient_funds',
        }),
      })
    );
  });

  it('#1584: does NOT persist a PendingRefund row when the refund succeeds immediately -- nothing to reconcile', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    // beforeEach's default: refundsCreate resolves { status: 'succeeded' }.

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpsert).not.toHaveBeenCalled();
  });

  it('#1584 round-2 finding: immediately closes out a PendingRefund row if the refund has ALREADY resolved to succeeded by the time this request finishes (Stripe does not guarantee webhook ordering)', async () => {
    // Concrete race the review demonstrated: a refund.updated webhook for
    // this SAME refund could be delivered and processed before this
    // handler's own PendingRefund insert lands -- that delivery would find
    // no row yet and silently do nothing (the registration is already
    // CANCELLED). Without a re-check, the row would stay stuck PENDING
    // until the 48h sweep. closeOutIfAlreadyResolved narrows that window
    // by re-fetching the refund's CURRENT status right after the insert.
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_race', status: 'pending' });
    // The re-check sees it has ALREADY resolved by the time we look again.
    mocks.refundsRetrieve.mockResolvedValue({ id: 're_race', status: 'succeeded' });
    mocks.pendingRefundFindUnique.mockResolvedValue({
      stripeRefundId: 're_race',
      subjectKind: 'REGISTRATION',
      subjectId: 'registration-1',
      eventId: 'event-1',
      status: 'PENDING',
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ stripeRefundId: 're_race', status: 'PENDING' }),
      })
    );
    expect(mocks.refundsRetrieve).toHaveBeenCalledWith('re_race');
    expect(mocks.pendingRefundUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeRefundId: 're_race', status: 'PENDING' },
        data: expect.objectContaining({ status: 'SUCCEEDED' }),
      })
    );
    expect(mocks.domainEventCreateMany).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        payload: expect.objectContaining({ refundStatus: 'succeeded' }),
      }),
      skipDuplicates: true,
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({ refundStatus: 'succeeded' }),
      })
    );
  });

  it('#1584 round-2 finding: immediately closes out a PendingRefund row as FAILED if it has already resolved that way (with the failure reason)', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_race2', status: 'pending' });
    mocks.refundsRetrieve.mockResolvedValue({
      id: 're_race2',
      status: 'failed',
      failure_reason: 'expired_or_canceled_card',
    });
    mocks.pendingRefundFindUnique.mockResolvedValue({
      stripeRefundId: 're_race2',
      subjectKind: 'REGISTRATION',
      subjectId: 'registration-1',
      eventId: 'event-1',
      status: 'PENDING',
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeRefundId: 're_race2', status: 'PENDING' },
        data: expect.objectContaining({
          status: 'FAILED',
          lastError: 'expired_or_canceled_card',
        }),
      })
    );
    expect(mocks.domainEventCreateMany).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        payload: expect.objectContaining({
          refundStatus: 'failed',
          refundFailureReason: 'expired_or_canceled_card',
        }),
      }),
      skipDuplicates: true,
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({ refundStatus: 'failed' }),
      })
    );
  });

  it('#1584 round-2 finding: retries a transient PendingRefund upsert failure instead of silently losing the reconciliation record', async () => {
    mocks.constructEvent.mockReturnValue(completedEvent());
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ event: { totalCapacity: 1, demoMode: true } })
    );
    mocks.registrationUpdate.mockResolvedValue({
      id: 'registration-1',
      eventId: 'event-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    mocks.refundsCreate.mockResolvedValue({ id: 're_flaky', status: 'pending' });
    const persist = mocks.pendingRefundUpsert.getMockImplementation();
    let upsertAttempts = 0;
    mocks.pendingRefundUpsert.mockImplementation(async (args) => {
      upsertAttempts += 1;
      if (upsertAttempts === 1) {
        throw new Error('transient write failure');
      }
      if (!persist) throw new Error('missing pendingRefund upsert implementation');
      return persist(args);
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.pendingRefundUpsert).toHaveBeenCalledTimes(2);
    expect(pendingRefundRows).toEqual([
      expect.objectContaining({
        stripeRefundId: 're_flaky',
        paymentIntentId: 'pi_test_1',
        subjectKind: 'REGISTRATION',
        subjectId: 'registration-1',
        eventId: 'event-1',
        status: 'PENDING',
      }),
    ]);
  });

  it('refunds and cancels a PENDING group order paid on a demoMode event', async () => {
    // #1569 group twin: a pre-toggle group Checkout URL paid after demo mode
    // turned on must be cancelled (order + its seats) AND refunded.
    mocks.constructEvent.mockReturnValue(completedGroupEvent());
    mocks.groupOrderFindUnique.mockResolvedValue(
      pendingGroupOrder({ event: { totalCapacity: 10, demoMode: true } })
    );
    mocks.groupOrderUpdate.mockResolvedValue({
      id: 'group-order-1',
      eventId: 'event-1',
      quantity: 2,
      status: 'CANCELLED',
      stripePaymentId: 'pi_group_1',
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    // The order is explicitly CANCELLED with the captured payment id recorded
    // (Codex #1583 test-integrity: assert the real write, not just the absence
    // of a PAID write — this fails if the order update is omitted entirely).
    expect(mocks.groupOrderUpdate).toHaveBeenCalledWith({
      where: { id: 'group-order-1' },
      data: { status: 'CANCELLED', stripePaymentId: 'pi_group_1' },
    });
    // Never flip the order to PAID/ACTIVE on a demo event.
    const paidUpdates = mocks.groupOrderUpdate.mock.calls.filter(
      (call) =>
        (call[0] as { data?: { paymentStatus?: string } } | undefined)?.data
          ?.paymentStatus === 'PAID'
    );
    expect(paidUpdates).toHaveLength(0);
    // The order's still-PENDING seats are cancelled, scoped to this order only.
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { groupSeat: { groupOrderId: 'group-order-1' }, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_group_1' },
      { idempotencyKey: 'conference-os-refund-group-order-group-order-1' }
    );
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        fields: expect.objectContaining({ reason: 'demo_mode', refundStatus: 'succeeded' }),
      })
    );
  });

  it('refunds a late payment for an already-CANCELLED group order instead of 500-looping', async () => {
    // A group order swept to CANCELLED when demo mode turned on must not be
    // resurrected to PAID by a delayed webhook, must not 500-loop Stripe, and
    // must refund the captured charge — even after demo mode is toggled OFF.
    mocks.constructEvent.mockReturnValue(completedGroupEvent());
    mocks.groupOrderFindUnique.mockResolvedValue(
      pendingGroupOrder({
        status: 'CANCELLED',
        event: { totalCapacity: 10, demoMode: false },
      })
    );
    mocks.groupOrderUpdate.mockResolvedValue({
      id: 'group-order-1',
      eventId: 'event-1',
      quantity: 2,
      status: 'CANCELLED',
      stripePaymentId: 'pi_group_1',
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.groupOrderUpdate).toHaveBeenCalledWith({
      where: { id: 'group-order-1' },
      data: { stripePaymentId: 'pi_group_1' },
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_group_1' },
      { idempotencyKey: 'conference-os-refund-group-order-group-order-1' }
    );
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'registration.captured_payment_rejected',
        fields: expect.objectContaining({ reason: 'already_cancelled' }),
      })
    );
  });
});

// #1329 (Batch D, §8): negative signature tests for the Stripe webhook route.
// Template: tests/unit/resend-webhook-route.test.ts. Every case is NON-VACUOUS —
// each asserts BOTH the reject status AND that the route never reached
// signature construction / payment mutation. If signature verification were
// bypassed (e.g. the `!signature` / missing-secret guards deleted, or
// constructEvent's throw ignored), the route would proceed to
// `constructEvent`/`confirmPaidRegistration` and the "not called" assertions
// would fail, turning the test red.
describe('Stripe webhook signature rejection (#1329)', () => {
  it('rejects a request with a MISSING stripe-signature header (ERR_PAY_006, 401)', async () => {
    const response = await POST(unsignedWebhookRequest());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: 'ERR_PAY_006',
    });
    // Non-vacuous: the route must reject before verifying or processing.
    expect(mocks.constructEvent).not.toHaveBeenCalled();
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });

  it('rejects an INVALID signature when constructEvent throws (ERR_PAY_003, 401)', async () => {
    // Stripe SDK's constructEvent throws on a signature/secret mismatch —
    // the same failure a forged or tampered payload produces.
    mocks.constructEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature');
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: 'ERR_PAY_003',
    });
    expect(mocks.constructEvent).toHaveBeenCalledTimes(1);
    // Non-vacuous: a rejected signature must never mutate a registration.
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });

  it('rejects when STRIPE_WEBHOOK_SECRET is UNSET (ERR_PAY_004, 500)', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;

    const response = await POST(webhookRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      code: 'ERR_PAY_004',
    });
    // Non-vacuous: with no configured secret the route must fail closed and
    // never attempt to construct/verify the event.
    expect(mocks.constructEvent).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });
});
