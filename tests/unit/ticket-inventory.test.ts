/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import type { Prisma } from '@prisma/client';

const db = vi.hoisted(() => ({
  groupBy: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidateTag: db.revalidateTag }));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {
      groupBy: db.groupBy,
      updateMany: db.updateMany,
    },
    $transaction: db.transaction,
  },
}));

import {
  checkoutExpiresAtFromReservation,
  checkoutSessionExpiresAt,
  cleanupExpiredPendingRegistrations,
  createRegistrationInInventoryTransaction,
  getTicketInventoryCounts,
  inventoryReservationExpiresAt,
  isInventorySerializationFailure,
  occupyingInventoryWhere,
  runInventoryTransaction,
} from '@/app/(public)/events/[eventSlug]/register/inventory';

type InventoryRow = {
  id: string;
  eventId: string;
  ticketTypeId: string;
  status: string;
  inventoryExpiresAt: Date | null;
  createdAt: Date;
  firstName?: string;
  lastName?: string;
  email?: string;
  ticketOrderId?: string;
};

function matchesWhere(
  record: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, predicate]) => {
    if (key === 'NOT') return !matchesWhere(record, predicate as Record<string, unknown>);
    if (key === 'OR' && Array.isArray(predicate)) {
      return predicate.some((clause) =>
        matchesWhere(record, clause as Record<string, unknown>),
      );
    }
    if (key === 'AND' && Array.isArray(predicate)) {
      return predicate.every((clause) =>
        matchesWhere(record, clause as Record<string, unknown>),
      );
    }

    const value = record[key];
    if (predicate === null) return value === null;
    if (predicate instanceof Date) {
      return value instanceof Date && value.getTime() === predicate.getTime();
    }
    if (
      predicate &&
      typeof predicate === 'object' &&
      !Array.isArray(predicate)
    ) {
      const filter = predicate as Record<string, unknown>;
      if ('in' in filter) {
        return Array.isArray(filter.in) && filter.in.includes(value);
      }
      const valueTime = value instanceof Date ? value.getTime() : null;
      const boundTime = (bound: unknown) =>
        bound instanceof Date ? bound.getTime() : null;
      if ('gt' in filter) {
        const bound = boundTime(filter.gt);
        return valueTime !== null && bound !== null && valueTime > bound;
      }
      if ('gte' in filter) {
        const bound = boundTime(filter.gte);
        return valueTime !== null && bound !== null && valueTime >= bound;
      }
      if ('lt' in filter) {
        const bound = boundTime(filter.lt);
        return valueTime !== null && bound !== null && valueTime < bound;
      }
      if ('lte' in filter) {
        const bound = boundTime(filter.lte);
        return valueTime !== null && bound !== null && valueTime <= bound;
      }
    }
    return value === predicate;
  });
}

function inventoryRow(
  id: string,
  overrides: Partial<InventoryRow> = {},
): InventoryRow {
  return {
    id,
    eventId: 'event-1',
    ticketTypeId: 'general',
    ticketOrderId: 'invoice-order',
    status: 'PENDING',
    inventoryExpiresAt: null,
    createdAt: new Date('2026-07-19T03:00:00.000Z'),
    ...overrides,
  };
}

function occupied(n: number, ticketTypeId: string): InventoryRow[] {
  return Array.from({ length: n }, (_, i) =>
    inventoryRow(`${ticketTypeId}-${i}`, {
      ticketTypeId,
      status: 'CONFIRMED',
    }),
  );
}

function expectDeniedRegistrationPersist(
  create: { mock: { calls: unknown[] } },
  updateMany: { mock: { calls: unknown[] } },
  pii: string,
) {
  expect(create).not.toHaveBeenCalled();
  expect(JSON.stringify(create.mock.calls)).not.toContain(pii);
  expect(JSON.stringify(updateMany.mock.calls)).not.toContain(pii);
}

