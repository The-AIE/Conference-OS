/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  groupOrderUpdateMany: vi.fn(),
  refundsCreate: vi.fn(),
  refundsRetrieve: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
  retryFailedSlackRegistrationConfirmation: vi.fn(),
  notifyDiscordRegistrationConfirmed: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
  recordActivity: vi.fn(),
  // Per-test script for the route's imported recordActivity. Empty means the
  // real durable writer. 'reject' and 'throw' return before any DomainEvent insert.
  activityOutcomes: [] as ('real' | 'reject' | 'throw')[],
  pendingRefundDeleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  pendingRefundUpsert: vi.fn(),
  pendingRefundFindUnique: vi.fn(),
  pendingRefundFindFirst: vi.fn(),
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
      findFirst: mocks.pendingRefundFindFirst, upsert: mocks.pendingRefundUpsert, deleteMany: mocks.pendingRefundDeleteMany,
      findUnique: mocks.pendingRefundFindUnique,
      updateMany: mocks.pendingRefundUpdateMany,
    },
    auditLog: { findUnique: async () => null },
    domainEvent: {
      findUnique: mocks.domainEventFindUnique,
      findMany: async () => [],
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
      const outcome = mocks.activityOutcomes.shift();
      if (outcome === 'reject') {
        return { ok: false, error: 'synthetic failure' };
      }
      if (outcome === 'throw') {
        throw new Error('synthetic failure');
      }
      return actual.recordActivity(input, db);
    },
  };
});

import { POST } from '@/app/api/webhooks/stripe/route';
import { activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';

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
      if ('notIn' in expected && Array.isArray(expected.notIn)) { if (expected.notIn.includes(actual)) return false; continue; }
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

// Registration → groupSeat → the live stored order. Nested object identity
// would not see an order status written earlier in the same transaction.
function matchesGroupSeatRelation(
  actualSeat: unknown,
  expectedSeat: unknown,
  liveOrders: MemoryRow[] | null,
): boolean {
  if (expectedSeat === null) return actualSeat == null;
  if (!isPlainObject(expectedSeat)) return false;
  if (!isPlainObject(actualSeat)) return false;

  const { groupOrder: expectedOrder, ...seatScalars } = expectedSeat;
  if (!matchesWhere(actualSeat, seatScalars)) return false;
  if (expectedOrder === undefined) return true;
  if (!isPlainObject(expectedOrder)) return false;

  const orderId = actualSeat.groupOrderId;
  if (typeof orderId !== 'string' || liveOrders == null) return false;
  const liveOrder = liveOrders.find((order) => order.id === orderId);
  if (!liveOrder) return false;
  return matchesWhere(liveOrder, expectedOrder);
}

function matchesRegistrationWhere(
  row: MemoryRow,
  where: unknown,
  liveOrders: MemoryRow[] | null,
): boolean {
  if (!isPlainObject(where) || !Object.hasOwn(where, 'groupSeat')) {
    return matchesWhere(row, where);
  }
  const { groupSeat: expectedSeat, ...rest } = where;
  if (!matchesWhere(row, rest)) return false;
  return matchesGroupSeatRelation(row.groupSeat, expectedSeat, liveOrders);
}

function createInventoryMemory(seed: {
  registrations: MemoryRow[];
  groupOrders?: MemoryRow[];
}) {
  const registrations = seed.registrations.map((row) => ({ ...row }));
  const groupOrders = seed.groupOrders?.map((row) => ({ ...row }));
  const liveOrders = groupOrders ?? null;
  const registrationUpdateManyCalls: { where: unknown; data: MemoryRow }[] = [];
  const groupOrderUpdateManyCalls: { where: unknown; data: MemoryRow }[] = [];
  const isolationLevels: string[] = [];
  let serialChain = Promise.resolve();

  function groupOrderClient() {
    if (!groupOrders) {
      return {
        findUnique: mocks.groupOrderFindUnique,
        update: mocks.groupOrderUpdate,
        updateMany: mocks.groupOrderUpdateMany,
      };
    }
    return {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = groupOrders.find((item) => item.id === where.id);
        return row ? { ...row } : null;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: MemoryRow;
      }) => {
        const row = groupOrders.find((item) => item.id === where.id);
        if (!row) throw new Error(`group order ${where.id} not found`);
        Object.assign(row, data);
        return { ...row };
      },
      updateMany: async ({ where, data }: { where: unknown; data: MemoryRow }) => {
        groupOrderUpdateManyCalls.push({ where, data: { ...data } });
        let count = 0;
        for (const row of groupOrders) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    };
  }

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
          registrationUpdateManyCalls.push({ where, data: { ...data } });
          let count = 0;
          for (const row of registrations) {
            if (matchesRegistrationWhere(row, where, liveOrders)) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        },
      },
      groupOrder: groupOrderClient(),
      pendingRefund: {
        findFirst: mocks.pendingRefundFindFirst, upsert: mocks.pendingRefundUpsert, deleteMany: mocks.pendingRefundDeleteMany,
        findUnique: mocks.pendingRefundFindUnique,
        updateMany: mocks.pendingRefundUpdateMany,
      },
      auditLog: { findUnique: async () => null },
      domainEvent: {
        findUnique: mocks.domainEventFindUnique,
        findMany: async () => [],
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
    isolationLevels.push(String(options?.isolationLevel ?? ''));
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

  return {
    registrations,
    groupOrders: liveOrders,
    registrationUpdateManyCalls,
    groupOrderUpdateManyCalls,
    transaction,
    isolationLevels,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  durableActivities.length = 0;
  pendingRefundRows.length = 0;
  mocks.activityOutcomes.length = 0;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_inventory';
  // Default: refunds succeed. #1569 reject paths refund the captured payment;
  // tests that assert pending/failed outcomes override this per case. Stripe's
  // Refund carries a lifecycle `status` the handler must read (Codex #1583).
  mocks.refundsCreate.mockResolvedValue({ id: 're_test_1', status: 'succeeded' });
  // First payment on an already-terminal row claims identity with updateMany.
  // A missing count throws before the legacy refund key is chosen.
  mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });
  mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });
  // #1584 round-2: closeOutIfAlreadyResolved re-checks a 'pending' outcome
  // immediately. Default to "still pending, nothing changed" so existing
  // tests reflect realistic no-op behavior; the dedicated race tests below
  // override this per-case to prove the fix actually closes the race.
  mocks.refundsRetrieve.mockResolvedValue({ status: 'pending' });
  mocks.pendingRefundDeleteMany.mockImplementation(async ({ where }: { where: MemoryRow }) => {
    const index = pendingRefundRows.findIndex(row => row.stripeRefundId === where.stripeRefundId); if (index >= 0) pendingRefundRows.splice(index, 1); return { count: index >= 0 ? 1 : 0 }; });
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
    const id = typeof data.id === 'string' ? data.id : `act_${durableActivities.length + 1}`;
    if (typeof data.id === 'string' && durableActivities.some((row) => row.id === data.id)) {
      const error = new Error('Unique constraint failed') as Error & { code?: string };
      error.code = 'P2002';
      throw error;
    }
    const row = { id, ...data };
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
          updateMany: mocks.groupOrderUpdateMany,
        },
        pendingRefund: {
          findFirst: mocks.pendingRefundFindFirst, upsert: mocks.pendingRefundUpsert, deleteMany: mocks.pendingRefundDeleteMany,
          findUnique: mocks.pendingRefundFindUnique,
          updateMany: mocks.pendingRefundUpdateMany,
        },
        auditLog: { findUnique: async () => null },
        domainEvent: {
          findUnique: mocks.domainEventFindUnique,
          findMany: async () => [],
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
          createdAt: new Date(),
          inventoryExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
          ticketType: { name: 'General', quantity: 10 },
        },
      },
      {
        registration: {
          id: 'registration-2',
          status: 'PENDING',
          ticketTypeId: 'ticket-1',
          createdAt: new Date(),
          inventoryExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
          ticketType: { name: 'General', quantity: 10 },
        },
      },
    ],
    ...overrides,
  };
}

function expiredGroupSeat(id: string, ticketTypeId: string, quantity: number): MemoryRow {
  return {
    id,
    eventId: 'event-1',
    status: 'PENDING',
    stripePaymentId: null,
    paidAmountCents: null,
    stripeCheckoutSessionId: null,
    ticketTypeId,
    createdAt: new Date(Date.now() - 60_000),
    inventoryExpiresAt: new Date(Date.now() - 1_000),
    ticketType: { name: 'General', quantity },
    groupSeat: { groupOrderId: 'group-order-1' },
  };
}

