/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  runInventoryTransaction,
} from '@/app/(public)/events/[eventSlug]/register/inventory';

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
    db.updateMany.mockResolvedValue({ count: 3 });
    const now = new Date('2026-07-19T04:00:00.000Z');

    await expect(
      cleanupExpiredPendingRegistrations({ eventId: 'event-1' }, now)
    ).resolves.toBe(3);

    expect(db.updateMany).toHaveBeenCalledWith({
      where: {
        eventId: 'event-1',
        status: 'PENDING',
        OR: [
          { inventoryExpiresAt: { lte: now } },
          {
            inventoryExpiresAt: null,
            createdAt: { lte: new Date('2026-07-19T03:15:00.000Z') },
          },
        ],
      },
      data: { status: 'CANCELLED' },
    });
    expect(db.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });
});

describe('derived inventory counts', () => {
  it('separates paid sales from active checkout holds', async () => {
    db.groupBy
      .mockResolvedValueOnce([
        { ticketTypeId: 'general', _count: { _all: 7 } },
      ])
      .mockResolvedValueOnce([
        { ticketTypeId: 'general', _count: { _all: 2 } },
        { ticketTypeId: 'vip', _count: { _all: 1 } },
      ]);

    const counts = await getTicketInventoryCounts(
      [
        { id: 'general', quantity: 10 },
        { id: 'vip', quantity: 1 },
      ],
      { eventId: 'event-1' },
      new Date('2026-07-19T04:00:00.000Z')
    );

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
    expect(db.transaction.mock.calls[0][1]).toMatchObject({
      isolationLevel: 'Serializable',
    });
    expect(db.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });

  it('checks ticket and event capacity before creating a PENDING hold', async () => {
    const now = new Date('2026-07-19T04:00:00.000Z');
    const registration = { id: 'registration-1', status: 'PENDING' };
    const tx = {
      registration: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(9),
        create: vi.fn().mockResolvedValue(registration),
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
        now,
        requireTicketSalesOpen: true,
        data: {
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          clerkUserId: 'user-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          status: 'PENDING',
        },
      })
    ).resolves.toBe(registration);

    expect(tx.registration.create).toHaveBeenCalledWith({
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
});