function generalTicket(overrides: Record<string, unknown> = {}) {
  const { event, ...ticketOverrides } = overrides;
  const eventOverrides =
    event && typeof event === 'object' ? (event as Record<string, unknown>) : {};
  return {
    id: 'ticket-1',
    name: 'General',
    quantity: 5,
    tierGroup: null,
    tierOrder: null,
    tierProgressionRule: null,
    saleStartsAt: null,
    saleEndsAt: null,
    event: {
      id: 'event-1',
      ticketSaleOpen: true,
      totalCapacity: 10,
      ...eventOverrides,
    },
    ...ticketOverrides,
  };
}

function createTx(options: {
  ticket?: Record<string, unknown> | null;
  counts?: number[];
  occupancy?: InventoryRow[];
  created?: { id: string; status: string };
  ladder?: Record<string, unknown>[];
  findFirstImpl?: (args: { where: { id?: string; eventId?: string } }) => unknown;
}) {
  const create = vi.fn().mockResolvedValue(
    options.created ?? { id: 'registration-1', status: 'PENDING' },
  );
  const occupancy = options.occupancy;
  const count = vi.fn();
  if (occupancy) {
    count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      occupancy.filter((item) =>
        matchesWhere(item as unknown as Record<string, unknown>, where),
      ).length,
    );
  } else if (options.counts && options.counts.length > 0) {
    for (const value of options.counts) {
      count.mockResolvedValueOnce(value);
    }
  } else {
    count.mockResolvedValue(0);
  }
  const findFirst = options.findFirstImpl
    ? vi.fn().mockImplementation(options.findFirstImpl)
    : vi.fn().mockResolvedValue(options.ticket ?? null);
  const findMany = vi.fn().mockImplementation(
    async (args?: { where?: Record<string, unknown> }) => {
      const ladder = options.ladder ?? [];
      const where = args?.where;
      if (!where) return ladder;
      return ladder.filter((row) => matchesWhere(row, where));
    },
  );
  const updateMany = vi.fn().mockResolvedValue({ count: 0 });
  return {
    tx: {
      registration: { updateMany, count, create },
      ticketType: { findFirst, findMany },
    } as unknown as Prisma.TransactionClient,
    create,
    count,
    findFirst,
    findMany,
    updateMany,
  };
}