function groupOrderForSeats(seats: MemoryRow[], totalCapacity: number | null): MemoryRow {
  return pendingGroupOrder({
    quantity: seats.length,
    event: { totalCapacity, demoMode: false },
    seats: seats.map((row) => ({
      registration: {
        id: row.id,
        status: row.status,
        ticketTypeId: row.ticketTypeId,
        discountCodeId: row.discountCodeId,
        createdAt: row.createdAt,
        inventoryExpiresAt: row.inventoryExpiresAt,
        ticketType: row.ticketType,
      },
    })),
  });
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
        status: 'PENDING', ticketOrderId: null,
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
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'registration-1', stripePaymentId: null },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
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
    expect([first.status, second.status].sort()).toEqual([200, 200]);
    const loser = mem.registrations.find((row) => row.status !== 'CONFIRMED');
    expect(loser?.status).toBe('CANCELLED');
    const loserId = String(loser?.id);
    const loserPaymentIntent = loserId === 'registration-1' ? 'pi_a' : 'pi_b';
    const refundKey = `conference-os-refund-registration-${loserId}`;
    const activityKey = `registration.captured_payment_rejected:${loserId}`;
    expect(loser).toMatchObject({
      stripePaymentId: loserPaymentIntent,
      paidAmountCents: 12000,
    });
    expect(refundCalls()).toEqual([
      { paymentIntent: loserPaymentIntent, idempotencyKey: refundKey },
    ]);
    expect(rejectedActivities()).toEqual([
      expect.objectContaining({
        idempotencyKey: activityKey,
        fields: expect.objectContaining({
          reason: 'inventory_reassigned',
          refundStatus: 'succeeded',
          paidAmountCents: 12000,
          stripePaymentId: loserPaymentIntent,
        }),
      }),
    ]);
    expect(rejectedDurableRows()).toHaveLength(1);
    expect(rejectedDurableRows()[0]?.id).toBe(
      activityRowId('event-1', REJECTED_ACTIVITY_NAME, activityKey)
    );

    // A seat freeing later must not confirm the payment that was refunded.
    const winner = confirmed[0];
    if (!winner) throw new Error('expected one confirmed registration');
    winner.status = 'CANCELLED';
    const loserSessionId = loserId === 'registration-1' ? 'cs_a' : 'cs_b';
    mocks.constructEvent.mockReset();
    mocks.constructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: loserSessionId,
          payment_status: 'paid',
          amount_total: 12000,
          payment_intent: loserPaymentIntent,
          metadata: { registrationId: loserId, eventId: 'event-1' },
        },
      },
    });
    const replay = await POST(webhookRequest());

    expect(replay.status).toBe(200);
    expect(loser?.status).toBe('CANCELLED');
    expect(mem.registrations.filter((row) => row.status === 'CONFIRMED')).toHaveLength(0);
    expect(refundCalls()).toEqual([
      { paymentIntent: loserPaymentIntent, idempotencyKey: refundKey },
      { paymentIntent: loserPaymentIntent, idempotencyKey: refundKey },
    ]);
    expect(new Set(refundCalls().map((call) => call.idempotencyKey)).size).toBe(1);
    expect(rejectedDurableRows()).toHaveLength(1);
    const replayPayload = rejectedDurableRows()[0]?.payload as MemoryRow;
    expect(replayPayload.reason).toBe('inventory_reassigned');
  });

  it('refunds when an expired hold lost its ticket and event capacity is open', async () => {
    const buyer = pendingRegistration({
      inventoryExpiresAt: new Date(Date.now() - 1_000),
      ticketType: { quantity: 1 },
      event: { totalCapacity: null, demoMode: false },
    });
    const mem = createInventoryMemory({
      registrations: [
        buyer,
        {
          id: 'occupant-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          ticketTypeId: 'ticket-1',
          createdAt: new Date(Date.now() - 60_000),
          inventoryExpiresAt: null,
        },
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]).toMatchObject({
      id: 'registration-1',
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    expect(mem.registrations[1]?.status).toBe('CONFIRMED');
    expect(refundCalls()).toEqual([
      {
        paymentIntent: 'pi_test_1',
        idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY,
      },
    ]);
    expect(rejectedActivities()[0]?.fields).toMatchObject({
      reason: 'inventory_reassigned',
      paidAmountCents: 12000,
    });
  });

  it('refunds when an expired hold lost event capacity and the ticket still has quantity', async () => {
    const buyer = pendingRegistration({
      inventoryExpiresAt: new Date(Date.now() - 1_000),
      ticketType: { quantity: 100 },
      event: { totalCapacity: 1, demoMode: false },
    });
    const mem = createInventoryMemory({
      registrations: [
        buyer,
        {
          id: 'occupant-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          ticketTypeId: 'ticket-other',
          createdAt: new Date(Date.now() - 60_000),
          inventoryExpiresAt: null,
        },
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(mem.registrations[0]?.stripePaymentId).toBe('pi_test_1');
    expect(refundCalls()).toEqual([
      {
        paymentIntent: 'pi_test_1',
        idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY,
      },
    ]);
    expect(rejectedActivities()[0]?.fields).toMatchObject({
      reason: 'inventory_reassigned',
    });
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });

  it('returns 500 when the inventory-reassigned activity write fails and the replay keeps one refund key', async () => {
    mocks.activityOutcomes.push('reject');
    const mem = createInventoryMemory({
      registrations: [
        pendingRegistration({
          inventoryExpiresAt: new Date(Date.now() - 1_000),
          ticketType: { quantity: 1 },
          event: { totalCapacity: null, demoMode: false },
        }),
        {
          id: 'occupant-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          ticketTypeId: 'ticket-1',
          createdAt: new Date(Date.now() - 60_000),
          inventoryExpiresAt: null,
        },
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedEvent());

    const first = await POST(webhookRequest());

    await expectRetryableActivityFailure(first);
    expect(mem.registrations[0]).toMatchObject({
      status: 'CANCELLED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    expect(rejectedActivities()[0]?.fields).toMatchObject({
      reason: 'inventory_reassigned',
    });
    expect(rejectedDurableRows()).toHaveLength(0);

    const second = await POST(webhookRequest());

    expect(second.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_test_1', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
      { paymentIntent: 'pi_test_1', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
    ]);
    expect(rejectedDurableRows()).toHaveLength(1);
  });

  it('refunds a group order when a later expired seat finds the ticket sold out', async () => {
    const seatA = expiredGroupSeat('seat-1', 'ticket-1', 1);
    const seatB = expiredGroupSeat('seat-2', 'ticket-1', 1);
    const mem = createInventoryMemory({
      registrations: [seatA, seatB],
      groupOrders: [groupOrderForSeats([seatA, seatB], 100)],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedGroupEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ received: true });
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'PENDING',
      stripePaymentId: 'pi_group_1',
    });
    expect(mem.registrations.map((row) => row.status)).toEqual([
      'CANCELLED',
      'CANCELLED',
    ]);
    expect(mem.registrations.some((row) => row.status === 'GROUP_RESERVED')).toBe(false);
    expect(mem.registrations[0]?.stripePaymentId).toBeNull();
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_group_1', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
    ]);
    expect(rejectedActivities()[0]).toMatchObject({
      idempotencyKey: LEGACY_GROUP_ACTIVITY_KEY,
      fields: expect.objectContaining({
        reason: 'inventory_reassigned',
        refundStatus: 'succeeded',
        groupOrderId: 'group-order-1',
      }),
    });
    expect(rejectedDurableRows()).toHaveLength(1);
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();

    const replay = await POST(webhookRequest());

    expect(replay.status).toBe(200);
    expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    expect(mem.groupOrders?.[0]?.paymentStatus).not.toBe('PAID');
    expect(refundCalls().map((call) => call.idempotencyKey)).toEqual([
      LEGACY_GROUP_REFUND_KEY,
      LEGACY_GROUP_REFUND_KEY,
    ]);
    expect(rejectedDurableRows()).toHaveLength(1);
    expect((rejectedDurableRows()[0]?.payload as MemoryRow).reason).toBe(
      'inventory_reassigned'
    );
  });

  it('refunds a group order when an expired seat finds the event full', async () => {
    const seat = expiredGroupSeat('seat-1', 'ticket-1', 50);
    const mem = createInventoryMemory({
      registrations: [
        seat,
        {
          id: 'occupant-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          ticketTypeId: 'ticket-other',
          createdAt: new Date(Date.now() - 60_000),
          inventoryExpiresAt: null,
        },
      ],
      groupOrders: [groupOrderForSeats([seat], 1)],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedGroupEvent());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'CANCELLED',
      stripePaymentId: 'pi_group_1',
    });
    expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(mem.registrations[1]?.status).toBe('CONFIRMED');
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_group_1', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
    ]);
    expect(rejectedActivities()[0]?.fields).toMatchObject({
      reason: 'inventory_reassigned',
      groupOrderId: 'group-order-1',
    });

    const replay = await POST(webhookRequest());

    expect(replay.status).toBe(200);
    expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    expect(mem.groupOrders?.[0]?.paymentStatus).not.toBe('PAID');
    expect(new Set(refundCalls().map((call) => call.idempotencyKey))).toEqual(
      new Set([LEGACY_GROUP_REFUND_KEY])
    );
    expect(rejectedDurableRows()).toHaveLength(1);
  });

  it.each([2, 1])('settles cleanup-cancelled group seats atomically with capacity %i (#524)', async (capacity) => {
    const seats = ['seat-1', 'seat-2'].map(id => ({ ...expiredGroupSeat(id, 'ticket-1', capacity), status: 'CANCELLED' }));
    const mem = createInventoryMemory({ registrations: seats, groupOrders: [groupOrderForSeats(seats, capacity)] }); mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(completedGroupEvent()); expect((await POST(webhookRequest())).status).toBe(200); expect((await POST(webhookRequest())).status).toBe(200);
    expect(mem.registrations.map(row => row.status)).toEqual(capacity === 2 ? ['GROUP_RESERVED', 'GROUP_RESERVED'] : ['CANCELLED', 'CANCELLED']);
    expect(mem.groupOrders?.[0]?.status).toBe(capacity === 2 ? 'ACTIVE' : 'CANCELLED'); expect(new Set(refundCalls().map(call => call.idempotencyKey)).size).toBe(capacity === 2 ? 0 : 1); });
  it('recovers every seat of an EXPIRED group order and ignores captured-payment retries (#524)', async () => {
    const seats: MemoryRow[] = ['seat-1', 'seat-2'].map(id => ({ ...expiredGroupSeat(id, 'ticket-1', 2), status: 'CANCELLED' }));
    const order = { ...groupOrderForSeats(seats, 2), status: 'EXPIRED', paymentStatus: 'EXPIRED' }; const mem = createInventoryMemory({ registrations: seats, groupOrders: [order] });
    mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent());
    expect(order).toMatchObject({ status: 'EXPIRED', paymentStatus: 'EXPIRED', stripePaymentId: null }); expect(mem.registrations.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await POST(webhookRequest())).status).toBe(200); expect(mem.groupOrders?.[0]).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID', stripePaymentId: 'pi_group_1', paidAt: expect.any(Date) });
    expect(mem.registrations).toEqual(seats.map(seat => expect.objectContaining({ id: seat.id, status: 'GROUP_RESERVED', stripePaymentId: 'pi_group_1', stripeCheckoutSessionId: 'cs_group_1', inventoryExpiresAt: null })));
    const settled = structuredClone({ order: mem.groupOrders, seats: mem.registrations }); expect((await POST(webhookRequest())).status).toBe(200);
    expect({ order: mem.groupOrders, seats: mem.registrations }).toEqual(settled); expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable']);
    expect(mocks.refundsCreate).not.toHaveBeenCalled(); expect(rejectedDurableRows()).toHaveLength(0); });
  it('durably reconciles a failed refund of cleanup-cancelled group seats on retry (#524)', async () => {
    const seat = { ...expiredGroupSeat('seat-1', 'ticket-1', 0), status: 'CANCELLED' }; const mem = createInventoryMemory({ registrations: [seat], groupOrders: [groupOrderForSeats([seat], 0)] });
    mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent());
    mocks.refundsCreate.mockResolvedValue({ id: 're_cleanup', status: 'failed', failure_reason: 'declined' }); for (let retry = 0; retry < 2; retry++) expect((await POST(webhookRequest())).status).toBe(200);
    expect(pendingRefundRows).toEqual([expect.objectContaining({ stripeRefundId: 're_cleanup', status: 'FAILED', subjectId: 'group-order-1' })]); expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    expect((rejectedDurableRows()[0]?.payload as MemoryRow).summary).toBe('Captured payment not confirmed: group order is CANCELLED (REFUND FAILED — manual reconciliation required)'); });
  it('refunds a captured group payment without reinstating an organizer-revoked seat (#524)', async () => {
    const seat = { ...expiredGroupSeat('seat-1', 'ticket-1', 1), status: 'CANCELLED' }; const order = groupOrderForSeats([seat], 1); order.seats = [{ registration: seat, revokedAt: new Date() }];
    const mem = createInventoryMemory({ registrations: [seat], groupOrders: [order] }); mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent());
    expect((await POST(webhookRequest())).status).toBe(200); expect(mem.registrations[0]?.status).toBe('CANCELLED'); expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1); });
  it('refunds an expired single-card hold when its discount use was reassigned (#524)', async () => {
    const registration = pendingRegistration({ createdAt: new Date(0), inventoryExpiresAt: new Date(0), discountCodeId: 'discount', ticketType: { quantity: 10 }, event: { totalCapacity: 10 } });
    const mem = createInventoryMemory({ registrations: [registration, { id: 'other', status: 'CONFIRMED', eventId: 'event-1', ticketTypeId: 'ticket-1', discountCodeId: 'discount' }] });
    mocks.transaction.mockImplementation((operation, options) => mem.transaction(tx => operation(Object.assign(tx, {
      discountCode: { findFirst: async () => ({ id: 'discount', eventId: 'event-1', code: 'LAST', maxUses: 1, expiresAt: null }) },
    })), options)); mocks.constructEvent.mockReturnValue(completedEvent()); expect((await POST(webhookRequest())).status).toBe(200); expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1); expect(rejectedActivities()[0]?.fields).toMatchObject({ reason: 'discount_unavailable' }); });
  it('refunds all group seats when only one discount use remains (#524)', async () => {
    const seats = ['seat-1', 'seat-2'].map(id => ({ ...expiredGroupSeat(id, 'ticket-1', 2), status: 'CANCELLED', discountCodeId: 'discount' }));
    const mem = createInventoryMemory({ registrations: seats, groupOrders: [groupOrderForSeats(seats, 2)] });
    mocks.transaction.mockImplementation((operation, options) => mem.transaction(tx => operation(Object.assign(tx, {
      discountCode: { findFirst: async () => ({ id: 'discount', eventId: 'event-1', code: 'LAST', maxUses: 1, expiresAt: null }) },
    })), options)); mocks.constructEvent.mockReturnValue(completedGroupEvent()); expect((await POST(webhookRequest())).status).toBe(200);
    expect(mem.registrations.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']); expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED'); expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(rejectedActivities()[0]?.fields).toMatchObject({ reason: 'discount_unavailable' }); });
  it('does not call Stripe again after a durable successful group refund (#524)', async () => {
    const seat = { ...expiredGroupSeat('seat-1', 'ticket-1', 0), status: 'CANCELLED' }; const mem = createInventoryMemory({ registrations: [seat], groupOrders: [groupOrderForSeats([seat], 0)] });
    mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent()); expect((await POST(webhookRequest())).status).toBe(200);
    mocks.domainEventFindUnique.mockResolvedValue(rejectedDurableRows()[0]); expect((await POST(webhookRequest())).status).toBe(200); expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect((rejectedDurableRows()[0]?.payload as MemoryRow).summary).toBe('Captured payment not confirmed: group order is CANCELLED (refunded)'); });
  it('records a durable failed refund attempt when the provider throws before returning an ID (#524)', async () => {
    const seat = { ...expiredGroupSeat('seat-1', 'ticket-1', 0), status: 'CANCELLED' }; const mem = createInventoryMemory({ registrations: [seat], groupOrders: [groupOrderForSeats([seat], 0)] });
    mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent()); mocks.refundsCreate.mockRejectedValueOnce(new Error('synthetic unavailable'));
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(pendingRefundRows).toEqual([expect.objectContaining({ status: 'FAILED', subjectId: 'group-order-1', lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.' })]);
    expect((await POST(webhookRequest())).status).toBe(200); expect(pendingRefundRows).toEqual([expect.objectContaining({ stripeRefundId: 're_test_1', status: 'SUCCEEDED', lastError: null })]); });
  it('refunds a legacy group payment after the one-hour ceiling when inventory was reassigned (#524)', async () => {
    const seat = expiredGroupSeat('seat-1', 'ticket-1', 50); seat.createdAt = new Date(Date.now() - 60 * 60 * 1000); seat.inventoryExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const mem = createInventoryMemory({
      registrations: [
        seat,
        {
          id: 'occupant-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          ticketTypeId: 'ticket-other',
          createdAt: new Date(Date.now() - 60_000),
          inventoryExpiresAt: null, }, ],
      groupOrders: [groupOrderForSeats([seat], 1)], }); mocks.transaction.mockImplementation(mem.transaction); mocks.constructEvent.mockReturnValue(completedGroupEvent());
    const response = await POST(webhookRequest()); expect(response.status).toBe(200); expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'CANCELLED',
      stripePaymentId: 'pi_group_1', }); expect(mem.registrations[0]?.status).toBe('CANCELLED'); expect(mem.registrations[1]?.status).toBe('CONFIRMED'); expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_group_1', idempotencyKey: LEGACY_GROUP_REFUND_KEY }, ]); expect(rejectedActivities()[0]?.fields).toMatchObject({
      reason: 'inventory_reassigned',
      groupOrderId: 'group-order-1', }); const replay = await POST(webhookRequest()); expect(replay.status).toBe(200); expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    expect(mem.groupOrders?.[0]?.paymentStatus).not.toBe('PAID'); expect(new Set(refundCalls().map((call) => call.idempotencyKey))).toEqual(
      new Set([LEGACY_GROUP_REFUND_KEY]) ); expect(rejectedDurableRows()).toHaveLength(1); });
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

function expiredGroupSession(input: {
  sessionId: string;
  groupOrderId?: string;
  registrationId?: string;
}) {
  const metadata: Record<string, string> = {};
  if (input.groupOrderId !== undefined) metadata.groupOrderId = input.groupOrderId;
  if (input.registrationId !== undefined) {
    metadata.registrationId = input.registrationId;
  }
  return {
    id: `evt_${input.sessionId}`,
    type: 'checkout.session.expired',
    data: {
      object: {
        id: input.sessionId,
        metadata,
      },
    },
  };
}

function heldGroupRegistration(
  id: string,
  groupOrderId: string,
  status = 'PENDING',
): MemoryRow {
  return {
    id,
    status, ticketOrderId: null,
    groupSeat: { groupOrderId },
  };
}

function storedGroupOrder(overrides: MemoryRow = {}): MemoryRow {
  return {
    id: 'group-order-1',
    status: 'PENDING', ticketOrderId: null,
    paymentStatus: 'PENDING',
    stripeCheckoutSessionId: 'cs_current',
    ...overrides,
  };
}

function groupSeatExpiryWhere(groupOrderId: string, sessionId: string) {
  return {
    status: 'PENDING', ticketOrderId: null,
    groupSeat: {
      groupOrderId,
      groupOrder: {
        status: 'PENDING', ticketOrderId: null,
        OR: [
          { stripeCheckoutSessionId: sessionId },
          { stripeCheckoutSessionId: null },
        ],
      },
    },
  };
}

function groupOrderExpiryWhere(groupOrderId: string, sessionId: string) {
  return {
    id: groupOrderId,
    status: 'PENDING', ticketOrderId: null,
    OR: [
      { stripeCheckoutSessionId: sessionId },
      { stripeCheckoutSessionId: null },
    ],
  };
}

function installGroupExpiryMemory(seed: {
  registrations: MemoryRow[];
  groupOrders: MemoryRow[];
}) {
  const mem = createInventoryMemory(seed);
  mocks.transaction.mockImplementation(mem.transaction);
  return mem;
}