const pendingAda = {
  eventId: 'event-1',
  ticketTypeId: 'ticket-1',
  clerkUserId: 'user-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  status: 'PENDING' as const,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ticket inventory timing', () => {
  it('uses a stable bucketed checkout expiry plus a webhook grace window', () => {
    const now = new Date('2026-07-19T03:21:17.000Z');
    const checkoutExpiry = checkoutSessionExpiresAt(now);
    const inventoryExpiry = inventoryReservationExpiresAt(now);

    expect(checkoutExpiry.toISOString()).toBe('2026-07-19T03:55:00.000Z');
    expect(inventoryExpiry.getTime() - checkoutExpiry.getTime()).toBe(
      10 * 60 * 1000
    );
    expect(checkoutExpiresAtFromReservation(inventoryExpiry)).toEqual(
      checkoutExpiry
    );
  });

  it('cancels only expired PENDING rows', async () => {
    const now = new Date('2026-07-19T04:00:00.000Z');
    const legacyCutoff = new Date('2026-07-19T03:15:00.000Z');
    const rows: InventoryRow[] = [
      inventoryRow('expired-at-now', {
        inventoryExpiresAt: now,
        createdAt: now,
      }),
      inventoryRow('legacy-at-cutoff', {
        inventoryExpiresAt: null,
        createdAt: legacyCutoff,
      }),
      inventoryRow('active-plus-one-ms', {
        inventoryExpiresAt: new Date(now.getTime() + 1),
        createdAt: now,
      }),
      inventoryRow('legacy-plus-one-ms', {
        inventoryExpiresAt: null,
        createdAt: new Date(legacyCutoff.getTime() + 1),
      }),
      inventoryRow('confirmed-paid', { status: 'CONFIRMED' }),
      inventoryRow('checked-in-paid', { status: 'CHECKED_IN' }),
      inventoryRow('group-reserved-paid', { status: 'GROUP_RESERVED' }),
      inventoryRow('disputed-paid', { status: 'DISPUTED' }),
      inventoryRow('already-cancelled', { status: 'CANCELLED' }),
      inventoryRow('other-event-expired', {
        eventId: 'event-2',
        inventoryExpiresAt: now,
        createdAt: now,
      }),
    ];

    db.updateMany.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<InventoryRow>;
      }) => {
        let count = 0;
        for (const item of rows) {
          if (matchesWhere(item as unknown as Record<string, unknown>, where)) {
            Object.assign(item, data);
            count += 1;
          }
        }
        return { count };
      },
    );

    await expect(
      cleanupExpiredPendingRegistrations({ eventId: 'event-1' }, now)
    ).resolves.toBe(2);

    expect(db.updateMany).toHaveBeenCalledWith({
      where: {
        eventId: 'event-1',
        status: 'PENDING',
        NOT: { ticketOrderId: null, groupSeat: null },
        AND: [{ NOT: { ticketOrder: { stripeInvoiceId: { not: null }, invoice: { status: 'OUTSTANDING' } } } }, { OR: [{ inventoryExpiresAt: null }, { NOT: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } }] }],
        OR: [
          { inventoryExpiresAt: { lte: now } },
          { createdAt: { lte: new Date('2026-07-19T03:00:00.000Z') } },
          {
            inventoryExpiresAt: null,
            createdAt: { lte: legacyCutoff },
          },
        ],
      },
      data: { status: 'CANCELLED' },
    });
    expect(rows.map((item) => [item.id, item.status])).toEqual([
      ['expired-at-now', 'CANCELLED'],
      ['legacy-at-cutoff', 'CANCELLED'],
      ['active-plus-one-ms', 'PENDING'],
      ['legacy-plus-one-ms', 'PENDING'],
      ['confirmed-paid', 'CONFIRMED'],
      ['checked-in-paid', 'CHECKED_IN'],
      ['group-reserved-paid', 'GROUP_RESERVED'],
      ['disputed-paid', 'DISPUTED'],
      ['already-cancelled', 'CANCELLED'],
      ['other-event-expired', 'PENDING'],
    ]);
    expect(db.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });
});

describe('derived inventory counts', () => {
  it('separates paid sales from active checkout holds', async () => {
    const now = new Date('2026-07-19T04:00:00.000Z');
    const rows: InventoryRow[] = [
      inventoryRow('sold-confirmed', { status: 'CONFIRMED' }),
      inventoryRow('sold-confirmed-2', { status: 'CONFIRMED' }),
      inventoryRow('sold-checked-in', { status: 'CHECKED_IN' }),
      inventoryRow('sold-checked-in-2', { status: 'CHECKED_IN' }),
      inventoryRow('sold-disputed', { status: 'DISPUTED' }),
      inventoryRow('sold-disputed-2', { status: 'DISPUTED' }),
      inventoryRow('sold-group', { status: 'GROUP_RESERVED' }),
      inventoryRow('cancelled-not-sold', { status: 'CANCELLED' }),
      inventoryRow('cancelled-not-sold-2', { status: 'CANCELLED' }),
      inventoryRow('hold-general-1', {
        inventoryExpiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
      }),
      inventoryRow('hold-general-2', {
        inventoryExpiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
      }),
      inventoryRow('hold-expires-at-now', {
        inventoryExpiresAt: now,
        createdAt: now,
      }),
      inventoryRow('hold-vip', {
        ticketTypeId: 'vip',
        inventoryExpiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
      }),
      inventoryRow('other-event-sold', {
        eventId: 'event-2',
        status: 'CONFIRMED',
      }),
    ];

    db.groupBy.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const counts = new Map<string, number>();
        for (const item of rows) {
          if (!matchesWhere(item as unknown as Record<string, unknown>, where)) {
            continue;
          }
          counts.set(item.ticketTypeId, (counts.get(item.ticketTypeId) ?? 0) + 1);
        }
        return [...counts.entries()].map(([ticketTypeId, all]) => ({
          ticketTypeId,
          _count: { _all: all },
        }));
      },
    );

    const counts = await getTicketInventoryCounts(
      [
        { id: 'general', quantity: 10 },
        { id: 'vip', quantity: 1 },
      ],
      { eventId: 'event-1' },
      now,
    );

    expect(db.groupBy.mock.calls).toEqual([
      [
        {
          by: ['ticketTypeId'],
          where: {
            eventId: 'event-1',
            ticketTypeId: { in: ['general', 'vip'] },
            status: {
              in: ['GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN', 'DISPUTED'],
            },
          },
          _count: { _all: true },
        },
      ],
      [
        {
          by: ['ticketTypeId'],
          where: {
            eventId: 'event-1',
            ticketTypeId: { in: ['general', 'vip'] },
            status: 'PENDING',
            OR: [
              { ticketOrder: { stripeInvoiceId: { not: null }, invoice: { status: 'OUTSTANDING' } } },
              { createdAt: { gt: new Date(0) }, inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL },
              { inventoryExpiresAt: { gt: now }, createdAt: { gt: new Date('2026-07-19T03:00:00.000Z') } },
              {
                inventoryExpiresAt: null,
                createdAt: { gt: new Date('2026-07-19T03:15:00.000Z') },
              },
            ],
          },
          _count: { _all: true },
        },
      ],
    ]);
    expect(counts.get('general')).toEqual({
      sold: 7,
      held: 2,
      occupied: 9,
      remaining: 1,
    });
    expect(counts.get('vip')).toEqual({
      sold: 0,
      held: 1,
      occupied: 1,
      remaining: 0,
    });
  });
});