describe('group checkout.session.expired session guard (#2512)', () => {
  it('leaves seats and the order unchanged when a stale group session expires', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [
        heldGroupRegistration('seat-pending-1', 'group-order-1'),
        heldGroupRegistration('seat-pending-2', 'group-order-1'),
      ],
      groupOrders: [storedGroupOrder({ stripeCheckoutSessionId: 'cs_current' })],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_stale',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(
      mem.registrations.map((row) => row.status),
      'stale expiry must leave every seat PENDING',
    ).toEqual(['PENDING', 'PENDING']);
    expect(mem.groupOrders?.[0], 'stale expiry must leave the order PENDING').toMatchObject({
      status: 'PENDING',
      paymentStatus: 'PENDING',
      stripeCheckoutSessionId: 'cs_current',
    });
    expect(mem.registrationUpdateManyCalls).toEqual([
      {
        where: groupSeatExpiryWhere('group-order-1', 'cs_stale'),
        data: { status: 'CANCELLED' },
      },
    ]);
    expect(mem.groupOrderUpdateManyCalls).toEqual([
      {
        where: groupOrderExpiryWhere('group-order-1', 'cs_stale'),
        data: { status: 'EXPIRED', paymentStatus: 'EXPIRED' },
      },
    ]);
    expect(mem.isolationLevels).toEqual(['Serializable']);
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it('cancels eligible pending seats and expires the order for the current session', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [
        heldGroupRegistration('seat-pending-1', 'group-order-1'),
        heldGroupRegistration('seat-pending-2', 'group-order-1'),
        heldGroupRegistration('seat-confirmed', 'group-order-1', 'CONFIRMED'),
        heldGroupRegistration('seat-other-order', 'group-order-2'),
        { id: 'seat-without-relation', status: 'PENDING' },
      ],
      groupOrders: [
        storedGroupOrder({ stripeCheckoutSessionId: 'cs_current' }),
        storedGroupOrder({
          id: 'group-order-2',
          stripeCheckoutSessionId: 'cs_other',
        }),
      ],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations.map((row) => [row.id, row.status])).toEqual([
      ['seat-pending-1', 'CANCELLED'],
      ['seat-pending-2', 'CANCELLED'],
      ['seat-confirmed', 'CONFIRMED'],
      ['seat-other-order', 'PENDING'],
      ['seat-without-relation', 'PENDING'],
    ]);
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
      stripeCheckoutSessionId: 'cs_current',
    });
    expect(mem.groupOrders?.[1]).toMatchObject({
      id: 'group-order-2',
      status: 'PENDING',
      paymentStatus: 'PENDING',
      stripeCheckoutSessionId: 'cs_other',
    });
    expect(mem.registrationUpdateManyCalls[0]?.where).toEqual(
      groupSeatExpiryWhere('group-order-1', 'cs_current'),
    );
    expect(mem.groupOrderUpdateManyCalls[0]?.where).toEqual(
      groupOrderExpiryWhere('group-order-1', 'cs_current'),
    );
    expect(mem.isolationLevels).toEqual(['Serializable']);
  });

  it('cancels pending seats when the stored checkout session is database null', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [
        heldGroupRegistration('seat-pending-1', 'group-order-1'),
        heldGroupRegistration('seat-other-order', 'group-order-2'),
      ],
      groupOrders: [
        storedGroupOrder({ stripeCheckoutSessionId: null }),
        storedGroupOrder({
          id: 'group-order-2',
          stripeCheckoutSessionId: 'cs_other',
        }),
      ],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_any',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations.map((row) => row.status)).toEqual([
      'CANCELLED',
      'PENDING',
    ]);
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
      stripeCheckoutSessionId: null,
    });
    expect(mem.groupOrders?.[1]).toMatchObject({
      status: 'PENDING',
      paymentStatus: 'PENDING',
      stripeCheckoutSessionId: 'cs_other',
    });
    expect(mem.registrationUpdateManyCalls[0]?.where).toEqual(
      groupSeatExpiryWhere('group-order-1', 'cs_any'),
    );
    expect(mem.groupOrderUpdateManyCalls[0]?.where).toEqual(
      groupOrderExpiryWhere('group-order-1', 'cs_any'),
    );
  });

  it('does not treat an empty stored session id as database null', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [storedGroupOrder({ stripeCheckoutSessionId: '' })],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_any',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(
      mem.registrations[0]?.status,
      'empty session id is not database NULL',
    ).toBe('PENDING');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'PENDING',
      paymentStatus: 'PENDING',
      stripeCheckoutSessionId: '',
    });
  });

  it('does not treat a missing stored session id as database null', async () => {
    const order = storedGroupOrder();
    delete order.stripeCheckoutSessionId;
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [order],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_any',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(
      mem.registrations[0]?.status,
      'omitted session id is not database NULL',
    ).toBe('PENDING');
    expect(mem.groupOrders?.[0]?.status).toBe('PENDING');
    expect(mem.groupOrders?.[0]?.paymentStatus).toBe('PENDING');
    expect(mem.groupOrders?.[0]).not.toHaveProperty('stripeCheckoutSessionId');
  });

  it('is idempotent when the same eligible expiry is delivered twice', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [storedGroupOrder({ stripeCheckoutSessionId: 'cs_current' })],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
      }),
    );

    const first = await POST(webhookRequest());
    const second = await POST(webhookRequest());

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
      stripeCheckoutSessionId: 'cs_current',
    });
    expect(mem.registrationUpdateManyCalls).toHaveLength(2);
    expect(mem.groupOrderUpdateManyCalls).toHaveLength(2);
    expect(mem.registrationUpdateManyCalls[1]?.where).toEqual(
      groupSeatExpiryWhere('group-order-1', 'cs_current'),
    );
    expect(mem.groupOrderUpdateManyCalls[1]?.where).toEqual(
      groupOrderExpiryWhere('group-order-1', 'cs_current'),
    );
  });

  it('is idempotent when database-null expiry deliveries are reordered concurrently', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [
        heldGroupRegistration('seat-pending-1', 'group-order-1'),
        heldGroupRegistration('seat-pending-2', 'group-order-1'),
      ],
      groupOrders: [storedGroupOrder({ stripeCheckoutSessionId: null })],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_redelivery',
        groupOrderId: 'group-order-1',
      }),
    );

    const [first, second] = await Promise.all([
      POST(webhookRequest()),
      POST(webhookRequest()),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(mem.registrations.map((row) => row.status)).toEqual([
      'CANCELLED',
      'CANCELLED',
    ]);
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
      stripeCheckoutSessionId: null,
    });
    expect(mem.registrationUpdateManyCalls).toHaveLength(2);
    expect(mem.groupOrderUpdateManyCalls).toHaveLength(2);
    expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable']);
  });

  it('returns 200 without changes when the group order is ACTIVE', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [
        storedGroupOrder({
          status: 'ACTIVE',
          paymentStatus: 'PAID',
          stripeCheckoutSessionId: 'cs_current',
        }),
      ],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('PENDING');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'ACTIVE',
      paymentStatus: 'PAID',
      stripeCheckoutSessionId: 'cs_current',
    });
  });

  it('returns 200 without changes when the group order is EXPIRED', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [
        storedGroupOrder({
          status: 'EXPIRED',
          paymentStatus: 'EXPIRED',
          stripeCheckoutSessionId: 'cs_current',
        }),
      ],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('PENDING');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
      stripeCheckoutSessionId: 'cs_current',
    });
  });

  it('returns 200 without changes when the group order is CANCELLED', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [
        storedGroupOrder({
          status: 'CANCELLED',
          paymentStatus: 'CANCELLED',
          stripeCheckoutSessionId: 'cs_current',
        }),
      ],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('PENDING');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'CANCELLED',
      stripeCheckoutSessionId: 'cs_current',
    });
  });

  it('returns 200 without seat changes when the group order is absent', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [
        heldGroupRegistration('seat-pending-1', 'group-order-missing'),
      ],
      groupOrders: [],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_any',
        groupOrderId: 'group-order-missing',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('PENDING');
    expect(mem.groupOrders).toEqual([]);
    expect(mem.registrationUpdateManyCalls).toHaveLength(1);
    expect(mem.groupOrderUpdateManyCalls).toHaveLength(1);
  });

  it('takes the group branch when metadata has both group and registration ids', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [storedGroupOrder({ stripeCheckoutSessionId: 'cs_current' })],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_current',
        groupOrderId: 'group-order-1',
        registrationId: 'registration-single',
      }),
    );

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('CANCELLED');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'EXPIRED',
    });
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mem.registrationUpdateManyCalls[0]?.where).toEqual(
      groupSeatExpiryWhere('group-order-1', 'cs_current'),
    );
  });

  it('follows the single-registration path when groupOrderId is absent', async () => {
    const mem = installGroupExpiryMemory({
      registrations: [heldGroupRegistration('seat-pending-1', 'group-order-1')],
      groupOrders: [storedGroupOrder()],
    });
    mocks.constructEvent.mockReturnValue(
      expiredGroupSession({
        sessionId: 'cs_expired',
        registrationId: 'registration-1',
      }),
    );
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mem.registrations[0]?.status).toBe('PENDING');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'PENDING',
      paymentStatus: 'PENDING',
      stripeCheckoutSessionId: 'cs_current',
    });
    expect(mem.registrationUpdateManyCalls).toEqual([]);
    expect(mem.groupOrderUpdateManyCalls).toEqual([]);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'registration-1',
        status: 'PENDING', ticketOrderId: null,
        OR: [
          { stripeCheckoutSessionId: 'cs_expired' },
          { stripeCheckoutSessionId: null },
        ],
      },
      data: { status: 'CANCELLED' },
    });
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
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'registration-1', stripePaymentId: null },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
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
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'registration-1', stripePaymentId: null },
      data: {
        stripePaymentId: 'pi_test_1',
        paidAmountCents: 12000,
      },
    });
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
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
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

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
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    expect(mocks.groupOrderUpdateMany).toHaveBeenCalledWith({
      where: { id: 'group-order-1', stripePaymentId: null },
      data: { stripePaymentId: 'pi_group_1' },
    });
    expect(mocks.groupOrderUpdate).not.toHaveBeenCalled();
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

/**
 * Terminal-row payment identity (#2510).
 *
 * The no-PaymentIntent contract, read from confirmPaidRegistration /
 * confirmPaidGroupOrder (not from refundCapturedPayment's unreachable
 * fallback): a checkout.session.completed event with no PaymentIntent throws
 * before runInventoryTransaction. Registrations return HTTP 500 ERR_API_004
 * ("Failed to update registration") from the confirm catch. Group orders hit
 * the route's outer catch and return HTTP 500 ERR_API_004 ("Internal server
 * error"). Neither path updates a row, records activity, or calls
 * refunds.create.
 *
 * A same-PaymentIntent retry whose session amount differs keeps both stored
 * registration fields and the legacy keys. The differing amount is not written
 * and is not a separate rejection. The CONFIRMED path is what rejects a
 * different amount. Warn, error, and activity fields still describe the current
 * session's validated amount.
 *
 * Concurrency uses a barrier inside the conditional identity updateMany.
 * runInventoryTransactionWithClient passes
 * Prisma.TransactionIsolationLevel.Serializable (inventory-core.ts, the
 * $transaction options at the Serializable call). The fixture also requires
 * exactly one updateMany whose predicate is stripePaymentId: null to win.
 */
const LEGACY_REGISTRATION_REFUND_KEY = 'conference-os-refund-registration-registration-1';
const LEGACY_GROUP_REFUND_KEY = 'conference-os-refund-group-order-group-order-1';
const LEGACY_REGISTRATION_ACTIVITY_KEY = 'registration.captured_payment_rejected:registration-1';
const LEGACY_GROUP_ACTIVITY_KEY = 'registration.captured_payment_rejected:group:group-order-1';