describe('serializable reservations', () => {
  it.each([true, false])('inventory keeps four attempts and shared bounded backoff (exhaust=%s)', async exhaust => {
    const conflict = { code: '40001' };
    const timer = vi.spyOn(globalThis, 'setTimeout');
    db.transaction.mockRejectedValue(conflict);
    if (!exhaust) db.transaction.mockRejectedValueOnce(conflict).mockImplementationOnce(async run => run({}));
    try {
      const result = runInventoryTransaction(async () => 'committed');
      if (exhaust) await expect(result).rejects.toBe(conflict);
      else await expect(result).resolves.toBe('committed');
      expect(db.transaction).toHaveBeenCalledTimes(exhaust ? 4 : 2);
      const delays = timer.mock.calls.map(call => call[1]);
      expect(delays).toHaveLength(exhaust ? 3 : 1);
      delays.forEach((delay, i) => {
        expect(delay).toBeGreaterThanOrEqual(25 * (i + 1));
        expect(delay).toBeLessThanOrEqual(25 * (i + 1) + 25);
      });
      if (exhaust) expect(db.revalidateTag).not.toHaveBeenCalled();
    } finally { timer.mockRestore(); }
  });

  it('does not invalidate when a transaction callback rejects and rolls back', async () => {
    const rollback = new Error('race loser');
    db.transaction.mockImplementationOnce(
      async (operation: (tx: unknown) => Promise<unknown>) => operation({}),
    );

    await expect(
      runInventoryTransaction(async () => {
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(db.revalidateTag).not.toHaveBeenCalled();
  });

  it('retries a Prisma 7 driver write conflict with SERIALIZABLE isolation', async () => {
    const transactionClient = { marker: 'tx' };
    const conflict = Object.assign(new Error('TransactionWriteConflict'), {
      name: 'DriverAdapterError',
    });
    db.transaction
      .mockRejectedValueOnce(conflict)
      .mockImplementationOnce(
        async (operation: (tx: unknown) => Promise<unknown>) =>
          operation(transactionClient)
      );

    await expect(runInventoryTransaction(async (tx) => tx)).resolves.toBe(
      transactionClient
    );
    expect(db.transaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry a discount cap rejection as a serialization conflict', () => {
    const cap = new Error('This discount code has reached its usage limit');
    cap.name = 'DiscountNotUsableError';
    expect(isInventorySerializationFailure(cap)).toBe(false);
    expect(isInventorySerializationFailure(new Error('connection reset'))).toBe(
      false
    );
    expect(
      isInventorySerializationFailure({
        name: 'DriverAdapterError',
        message: 'TransactionWriteConflict',
      })
    ).toBe(true);
  });

  it('retries a PostgreSQL serialization conflict with SERIALIZABLE isolation', async () => {
    const transactionClient = { marker: 'tx' };
    db.transaction
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockImplementationOnce(
        async (operation: (tx: unknown) => Promise<unknown>) =>
          operation(transactionClient)
      );

    await expect(
      runInventoryTransaction(async (tx) => tx)
    ).resolves.toBe(transactionClient);
    expect(db.transaction).toHaveBeenCalledTimes(2);
    expect(db.transaction.mock.calls.map((call) => call[1])).toEqual([
      {
        isolationLevel: 'Serializable',
        maxWait: 5_000,
        timeout: 10_000,
      },
      {
        isolationLevel: 'Serializable',
        maxWait: 5_000,
        timeout: 10_000,
      },
    ]);
    expect(db.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });

  it('checks ticket and event capacity before creating a PENDING hold', async () => {
    const now = new Date('2026-07-19T04:00:00.000Z');
    const ticketFull = createTx({
      ticket: generalTicket(),
      occupancy: occupied(5, pendingAda.ticketTypeId),
    });

    await expect(
      createRegistrationInInventoryTransaction(ticketFull.tx, {
        now,
        requireTicketSalesOpen: true,
        data: pendingAda,
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'TICKET_SOLD_OUT',
      })
    );
    expectDeniedRegistrationPersist(
      ticketFull.create,
      ticketFull.updateMany,
      pendingAda.email,
    );

    const eventFull = createTx({
      ticket: generalTicket(),
      occupancy: [
        ...occupied(2, pendingAda.ticketTypeId),
        ...occupied(8, 'community'),
      ],
    });

    await expect(
      createRegistrationInInventoryTransaction(eventFull.tx, {
        now,
        requireTicketSalesOpen: true,
        data: pendingAda,
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'EVENT_SOLD_OUT',
      })
    );
    expectDeniedRegistrationPersist(
      eventFull.create,
      eventFull.updateMany,
      pendingAda.email,
    );
    expect(eventFull.count).toHaveBeenCalledWith({
      where: occupyingInventoryWhere({ ticketTypeId: pendingAda.ticketTypeId }, now),
    });
    expect(eventFull.count).toHaveBeenCalledWith({
      where: occupyingInventoryWhere({ eventId: pendingAda.eventId }, now),
    });

    const available = createTx({
      ticket: generalTicket(),
      occupancy: [
        ...occupied(4, pendingAda.ticketTypeId),
        ...occupied(5, 'community'),
      ],
    });
    await expect(
      createRegistrationInInventoryTransaction(available.tx, {
        now,
        requireTicketSalesOpen: true,
        data: pendingAda,
      })
    ).resolves.toEqual({ id: 'registration-1', status: 'PENDING' });
    expect(available.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'PENDING',
        inventoryExpiresAt: inventoryReservationExpiresAt(now),
      }),
    });
  });

  it('rejects the last seat when the serialized count is full', async () => {
    const tx = {
      registration: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(5),
        create: vi.fn(),
      },
      ticketType: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ticket-1',
          name: 'General',
          quantity: 5,
          event: {
            id: 'event-1',
            ticketSaleOpen: true,
            totalCapacity: 10,
          },
        }),
      },
    } as unknown as Prisma.TransactionClient;

    await expect(
      createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: true,
        data: {
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          clerkUserId: 'user-2',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
        },
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'TICKET_SOLD_OUT',
      })
    );
    expect(tx.registration.create).not.toHaveBeenCalled();
  });

  it('rejects a seat when total event capacity is full across ticket types', async () => {
    const tx = {
      registration: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(10),
        create: vi.fn(),
      },
      ticketType: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ticket-2',
          name: 'Community',
          quantity: 5,
          event: {
            id: 'event-1',
            ticketSaleOpen: false,
            totalCapacity: 10,
          },
        }),
      },
    } as unknown as Prisma.TransactionClient;

    await expect(
      createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: false,
        data: {
          eventId: 'event-1',
          ticketTypeId: 'ticket-2',
          clerkUserId: 'user-3',
          firstName: 'Katherine',
          lastName: 'Johnson',
          email: 'katherine@example.com',
          status: 'CONFIRMED',
        },
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'EVENT_SOLD_OUT',
      })
    );
    expect(tx.registration.create).not.toHaveBeenCalled();
  });

  it('rejects a ticket that belongs to a different event without persisting PII', async () => {
    const { tx, create, findFirst, updateMany } = createTx({
      findFirstImpl: ({ where }) => {
        const ticket = {
          ...generalTicket({ id: 'ticket-b', event: { id: 'event-b' } }),
          eventId: 'event-b',
        };
        if (where.id !== ticket.id) return null;
        if (where.eventId && where.eventId !== 'event-b') return null;
        return ticket;
      },
    });

    await expect(
      createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: true,
        data: {
          eventId: 'event-a',
          ticketTypeId: 'ticket-b',
          clerkUserId: 'user-hostile',
          firstName: 'Hostile',
          lastName: 'Actor',
          email: 'hostile@example.com',
          status: 'PENDING',
        },
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'TICKET_NOT_FOUND',
      })
    );
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-b', eventId: 'event-a' },
      }),
    );
    expectDeniedRegistrationPersist(create, updateMany, 'hostile@example.com');
  });

  it('rejects a PENDING hold when ticket sales are closed', async () => {
    const { tx, create, count, updateMany } = createTx({
      ticket: generalTicket({ event: { ticketSaleOpen: false } }),
      counts: [0, 0],
    });

    await expect(
      createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: true,
        data: pendingAda,
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'SALES_CLOSED',
      })
    );
    expect(count).not.toHaveBeenCalled();
    expectDeniedRegistrationPersist(create, updateMany, pendingAda.email);
  });

  it('rejects a locked ladder tier before creating a registration', async () => {
    const now = new Date('2026-07-19T04:00:00.000Z');
    const vip = generalTicket({
      id: 'vip',
      name: 'VIP',
      quantity: 10,
      tierGroup: 'general',
      tierOrder: 2,
      tierProgressionRule: 'SOLD_OUT',
    });
    const { tx, create, findMany, updateMany } = createTx({
      ticket: vip,
      occupancy: occupied(1, 'early'),
      ladder: [
        {
          id: 'early',
          eventId: 'event-1',
          name: 'Early',
          quantity: 5,
          tierGroup: 'general',
          tierOrder: 1,
          tierProgressionRule: 'SOLD_OUT',
          saleStartsAt: null,
          saleEndsAt: null,
        },
        {
          id: 'vip',
          eventId: 'event-1',
          name: 'VIP',
          quantity: 10,
          tierGroup: 'general',
          tierOrder: 2,
          tierProgressionRule: 'SOLD_OUT',
          saleStartsAt: null,
          saleEndsAt: null,
        },
        {
          id: 'other-event-early',
          eventId: 'event-2',
          name: 'Other Early',
          quantity: 5,
          tierGroup: 'general',
          tierOrder: 1,
          tierProgressionRule: 'SOLD_OUT',
          saleStartsAt: null,
          saleEndsAt: null,
        },
      ],
    });

    await expect(
      createRegistrationInInventoryTransaction(tx, {
        now,
        requireTicketSalesOpen: true,
        data: {
          ...pendingAda,
          ticketTypeId: 'vip',
        },
      })
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'TIER_LOCKED',
      })
    );
    expect(findMany).toHaveBeenCalledWith({
      where: { eventId: 'event-1', tierGroup: 'general' },
      select: {
        id: true,
        name: true,
        quantity: true,
        tierGroup: true,
        tierOrder: true,
        tierProgressionRule: true,
        saleStartsAt: true,
        saleEndsAt: true,
      },
      orderBy: { tierOrder: 'asc' },
    });
    expectDeniedRegistrationPersist(create, updateMany, pendingAda.email);
  });
});