function registrationCompleted(paymentIntent: string, amountCents: number, sessionId: string) {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        payment_status: 'paid',
        amount_total: amountCents,
        payment_intent: paymentIntent,
        metadata: { registrationId: 'registration-1', eventId: 'event-1' },
      },
    },
  };
}

function groupCompleted(paymentIntent: string, amountCents: number, sessionId: string) {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        payment_status: 'paid',
        amount_total: amountCents,
        payment_intent: paymentIntent,
        metadata: { groupOrderId: 'group-order-1', eventId: 'event-1' },
      },
    },
  };
}

function cancelledRegistrationRow() {
  return pendingRegistration({
    status: 'CANCELLED',
    stripePaymentId: null,
    paidAmountCents: null,
    event: { totalCapacity: 1, demoMode: false },
  });
}

function terminalGroupOrder(status: 'CANCELLED' | 'EXPIRED') {
  return pendingGroupOrder({
    status,
    stripePaymentId: null,
    amountCents: 24000,
    unitPriceCents: 12000,
    event: { totalCapacity: 10, demoMode: false },
  });
}

function refundCalls() {
  return mocks.refundsCreate.mock.calls.map((call) => {
    const params = call[0] as { payment_intent?: string };
    const options = call[1] as { idempotencyKey?: string };
    return {
      paymentIntent: params.payment_intent ?? null,
      idempotencyKey: options.idempotencyKey ?? null,
    };
  });
}

function rejectedActivities() {
  return mocks.recordActivity.mock.calls
    .map((call) => call[0] as { name?: string; idempotencyKey?: string; fields?: MemoryRow })
    .filter((row) => row.name === 'registration.captured_payment_rejected');
}

function captureRejectedWarns() {
  const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  return {
    contexts(): MemoryRow[] {
      const contexts: MemoryRow[] = [];
      for (const args of spy.mock.calls) {
        if (typeof args[0] !== 'string') continue;
        try {
          const entry = JSON.parse(args[0]) as { message?: string; context?: MemoryRow };
          if (entry.message?.includes('Captured payment not confirmed') && entry.context) {
            contexts.push(entry.context);
          }
        } catch {
          // Not a structured log line.
        }
      }
      return contexts;
    },
    restore() {
      spy.mockRestore();
    },
  };
}

function captureRejectedErrors() {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return {
    entries(): Array<{ message?: string; code?: string; context?: MemoryRow }> {
      const entries: Array<{ message?: string; code?: string; context?: MemoryRow }> = [];
      for (const args of spy.mock.calls) {
        if (typeof args[0] !== 'string') continue;
        try {
          const entry = JSON.parse(args[0]) as {
            message?: string;
            code?: string;
            context?: MemoryRow;
          };
          if (
            entry.message?.includes('Captured payment not confirmed') &&
            entry.message.includes('REFUND FAILED')
          ) {
            entries.push(entry);
          }
        } catch {
          // Not a structured log line.
        }
      }
      return entries;
    },
    restore() {
      spy.mockRestore();
    },
  };
}

function restoreSucceededRefund() {
  mocks.refundsCreate.mockReset();
  mocks.refundsCreate.mockResolvedValue({ id: 're_test_1', status: 'succeeded' });
}

type IdentityClaim = { model: 'registration' | 'groupOrder'; count: number; paymentIntent: string };

function createContendedIdentityMemory(seed: { registrations?: MemoryRow[]; groupOrders?: MemoryRow[] }) {
  const registrations = (seed.registrations ?? []).map((row) => ({ ...row }));
  const groupOrders = (seed.groupOrders ?? []).map((row) => ({ ...row }));
  const identityClaims: IdentityClaim[] = [];
  const isolationLevels: string[] = [];
  let waiting = 0;
  let releaseBarrier = () => {};
  let barrierPromise: Promise<void> | null = null;
  let casTail: Promise<void> = Promise.resolve();

  function armBarrier(): Promise<void> {
    if (!barrierPromise) {
      barrierPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('identity-write barrier was not reached by both deliveries'));
        }, 1000);
        releaseBarrier = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    return barrierPromise;
  }

  async function claim(
    model: IdentityClaim['model'],
    rows: MemoryRow[],
    where: unknown,
    data: MemoryRow
  ) {
    const paymentIntent = String(data.stripePaymentId);
    waiting += 1;
    const gate = armBarrier();
    if (waiting >= 2) releaseBarrier();
    await gate;
    let release = () => {};
    const previous = casTail;
    casTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      let count = 0;
      for (const row of rows) {
        if (matchesWhere(row, where)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      identityClaims.push({ model, count, paymentIntent });
      return { count };
    } finally {
      release();
    }
  }

  function isIdentityClaim(where: unknown, data: unknown): data is MemoryRow {
    return (
      isPlainObject(where) &&
      where.stripePaymentId === null &&
      isPlainObject(data) &&
      typeof data.stripePaymentId === 'string'
    );
  }

  async function updateManyRows(rows: MemoryRow[], where: unknown, data: MemoryRow) {
    let count = 0;
    for (const row of rows) {
      if (matchesWhere(row, where)) {
        Object.assign(row, data);
        count += 1;
      }
    }
    return { count };
  }

  function liveClient() {
    return {
      registration: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const row = registrations.find((item) => item.id === where.id);
          return row ? { ...row } : null;
        },
        count: async () => 0,
        update: async ({ where, data }: { where: { id: string }; data: MemoryRow }) => {
          const row = registrations.find((item) => item.id === where.id);
          if (!row) throw new Error(`registration ${where.id} not found`);
          Object.assign(row, data);
          return { ...row };
        },
        updateMany: async ({ where, data }: { where: unknown; data: MemoryRow }) => {
          if (isIdentityClaim(where, data)) return claim('registration', registrations, where, data);
          return updateManyRows(registrations, where, data);
        },
      },
      groupOrder: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const row = groupOrders.find((item) => item.id === where.id);
          return row ? { ...row } : null;
        },
        update: async ({ where, data }: { where: { id: string }; data: MemoryRow }) => {
          const row = groupOrders.find((item) => item.id === where.id);
          if (!row) throw new Error(`group order ${where.id} not found`);
          Object.assign(row, data);
          return { ...row };
        },
        updateMany: async ({ where, data }: { where: unknown; data: MemoryRow }) => {
          if (isIdentityClaim(where, data)) return claim('groupOrder', groupOrders, where, data);
          return updateManyRows(groupOrders, where, data);
        },
      },
      pendingRefund: {
        findFirst: mocks.pendingRefundFindFirst, upsert: mocks.pendingRefundUpsert, deleteMany: mocks.pendingRefundDeleteMany,
        findUnique: mocks.pendingRefundFindUnique,
        updateMany: mocks.pendingRefundUpdateMany,
      },
      auditLog: { findUnique: async () => null },
      domainEvent: {
        findUnique: mocks.domainEventFindUnique,
        findMany: async () => [],
        update: mocks.domainEventUpdate,
        createMany: mocks.domainEventCreateMany,
        create: mocks.domainEventCreate,
      },
    };
  }

  return {
    registrations,
    groupOrders,
    identityClaims,
    isolationLevels,
    transaction: async (
      operation: (tx: ReturnType<typeof liveClient>) => Promise<unknown>,
      options?: { isolationLevel?: string }
    ) => {
      isolationLevels.push(String(options?.isolationLevel ?? ''));
      return operation(liveClient());
    },
  };
}