describe('standalone sale windows (#523)', () => {
  const now = new Date('2026-11-30T12:00:00.000Z');
  const before = new Date(now.getTime() - 1);
  const after = new Date(now.getTime() + 1);

  it.each([
    ['not started', after, null],
    ['ended', null, before],
    ['inverted', after, before],
  ])('rejects a %s window with SALES_CLOSED before creating a hold', async (_, saleStartsAt, saleEndsAt) => {
    const { tx, create } = createTx({ ticket: generalTicket({ saleStartsAt, saleEndsAt }) });
    await expect(createRegistrationInInventoryTransaction(tx, {
      clock: () => now, now, requireTicketSalesOpen: true, data: pendingAda,
    })).rejects.toMatchObject({
      code: 'SALES_CLOSED',
      message: 'Ticket sales are not open for this ticket type',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['unbounded', null, null],
    ['start only', before, null],
    ['end only', null, after],
    ['zero-length at now', now, now],
  ])('creates a hold for an eligible %s window', async (_, saleStartsAt, saleEndsAt) => {
    const { tx, create } = createTx({ ticket: generalTicket({ saleStartsAt, saleEndsAt }) });
    await createRegistrationInInventoryTransaction(tx, {
      clock: () => now, now, requireTicketSalesOpen: true, data: pendingAda,
    });
    expect(create).toHaveBeenCalledWith({ data: {
      ...pendingAda, inventoryExpiresAt: inventoryReservationExpiresAt(now),
    } });
  });

  it.each([false, undefined])('preserves non-public creation when requireTicketSalesOpen is %s', async (requireTicketSalesOpen) => {
    const { tx, create } = createTx({ ticket: generalTicket({
      saleStartsAt: after, saleEndsAt: before, event: { ticketSaleOpen: false },
    }) });
    await createRegistrationInInventoryTransaction(tx, {
      clock: () => now, now, requireTicketSalesOpen, data: { ...pendingAda, status: 'CONFIRMED' },
    });
    expect(create).toHaveBeenCalledWith({ data: {
      ...pendingAda, status: 'CONFIRMED', inventoryExpiresAt: null,
    } });
  });
});


describe("bounded pending holds (#524)", () => {
  it("releases legacy long invoice and group holds at one hour, retains fresh and paid seats, and is idempotent", async () => {
    const now = new Date("2026-07-19T04:00:00.000Z");
    const deadline = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const rows = [
      inventoryRow("invoice", { inventoryExpiresAt: deadline }),
      inventoryRow("group", { inventoryExpiresAt: deadline }),
      inventoryRow("fresh", { createdAt: new Date(now.getTime() - 60 * 60 * 1000 + 1), inventoryExpiresAt: deadline }),
      ...["CONFIRMED", "CHECKED_IN", "GROUP_RESERVED", "DISPUTED"].map(status => inventoryRow(status, { status, inventoryExpiresAt: deadline })),
    ];
    db.updateMany.mockImplementation(async ({ where, data }) => {
      let count = 0;
      for (const row of rows) {
        if (matchesWhere(row, where)) { Object.assign(row, data); count++; }
      }
      return { count };
    });
    expect(rows.filter(row => matchesWhere(row, occupyingInventoryWhere({}, now))).map(row => row.id)).toEqual(["fresh", "CONFIRMED", "CHECKED_IN", "GROUP_RESERVED", "DISPUTED"]);
    await expect(cleanupExpiredPendingRegistrations({}, now)).resolves.toBe(2);
    await expect(cleanupExpiredPendingRegistrations({}, now)).resolves.toBe(0);
    expect(rows.map(row => row.status)).toEqual(["CANCELLED", "CANCELLED", "PENDING", "CONFIRMED", "CHECKED_IN", "GROUP_RESERVED", "DISPUTED"]);
  });
});