describe('Stripe webhook preserves a rejected payment identity', () => {
  it('preserves the first stored registration PaymentIntent and amount for either later distinct payment', async () => {
    const orders = [
      ['pi_first', 'pi_second'],
      ['pi_second', 'pi_first'],
    ] as const;
    for (const [firstPi, secondPi] of orders) {
      mocks.constructEvent.mockReset();
      const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted(firstPi, 12000, 'cs_first'));
      const first = await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted(secondPi, 15000, 'cs_second'));
      const second = await POST(webhookRequest());

      expect(first.status, firstPi).toBe(200);
      expect(second.status, secondPi).toBe(200);
      expect(mem.registrations[0], `${firstPi} then ${secondPi}`).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: firstPi,
        paidAmountCents: 12000,
      });
      expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable', 'Serializable', 'Serializable']);
    }
  });

  it('preserves the first stored group-order PaymentIntent for CANCELLED and EXPIRED orders and adds no amount field', async () => {
    for (const status of ['CANCELLED', 'EXPIRED'] as const) {
      for (const [firstPi, secondPi] of [
        ['pi_group_first', 'pi_group_second'],
        ['pi_group_second', 'pi_group_first'],
      ] as const) {
        mocks.constructEvent.mockReset();
        const mem = createInventoryMemory({
          registrations: [],
          groupOrders: [{ ...terminalGroupOrder(status), ...(status === 'EXPIRED' ? { stripePaymentId: firstPi } : {}) }],
        });
        mocks.transaction.mockImplementation(mem.transaction);
        mocks.constructEvent.mockReturnValueOnce(groupCompleted(firstPi, 24000, 'cs_group_first'));
        const first = await POST(webhookRequest());
        mocks.constructEvent.mockReturnValueOnce(groupCompleted(secondPi, 18000, 'cs_group_second'));
        const second = await POST(webhookRequest());
        const stored = mem.groupOrders?.[0];

        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(stored).toMatchObject({
          status,
          stripePaymentId: firstPi,
          amountCents: 24000,
          unitPriceCents: 12000,
        });
        expect(stored).not.toHaveProperty('paidAmountCents');
        expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable', 'Serializable', 'Serializable']);
      }
    }
  });

  it('refunds a distinct registration PaymentIntent under the suffixed key and records that session payment', async () => {
    const warns = captureRejectedWarns();
    try {
      const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_first', 12000, 'cs_first'));
      await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_second', 15000, 'cs_second'));
      const second = await POST(webhookRequest());

      expect(second.status).toBe(200);
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_first', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
        {
          paymentIntent: 'pi_second',
          idempotencyKey: 'conference-os-refund-registration-registration-1-pi_second',
        },
      ]);
      expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
        LEGACY_REGISTRATION_ACTIVITY_KEY,
        'registration.captured_payment_rejected:registration-1:pi_second',
      ]);
      expect(rejectedActivities()[0]?.fields).toMatchObject({
        stripePaymentId: 'pi_first',
        paidAmountCents: 12000,
        sessionId: 'cs_first',
      });
      expect(rejectedActivities()[1]?.fields).toMatchObject({
        stripePaymentId: 'pi_second',
        paidAmountCents: 15000,
        sessionId: 'cs_second',
        reason: 'already_cancelled',
        refundStatus: 'succeeded',
      });
      expect(warns.contexts()[0]).toMatchObject({
        stripePaymentId: 'pi_first',
        paidAmountCents: 12000,
        sessionId: 'cs_first',
      });
      expect(warns.contexts()[1]).toMatchObject({
        stripePaymentId: 'pi_second',
        paidAmountCents: 15000,
        sessionId: 'cs_second',
        registrationId: 'registration-1',
      });
      expect(mem.registrations[0]?.stripePaymentId).toBe('pi_first');
    } finally {
      warns.restore();
    }
  });

  it('refunds a distinct group-order PaymentIntent under the suffixed key and records that session payment', async () => {
    const warns = captureRejectedWarns();
    try {
      const mem = createInventoryMemory({
        registrations: [],
        groupOrders: [terminalGroupOrder('CANCELLED')],
      });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_first', 24000, 'cs_group_first'));
      await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_second', 18000, 'cs_group_second'));
      const second = await POST(webhookRequest());

      expect(second.status).toBe(200);
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_group_first', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
        {
          paymentIntent: 'pi_group_second',
          idempotencyKey: 'conference-os-refund-group-order-group-order-1-pi_group_second',
        },
      ]);
      expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
        LEGACY_GROUP_ACTIVITY_KEY,
        'registration.captured_payment_rejected:group:group-order-1:pi_group_second',
      ]);
      expect(rejectedActivities()[1]?.fields).toMatchObject({
        stripePaymentId: 'pi_group_second',
        reason: 'already_cancelled',
        groupOrderId: 'group-order-1',
      });
      expect(rejectedActivities()[1]?.fields).not.toHaveProperty('paidAmountCents');
      expect(warns.contexts().map((context) => context.stripePaymentId)).toEqual([
        'pi_group_first',
        'pi_group_second',
      ]);
      const storedGroup = mem.groupOrders;
      if (!storedGroup) throw new Error('group orders were not seeded');
      expect(storedGroup[0]).not.toHaveProperty('paidAmountCents');
      expect(storedGroup[0]?.stripePaymentId).toBe('pi_group_first');
    } finally {
      warns.restore();
    }
  });

  it('logs an error for a distinct registration refund failure and names that session payment and amount', async () => {
    const warns = captureRejectedWarns();
    const errors = captureRejectedErrors();
    mocks.refundsCreate
      .mockResolvedValueOnce({ id: 're_reg_first', status: 'succeeded' })
      .mockResolvedValueOnce({
        id: 're_reg_second',
        status: 'failed',
        failure_reason: 'insufficient_funds',
      });
    try {
      const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_first', 12000, 'cs_first'));
      const first = await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_second', 15000, 'cs_second'));
      const second = await POST(webhookRequest());

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(mem.registrations[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_first',
        paidAmountCents: 12000,
      });
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_first', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
        {
          paymentIntent: 'pi_second',
          idempotencyKey: 'conference-os-refund-registration-registration-1-pi_second',
        },
      ]);
      expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
        LEGACY_REGISTRATION_ACTIVITY_KEY,
        'registration.captured_payment_rejected:registration-1:pi_second',
      ]);
      expect(rejectedActivities()[1]?.fields).toMatchObject({
        stripePaymentId: 'pi_second',
        paidAmountCents: 15000,
        sessionId: 'cs_second',
        refundStatus: 'failed',
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        registrationId: 'registration-1',
      });
      expect(warns.contexts()).toHaveLength(1);
      expect(warns.contexts()[0]).toMatchObject({
        stripePaymentId: 'pi_first',
        paidAmountCents: 12000,
        refundStatus: 'succeeded',
      });
      const logged = errors.entries();
      expect(logged).toHaveLength(1);
      expect(logged[0]?.code).toBe('ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED');
      expect(logged[0]?.message).toContain('REFUND FAILED');
      expect(logged[0]?.context).toMatchObject({
        stripePaymentId: 'pi_second',
        paidAmountCents: 15000,
        sessionId: 'cs_second',
        refundStatus: 'failed',
        registrationId: 'registration-1',
        reason: 'already_cancelled',
      });
      expect(mocks.pendingRefundUpsert).toHaveBeenCalledTimes(1);
      expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { stripeRefundId: 're_reg_second' },
          create: expect.objectContaining({
            stripeRefundId: 're_reg_second',
            paymentIntentId: 'pi_second',
            subjectKind: 'REGISTRATION',
            subjectId: 'registration-1',
            status: 'FAILED',
            lastError: 'insufficient_funds',
          }),
        })
      );
    } finally {
      warns.restore();
      errors.restore();
      restoreSucceededRefund();
    }
  });

  it('logs an error for a distinct group-order refund failure and names that session payment', async () => {
    const warns = captureRejectedWarns();
    const errors = captureRejectedErrors();
    mocks.refundsCreate
      .mockResolvedValueOnce({ id: 're_group_first', status: 'succeeded' })
      .mockResolvedValueOnce({
        id: 're_group_second',
        status: 'failed',
        failure_reason: 'insufficient_funds',
      });
    try {
      const mem = createInventoryMemory({
        registrations: [],
        groupOrders: [terminalGroupOrder('CANCELLED')],
      });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_first', 24000, 'cs_group_first'));
      const first = await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_second', 18000, 'cs_group_second'));
      const second = await POST(webhookRequest());
      const stored = mem.groupOrders?.[0];

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(stored).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_group_first',
        amountCents: 24000,
      });
      expect(stored).not.toHaveProperty('paidAmountCents');
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_group_first', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
        {
          paymentIntent: 'pi_group_second',
          idempotencyKey: 'conference-os-refund-group-order-group-order-1-pi_group_second',
        },
      ]);
      expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
        LEGACY_GROUP_ACTIVITY_KEY,
        'registration.captured_payment_rejected:group:group-order-1:pi_group_second',
      ]);
      expect(rejectedActivities()[1]?.fields).toMatchObject({
        stripePaymentId: 'pi_group_second',
        refundStatus: 'failed',
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        groupOrderId: 'group-order-1',
        sessionId: 'cs_group_second',
      });
      expect(rejectedActivities()[1]?.fields).not.toHaveProperty('paidAmountCents');
      expect(warns.contexts()).toHaveLength(1);
      expect(warns.contexts()[0]?.stripePaymentId).toBe('pi_group_first');
      const logged = errors.entries();
      expect(logged).toHaveLength(1);
      expect(logged[0]?.code).toBe('ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED');
      expect(logged[0]?.message).toContain('REFUND FAILED');
      expect(logged[0]?.context).toMatchObject({
        stripePaymentId: 'pi_group_second',
        refundStatus: 'failed',
        groupOrderId: 'group-order-1',
        sessionId: 'cs_group_second',
        reason: 'already_cancelled',
      });
      expect(logged[0]?.context).not.toHaveProperty('paidAmountCents');
      expect(mocks.pendingRefundUpsert).toHaveBeenCalledTimes(1);
      expect(mocks.pendingRefundUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { stripeRefundId: 're_group_second' },
          create: expect.objectContaining({
            stripeRefundId: 're_group_second',
            paymentIntentId: 'pi_group_second',
            subjectKind: 'GROUP_ORDER',
            subjectId: 'group-order-1',
            status: 'FAILED',
            lastError: 'insufficient_funds',
          }),
        })
      );
    } finally {
      warns.restore();
      errors.restore();
      restoreSucceededRefund();
    }
  });

  it('keeps legacy registration refund and activity keys when the same PaymentIntent retries with a different amount', async () => {
    const warns = captureRejectedWarns();
    try {
      const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
      mocks.transaction.mockImplementation(mem.transaction);
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_same', 12000, 'cs_same_1'));
      await POST(webhookRequest());
      mocks.constructEvent.mockReturnValueOnce(registrationCompleted('pi_same', 9900, 'cs_same_2'));
      const retry = await POST(webhookRequest());

      expect(retry.status).toBe(200);
      expect(mem.registrations[0]).toMatchObject({
        stripePaymentId: 'pi_same',
        paidAmountCents: 12000,
        status: 'CANCELLED',
      });
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_same', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
        { paymentIntent: 'pi_same', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
      ]);
      expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
        LEGACY_REGISTRATION_ACTIVITY_KEY,
        LEGACY_REGISTRATION_ACTIVITY_KEY,
      ]);
      expect(warns.contexts()[0]).toMatchObject({
        stripePaymentId: 'pi_same',
        paidAmountCents: 12000,
        sessionId: 'cs_same_1',
      });
      expect(warns.contexts()[1]).toMatchObject({
        stripePaymentId: 'pi_same',
        paidAmountCents: 9900,
        sessionId: 'cs_same_2',
      });
      expect(rejectedActivities()[0]?.fields).toMatchObject({
        paidAmountCents: 12000,
        sessionId: 'cs_same_1',
      });
      expect(rejectedActivities()[1]?.fields).toMatchObject({
        stripePaymentId: 'pi_same',
        paidAmountCents: 9900,
        sessionId: 'cs_same_2',
      });
    } finally {
      warns.restore();
    }
  });

  it('keeps the legacy group-order refund and activity keys when the same PaymentIntent is retried', async () => {
    const mem = createInventoryMemory({
      registrations: [],
      groupOrders: [{ ...terminalGroupOrder('EXPIRED'), stripePaymentId: 'pi_group_same' }],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_same', 24000, 'cs_group_same_1'));
    await POST(webhookRequest());
    mocks.constructEvent.mockReturnValueOnce(groupCompleted('pi_group_same', 18000, 'cs_group_same_2'));
    const retry = await POST(webhookRequest());

    expect(retry.status).toBe(200);
    const storedGroup = mem.groupOrders;
    if (!storedGroup) throw new Error('group orders were not seeded');
    expect(storedGroup[0]).toMatchObject({
      status: 'EXPIRED',
      stripePaymentId: 'pi_group_same',
      amountCents: 24000,
    });
    expect(storedGroup[0]).not.toHaveProperty('paidAmountCents');
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_group_same', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
      { paymentIntent: 'pi_group_same', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
    ]);
    expect(rejectedActivities().map((row) => row.idempotencyKey)).toEqual([
      LEGACY_GROUP_ACTIVITY_KEY,
      LEGACY_GROUP_ACTIVITY_KEY,
    ]);
  });

  it('stores one registration PaymentIntent when two distinct payments overlap, and refunds each under its own key', async () => {
    const warns = captureRejectedWarns();
    try {
      const mem = createContendedIdentityMemory({ registrations: [cancelledRegistrationRow()] });
      mocks.transaction.mockImplementation(mem.transaction);
      const events = [
        registrationCompleted('pi_first', 12000, 'cs_first'),
        registrationCompleted('pi_second', 15000, 'cs_second'),
      ];
      let cursor = 0;
      mocks.constructEvent.mockImplementation(() => {
        const event = events[cursor];
        cursor += 1;
        if (!event) throw new Error('no queued registration event');
        return event;
      });

      const [left, right] = await Promise.all([POST(webhookRequest()), POST(webhookRequest())]);

      expect(left.status).toBe(200);
      expect(right.status).toBe(200);
      expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable', 'Serializable', 'Serializable']);
      expect(mem.identityClaims).toHaveLength(2);
      const wins = mem.identityClaims.filter((claim) => claim.count === 1);
      const losses = mem.identityClaims.filter((claim) => claim.count === 0);
      expect(wins).toHaveLength(1);
      expect(losses).toHaveLength(1);
      const winner = wins[0]?.paymentIntent;
      const loser = losses[0]?.paymentIntent;
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expect(new Set([winner, loser])).toEqual(new Set(['pi_first', 'pi_second']));
      expect(mem.registrations[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: winner,
        paidAmountCents: winner === 'pi_first' ? 12000 : 15000,
      });
      expect(refundCalls()).toEqual(
        expect.arrayContaining([
          { paymentIntent: winner, idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
          {
            paymentIntent: loser,
            idempotencyKey: `conference-os-refund-registration-registration-1-${loser}`,
          },
        ])
      );
      expect(refundCalls()).toHaveLength(2);
      expect(rejectedActivities()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            idempotencyKey: LEGACY_REGISTRATION_ACTIVITY_KEY,
            fields: expect.objectContaining({ stripePaymentId: winner }),
          }),
          expect.objectContaining({
            idempotencyKey: `registration.captured_payment_rejected:registration-1:${loser}`,
            fields: expect.objectContaining({ stripePaymentId: loser }),
          }),
        ])
      );
      expect(warns.contexts().map((context) => context.stripePaymentId).sort()).toEqual(
        [winner, loser].sort()
      );
    } finally {
      warns.restore();
    }
  });

  it('stores one group-order PaymentIntent when two distinct payments overlap, and refunds each under its own key', async () => {
    const warns = captureRejectedWarns();
    try {
      const mem = createContendedIdentityMemory({ groupOrders: [terminalGroupOrder('CANCELLED')] });
      mocks.transaction.mockImplementation(mem.transaction);
      const events = [
        groupCompleted('pi_group_first', 24000, 'cs_group_first'),
        groupCompleted('pi_group_second', 18000, 'cs_group_second'),
      ];
      let cursor = 0;
      mocks.constructEvent.mockImplementation(() => {
        const event = events[cursor];
        cursor += 1;
        if (!event) throw new Error('no queued group event');
        return event;
      });

      const [left, right] = await Promise.all([POST(webhookRequest()), POST(webhookRequest())]);

      expect(left.status).toBe(200);
      expect(right.status).toBe(200);
      expect(mem.isolationLevels).toEqual(['Serializable', 'Serializable', 'Serializable', 'Serializable']);
      const registrationClaims = mem.identityClaims.filter((claim) => claim.model === 'registration');
      const groupClaims = mem.identityClaims.filter((claim) => claim.model === 'groupOrder');
      expect(registrationClaims).toHaveLength(0);
      expect(groupClaims).toHaveLength(2);
      const wins = groupClaims.filter((claim) => claim.count === 1);
      const losses = groupClaims.filter((claim) => claim.count === 0);
      expect(wins).toHaveLength(1);
      expect(losses).toHaveLength(1);
      const winner = wins[0]?.paymentIntent;
      const loser = losses[0]?.paymentIntent;
      expect(new Set([winner, loser])).toEqual(new Set(['pi_group_first', 'pi_group_second']));
      expect(mem.groupOrders[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: winner,
        amountCents: 24000,
      });
      expect(mem.groupOrders[0]).not.toHaveProperty('paidAmountCents');
      expect(refundCalls()).toHaveLength(2);
      expect(refundCalls()).toEqual(
        expect.arrayContaining([
          { paymentIntent: winner, idempotencyKey: LEGACY_GROUP_REFUND_KEY },
          {
            paymentIntent: loser,
            idempotencyKey: `conference-os-refund-group-order-group-order-1-${loser}`,
          },
        ])
      );
      expect(warns.contexts().map((context) => context.stripePaymentId).sort()).toEqual(
        [winner, loser].sort()
      );
    } finally {
      warns.restore();
    }
  });

  it('does not update, record activity, or refund when a registration session has no PaymentIntent', async () => {
    mocks.constructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_no_pi',
          payment_status: 'paid',
          amount_total: 12000,
          payment_intent: null,
          metadata: { registrationId: 'registration-1', eventId: 'event-1' },
        },
      },
    });
    mocks.registrationFindUnique.mockResolvedValue(cancelledRegistrationRow());

    const response = await POST(webhookRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      code: 'ERR_API_004',
      error: 'Failed to update registration',
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it('does not update, record activity, or refund when a group session has no PaymentIntent', async () => {
    mocks.constructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_group_no_pi',
          payment_status: 'paid',
          amount_total: 24000,
          payment_intent: null,
          metadata: { groupOrderId: 'group-order-1', eventId: 'event-1' },
        },
      },
    });

    const response = await POST(webhookRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      code: 'ERR_API_004',
      error: 'Internal server error',
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.groupOrderFindUnique).not.toHaveBeenCalled();
    expect(mocks.groupOrderUpdate).not.toHaveBeenCalled();
    expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it('still rejects a CONFIRMED registration paid by a different PaymentIntent', async () => {
    const mem = createInventoryMemory({
      registrations: [
        pendingRegistration({
          status: 'CONFIRMED',
          stripePaymentId: 'pi_original',
          paidAmountCents: 12000,
        }),
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(registrationCompleted('pi_other', 12000, 'cs_other'));

    const response = await POST(webhookRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'ERR_API_004' });
    expect(mem.registrations[0]).toMatchObject({
      status: 'CONFIRMED',
      stripePaymentId: 'pi_original',
      paidAmountCents: 12000,
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('still rejects a CONFIRMED registration replayed with a different amount', async () => {
    const mem = createInventoryMemory({
      registrations: [
        pendingRegistration({
          status: 'CONFIRMED',
          stripePaymentId: 'pi_test_1',
          paidAmountCents: 12000,
        }),
      ],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(registrationCompleted('pi_test_1', 5000, 'cs_amount'));

    const response = await POST(webhookRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'ERR_API_004' });
    expect(mem.registrations[0]).toMatchObject({
      status: 'CONFIRMED',
      stripePaymentId: 'pi_test_1',
      paidAmountCents: 12000,
    });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });
});

const REJECTED_ACTIVITY_NAME = 'registration.captured_payment_rejected';
const ACTIVITY_NOT_WRITTEN = 'Rejected captured payment activity was not written';
const SYNTHETIC_ACTIVITY_FAILURE = 'synthetic failure';

type ActivityLogEntry = {
  message?: string;
  code?: string;
  context?: MemoryRow;
  err?: { message?: string };
};

function captureErrorLogs() {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return {
    entries(): ActivityLogEntry[] {
      const entries: ActivityLogEntry[] = [];
      for (const args of spy.mock.calls) {
        if (typeof args[0] !== 'string') continue;
        try {
          entries.push(JSON.parse(args[0]) as ActivityLogEntry);
        } catch {
          // Not a structured log line.
        }
      }
      return entries;
    },
    restore() {
      spy.mockRestore();
    },
  };
}

function rejectedDurableRows() {
  return durableActivities.filter((row) => row.name === REJECTED_ACTIVITY_NAME);
}

function expectOneNormalizedActivity(key: string, subject: { kind: string; id: string }) {
  const rows = rejectedDurableRows();
  expect(rows).toHaveLength(1);
  const row = rows[0];
  expect(row?.eventId).toBe('event-1');
  expect(row?.actorType).toBe('SYSTEM');
  expect(row?.id).toBe(activityRowId('event-1', REJECTED_ACTIVITY_NAME, key));
  const payload = row?.payload as MemoryRow;
  expect(payload.idempotencyKey).toBe(key);
  expect(payload.subjectKind).toBe(subject.kind);
  expect(payload.subjectId).toBe(subject.id);
  expect(payload.refundStatus).toBe('succeeded');
  expect(payload.summary).toBe(
    capturedPaymentRejectedSummary(
      subject.kind === 'registration' ? 'registration' : 'group order',
      'succeeded'
    )
  );
  return payload;
}

async function expectRetryableActivityFailure(response: Response) {
  expect(response.status).toBe(500);
  const body = (await response.json()) as MemoryRow;
  expect(body).toEqual({
    error: 'Internal server error',
    code: 'ERR_API_004',
  });
  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain(SYNTHETIC_ACTIVITY_FAILURE);
  expect(serialized).not.toContain('Failed to update registration');
  expect(serialized).not.toContain('Webhook handler error');
  return body;
}

function expectActivityFailureLog(
  entries: ActivityLogEntry[],
  subject: { registrationId?: string; groupOrderId?: string },
  outcome: 'reject' | 'throw'
) {
  const activityLogs = entries.filter((entry) => entry.message === ACTIVITY_NOT_WRITTEN);
  expect(activityLogs).toHaveLength(1);
  expect(activityLogs[0]?.code).toBe('ERR_API_004');
  expect(activityLogs[0]?.context).toMatchObject(subject);
  expect(entries.some((entry) => entry.message === 'Webhook handler error')).toBe(false);
  expect(entries.some((entry) => entry.message === 'Failed to update registration')).toBe(false);
  if (outcome === 'throw') {
    expect(activityLogs[0]?.err?.message).toBe(SYNTHETIC_ACTIVITY_FAILURE);
  }
  const activitySerialized = JSON.stringify(activityLogs[0]?.context ?? {});
  expect(activitySerialized).not.toContain(SYNTHETIC_ACTIVITY_FAILURE);
}

describe('rejected capture activity write failures retry', () => {
  it('stores one normalized registration activity and acks when the durable write succeeds', async () => {
    mocks.activityOutcomes.push('real');
    const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
    mocks.transaction.mockImplementation(mem.transaction);
    const event = registrationCompleted('pi_ok', 12000, 'cs_ok');
    mocks.constructEvent.mockReturnValue(event);

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ received: true });
    expect(mocks.activityOutcomes).toEqual([]);
    const payload = expectOneNormalizedActivity(LEGACY_REGISTRATION_ACTIVITY_KEY, {
      kind: 'registration',
      id: 'registration-1',
    });
    expect(payload).toMatchObject({
      registrationId: 'registration-1',
      stripePaymentId: 'pi_ok',
      paidAmountCents: 12000,
      sessionId: 'cs_ok',
      reason: 'already_cancelled',
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
    });
    expect(mem.registrations[0]).toMatchObject({
      status: 'CANCELLED',
      stripePaymentId: 'pi_ok',
      paidAmountCents: 12000,
    });
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_ok', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
    ]);
    expect(pendingRefundRows).toHaveLength(0);
  });

  it('stores one normalized group-order activity and acks when the durable write succeeds', async () => {
    mocks.activityOutcomes.push('real');
    const mem = createInventoryMemory({
      registrations: [],
      groupOrders: [terminalGroupOrder('CANCELLED')],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(groupCompleted('pi_group_ok', 24000, 'cs_group_ok'));

    const response = await POST(webhookRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ received: true });
    const payload = expectOneNormalizedActivity(LEGACY_GROUP_ACTIVITY_KEY, {
      kind: 'group_order',
      id: 'group-order-1',
    });
    expect(payload).toMatchObject({
      groupOrderId: 'group-order-1',
      stripePaymentId: 'pi_group_ok',
      sessionId: 'cs_group_ok',
      reason: 'already_cancelled',
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
    });
    expect(payload).not.toHaveProperty('paidAmountCents');
    expect(mem.groupOrders?.[0]).toMatchObject({
      status: 'CANCELLED',
      stripePaymentId: 'pi_group_ok',
      amountCents: 24000,
    });
    expect(mem.groupOrders?.[0]).not.toHaveProperty('paidAmountCents');
    expect(refundCalls()).toEqual([
      { paymentIntent: 'pi_group_ok', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
    ]);
    expect(pendingRefundRows).toHaveLength(0);
  });

  it('returns ERR_API_004 when the registration activity write returns ok false', async () => {
    mocks.activityOutcomes.push('reject');
    const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
    mocks.transaction.mockImplementation(mem.transaction);
    const event = registrationCompleted('pi_fail', 12000, 'cs_fail');
    mocks.constructEvent.mockReturnValue(event);
    const logs = captureErrorLogs();
    try {
      const response = await POST(webhookRequest());

      await expectRetryableActivityFailure(response);
      expectActivityFailureLog(logs.entries(), { registrationId: 'registration-1' }, 'reject');
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_fail', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
      ]);
      expect(pendingRefundRows).toHaveLength(0);
      expect(mem.registrations[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_fail',
        paidAmountCents: 12000,
      });
      expect(mocks.constructEvent.mock.results[0]?.value).toBe(event);
    } finally {
      logs.restore();
    }
  });

  it('returns ERR_API_004 when the registration activity write throws', async () => {
    mocks.activityOutcomes.push('throw');
    const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(registrationCompleted('pi_throw', 12000, 'cs_throw'));
    const logs = captureErrorLogs();
    try {
      const response = await POST(webhookRequest());

      await expectRetryableActivityFailure(response);
      expectActivityFailureLog(logs.entries(), { registrationId: 'registration-1' }, 'throw');
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_throw', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
      ]);
      expect(mem.registrations[0]?.status).toBe('CANCELLED');
    } finally {
      logs.restore();
    }
  });

  it('returns ERR_API_004 when the group-order activity write returns ok false', async () => {
    mocks.activityOutcomes.push('reject');
    const mem = createInventoryMemory({
      registrations: [],
      groupOrders: [terminalGroupOrder('CANCELLED')],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(groupCompleted('pi_group_fail', 24000, 'cs_group_fail'));
    const logs = captureErrorLogs();
    try {
      const response = await POST(webhookRequest());

      await expectRetryableActivityFailure(response);
      expectActivityFailureLog(logs.entries(), { groupOrderId: 'group-order-1' }, 'reject');
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_group_fail', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
      ]);
      expect(pendingRefundRows).toHaveLength(0);
      expect(mem.groupOrders?.[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_group_fail',
        amountCents: 24000,
      });
      expect(mem.groupOrders?.[0]).not.toHaveProperty('paidAmountCents');
    } finally {
      logs.restore();
    }
  });

  it('returns ERR_API_004 when the group-order activity write throws', async () => {
    mocks.activityOutcomes.push('throw');
    const mem = createInventoryMemory({
      registrations: [],
      groupOrders: [terminalGroupOrder('CANCELLED')],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    mocks.constructEvent.mockReturnValue(groupCompleted('pi_group_throw', 24000, 'cs_group_throw'));
    const logs = captureErrorLogs();
    try {
      const response = await POST(webhookRequest());

      await expectRetryableActivityFailure(response);
      expectActivityFailureLog(logs.entries(), { groupOrderId: 'group-order-1' }, 'throw');
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_group_throw', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
      ]);
      expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
    } finally {
      logs.restore();
    }
  });

  it('replays the same registration event after a failed activity write into one normalized row', async () => {
    mocks.activityOutcomes.push('reject');
    const mem = createInventoryMemory({ registrations: [cancelledRegistrationRow()] });
    mocks.transaction.mockImplementation(mem.transaction);
    const event = registrationCompleted('pi_replay', 12000, 'cs_replay');
    mocks.constructEvent.mockReturnValue(event);
    const logs = captureErrorLogs();
    try {
      const first = await POST(webhookRequest());
      await expectRetryableActivityFailure(first);
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(mem.registrations[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_replay',
        paidAmountCents: 12000,
      });

      const second = await POST(webhookRequest());
      expect(second.status).toBe(200);
      await expect(second.json()).resolves.toEqual({ received: true });
      expect(mocks.constructEvent.mock.calls).toHaveLength(2);
      expect(mocks.constructEvent.mock.results[0]?.value).toBe(event);
      expect(mocks.constructEvent.mock.results[1]?.value).toBe(event);
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_replay', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
        { paymentIntent: 'pi_replay', idempotencyKey: LEGACY_REGISTRATION_REFUND_KEY },
      ]);
      expect(pendingRefundRows.length).toBeLessThanOrEqual(1);
      expect(new Set(pendingRefundRows.map((row) => row.stripeRefundId)).size).toBeLessThanOrEqual(1);
      const payload = expectOneNormalizedActivity(LEGACY_REGISTRATION_ACTIVITY_KEY, {
        kind: 'registration',
        id: 'registration-1',
      });
      expect(payload).toMatchObject({
        registrationId: 'registration-1',
        stripePaymentId: 'pi_replay',
        paidAmountCents: 12000,
        sessionId: 'cs_replay',
        reason: 'already_cancelled',
      });
      expect(mem.registrations[0]?.status).toBe('CANCELLED');
      expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
      expect(mocks.recordActivity).toHaveBeenCalledTimes(2);
      expectActivityFailureLog(logs.entries(), { registrationId: 'registration-1' }, 'reject');
    } finally {
      logs.restore();
    }
  });

  it('replays the same group-order event after a failed activity write into one normalized row', async () => {
    mocks.activityOutcomes.push('reject');
    const mem = createInventoryMemory({
      registrations: [],
      groupOrders: [terminalGroupOrder('CANCELLED')],
    });
    mocks.transaction.mockImplementation(mem.transaction);
    const event = groupCompleted('pi_group_replay', 24000, 'cs_group_replay');
    mocks.constructEvent.mockReturnValue(event);
    const logs = captureErrorLogs();
    try {
      const first = await POST(webhookRequest());
      await expectRetryableActivityFailure(first);
      expect(durableActivities).toHaveLength(0);
      expect(mocks.domainEventCreate).not.toHaveBeenCalled();
      expect(mem.groupOrders?.[0]).toMatchObject({
        status: 'CANCELLED',
        stripePaymentId: 'pi_group_replay',
        amountCents: 24000,
      });

      const second = await POST(webhookRequest());
      expect(second.status).toBe(200);
      await expect(second.json()).resolves.toEqual({ received: true });
      expect(mocks.constructEvent.mock.results[0]?.value).toBe(event);
      expect(mocks.constructEvent.mock.results[1]?.value).toBe(event);
      expect(refundCalls()).toEqual([
        { paymentIntent: 'pi_group_replay', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
        { paymentIntent: 'pi_group_replay', idempotencyKey: LEGACY_GROUP_REFUND_KEY },
      ]);
      expect(pendingRefundRows.length).toBeLessThanOrEqual(1);
      expect(new Set(pendingRefundRows.map((row) => row.stripeRefundId)).size).toBeLessThanOrEqual(1);
      const payload = expectOneNormalizedActivity(LEGACY_GROUP_ACTIVITY_KEY, {
        kind: 'group_order',
        id: 'group-order-1',
      });
      expect(payload).toMatchObject({
        groupOrderId: 'group-order-1',
        stripePaymentId: 'pi_group_replay',
        sessionId: 'cs_group_replay',
        reason: 'already_cancelled',
      });
      expect(payload).not.toHaveProperty('paidAmountCents');
      expect(mem.groupOrders?.[0]?.status).toBe('CANCELLED');
      expect(mem.groupOrders?.[0]).not.toHaveProperty('paidAmountCents');
      expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
      expect(mocks.recordActivity).toHaveBeenCalledTimes(2);
      expectActivityFailureLog(logs.entries(), { groupOrderId: 'group-order-1' }, 'reject');
    } finally {
      logs.restore();
    }
  });
});
