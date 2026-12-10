/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #410 discount cap. Each case names one property of assertDiscountUsable
 * or of the inventory write that calls it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import {
  assertDiscountUsable,
  DiscountNotUsableError,
  type DiscountUsageClient,
  type UsableDiscount,
} from '@/lib/discount-usage';
import { createRegistrationInInventoryTransaction } from '@/lib/inventory/transactions';
import { occupyingInventoryWhere } from '@/lib/inventory/reservations';

const NOW = new Date('2026-11-25T12:00:00.000Z');

function row(overrides: Partial<UsableDiscount> = {}): UsableDiscount {
  return {
    id: 'disc-1',
    code: 'SAVE25',
    eventId: 'event-1',
    discountPercent: 25,
    discountAmount: null,
    maxUses: 1,
    expiresAt: null,
    ...overrides,
  };
}

function client(options: {
  discount?: UsableDiscount | null;
  occupied?: number;
  findFirst?: (args: Prisma.DiscountCodeFindFirstArgs) => Promise<UsableDiscount | null>;
  count?: (args: Prisma.RegistrationCountArgs) => Promise<number>;
}) {
  const findFirst = vi.fn(async (args: Prisma.DiscountCodeFindFirstArgs) => {
    if (options.findFirst) return options.findFirst(args);
    return options.discount === undefined ? row() : options.discount;
  });
  const count = vi.fn(async (args: Prisma.RegistrationCountArgs) => {
    if (options.count) return options.count(args);
    return options.occupied ?? 0;
  });
  const db = {
    discountCode: { findFirst },
    registration: { count },
  } as unknown as DiscountUsageClient;
  return { db, findFirst, count };
}

describe('assertDiscountUsable', () => {
  it('returns null and does not query when no code was requested', async () => {
    const { db, findFirst, count } = client({});
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: '  ', code: '' }),
    ).resolves.toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it('rejects a blank event id before querying', async () => {
    const { db, findFirst } = client({});
    await expect(
      assertDiscountUsable(db, {
        eventId: '   ',
        discountCodeId: 'disc-1',
        now: NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({
      code: 'NOT_FOUND',
      message: 'Discount code not found',
    }));
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('rejects a code that is not in this event (scope)', async () => {
    const { db, count } = client({ discount: null });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', code: 'save25', now: NOW }),
    ).rejects.toEqual(expect.objectContaining({
      name: 'DiscountNotUsableError',
      code: 'NOT_FOUND',
      message: 'Discount code not found',
    }));
    expect(count).not.toHaveBeenCalled();
  });

  it('rejects a row whose eventId does not match the requested event', async () => {
    const { db, count } = client({
      findFirst: async () => row({ eventId: 'event-other' }),
    });
    await expect(
      assertDiscountUsable(db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(DiscountNotUsableError);
    expect(count).not.toHaveBeenCalled();
  });

  it('looks up a free-text code by the uppercased value and the event', async () => {
    const { db, findFirst } = client({ discount: row({ maxUses: null }) });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', code: '  save25  ', now: NOW }),
    ).resolves.toEqual(expect.objectContaining({ id: 'disc-1' }));
    expect(findFirst).toHaveBeenCalledWith({
      where: { code: 'SAVE25', eventId: 'event-1' },
      select: expect.objectContaining({ id: true, maxUses: true, expiresAt: true }),
    });
  });

  it('rejects an expired code before counting uses', async () => {
    const { db, count } = client({
      discount: row({ expiresAt: new Date('2026-11-25T11:59:59.000Z'), maxUses: 5 }),
    });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: 'disc-1', now: NOW }),
    ).rejects.toEqual(expect.objectContaining({
      code: 'EXPIRED',
      message: 'This discount code has expired',
    }));
    expect(count).not.toHaveBeenCalled();
  });

  it('rejects a corrupt expiry instead of treating it as open', async () => {
    const { db, count } = client({
      discount: row({ expiresAt: new Date('not-a-date'), maxUses: null }),
    });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: 'disc-1', now: NOW }),
    ).rejects.toEqual(expect.objectContaining({ code: 'EXPIRED' }));
    expect(count).not.toHaveBeenCalled();
  });

  it('allows a code whose expiry is exactly now', async () => {
    const { db } = client({
      discount: row({ expiresAt: NOW, maxUses: null }),
    });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: 'disc-1', now: NOW }),
    ).resolves.toEqual(expect.objectContaining({ id: 'disc-1' }));
  });

  it('does not count when maxUses is null (no cap configured)', async () => {
    const { db, count } = client({ discount: row({ maxUses: null }) });
    await expect(
      assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: 'disc-1', now: NOW }),
    ).resolves.toEqual(expect.objectContaining({ maxUses: null }));
    expect(count).not.toHaveBeenCalled();
  });

  it('rejects a non-positive or non-integer cap instead of treating it as unlimited', async () => {
    for (const maxUses of [0, -1, 1.5]) {
      const { db, count } = client({ discount: row({ maxUses }) });
      await expect(
        assertDiscountUsable(db, { eventId: 'event-1', discountCodeId: 'disc-1', now: NOW }),
      ).rejects.toEqual(expect.objectContaining({ code: 'USAGE_LIMIT' }));
      expect(count).not.toHaveBeenCalled();
    }
  });

  it('rejects the single registration that would exceed maxUses', async () => {
    const { db } = client({ occupied: 1, discount: row({ maxUses: 1 }) });
    await expect(
      assertDiscountUsable(db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        seats: 1,
        now: NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({
      code: 'USAGE_LIMIT',
      message: 'This discount code has reached its usage limit',
    }));
  });

  it('allows a single registration when one use remains', async () => {
    const { db } = client({ occupied: 1, discount: row({ maxUses: 2 }) });
    await expect(
      assertDiscountUsable(db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        now: NOW,
      }),
    ).resolves.toEqual(expect.objectContaining({ id: 'disc-1' }));
  });

  it('counts every group seat against the same cap', async () => {
    const blocked = client({ occupied: 1, discount: row({ maxUses: 2 }) });
    await expect(
      assertDiscountUsable(blocked.db, {
        eventId: 'event-1',
        code: 'SAVE25',
        seats: 2,
        now: NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({
      code: 'USAGE_LIMIT',
      message: 'Discount code does not have enough uses remaining',
    }));

    const allowed = client({ occupied: 0, discount: row({ maxUses: 2 }) });
    await expect(
      assertDiscountUsable(allowed.db, {
        eventId: 'event-1',
        code: 'SAVE25',
        seats: 2,
        now: NOW,
      }),
    ).resolves.toEqual(expect.objectContaining({ id: 'disc-1' }));
  });

  it('counts with the ticket occupancy predicate scoped to this code', async () => {
    const { db, count } = client({ occupied: 0, discount: row({ maxUses: 3 }) });
    await assertDiscountUsable(db, {
      eventId: 'event-1',
      discountCodeId: 'disc-1',
      now: NOW,
    });
    expect(count).toHaveBeenCalledWith({
      where: {
        discountCodeId: 'disc-1',
        ...occupyingInventoryWhere({}, NOW),
      },
    });
  });

  it('fails closed when the occupancy count cannot be evaluated', async () => {
    const missing = client({
      discount: row({ maxUses: 1 }),
      count: async () => undefined as unknown as number,
    });
    await expect(
      assertDiscountUsable(missing.db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        now: NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: 'USAGE_LIMIT' }));

    const exploded = client({
      discount: row({ maxUses: 1 }),
      count: async () => {
        throw new Error('count unavailable');
      },
    });
    await expect(
      assertDiscountUsable(exploded.db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        now: NOW,
      }),
    ).rejects.toThrow('count unavailable');
  });

  it('fails closed when seats is not a positive integer', async () => {
    const { db, findFirst } = client({});
    await expect(
      assertDiscountUsable(db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        seats: 0,
        now: NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: 'USAGE_LIMIT' }));
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('fails closed when now cannot be evaluated', async () => {
    const { db, findFirst } = client({});
    await expect(
      assertDiscountUsable(db, {
        eventId: 'event-1',
        discountCodeId: 'disc-1',
        now: new Date('not-a-date'),
      }),
    ).rejects.toEqual(expect.objectContaining({ code: 'EXPIRED' }));
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('createRegistrationInInventoryTransaction discount cap', () => {
  const calls: string[] = [];

  function txFor(occupied: number) {
    calls.length = 0;
    return {
      discountCode: {
        findFirst: vi.fn(async () => {
          calls.push('discount.findFirst');
          return row();
        }),
      },
      registration: {
        updateMany: vi.fn(async () => {
          calls.push('registration.updateMany');
          return { count: 0 };
        }),
        count: vi.fn(async () => {
          calls.push('registration.count');
          return occupied;
        }),
        create: vi.fn(async () => {
          calls.push('registration.create');
          return { id: 'registration-1', status: 'CONFIRMED' };
        }),
      },
      ticketType: {
        findFirst: vi.fn(async () => {
          calls.push('ticket.findFirst');
          return {
            id: 'ticket-1',
            name: 'General',
            quantity: 10,
            tierGroup: null,
            event: { id: 'event-1', ticketSaleOpen: true, totalCapacity: 100 },
          };
        }),
        findMany: vi.fn(async () => []),
      },
    } as unknown as Prisma.TransactionClient;
  }

  beforeEach(() => {
    calls.length = 0;
  });

  it('does not insert when the code is already at maxUses', async () => {
    const tx = txFor(1);
    await expect(
      createRegistrationInInventoryTransaction(tx, {
        now: NOW,
        requireTicketSalesOpen: true,
        data: {
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          discountCodeId: 'disc-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          status: 'CONFIRMED',
        },
      }),
    ).rejects.toEqual(expect.objectContaining({
      name: 'DiscountNotUsableError',
      code: 'USAGE_LIMIT',
    }));
    expect(tx.registration.create).not.toHaveBeenCalled();
    expect(tx.registration.updateMany).not.toHaveBeenCalled();
    expect(calls[0]).toBe('discount.findFirst');
  });

  it('inserts only after the occupancy count passes', async () => {
    const tx = txFor(0);
    await expect(
      createRegistrationInInventoryTransaction(tx, {
        now: NOW,
        requireTicketSalesOpen: true,
        data: {
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          discountCodeId: 'disc-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          status: 'CONFIRMED',
        },
      }),
    ).resolves.toEqual(expect.objectContaining({ id: 'registration-1' }));
    const createAt = calls.indexOf('registration.create');
    const countAt = calls.indexOf('registration.count');
    expect(countAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(countAt);
  });

  it.each(['   ', 123])('rejects malformed discount ids before any inventory write: %s', async discountCodeId => {
    const tx = txFor(0);
    await expect(createRegistrationInInventoryTransaction(tx, {
      now: NOW,
      data: { eventId: 'event-1', ticketTypeId: 'ticket-1', firstName: 'Test', lastName: 'Buyer',
        email: 'buyer@example.test', discountCodeId: discountCodeId as string },
    })).rejects.toEqual(expect.objectContaining({
      name: 'DiscountNotUsableError', code: 'NOT_FOUND', message: 'Discount code not found',
    }));
    expect(calls).toEqual([]);
  });

  it('does not look up a discount when the registration has none', async () => {
    const tx = txFor(0);
    await createRegistrationInInventoryTransaction(tx, {
      now: NOW,
      requireTicketSalesOpen: true,
      data: {
        eventId: 'event-1',
        ticketTypeId: 'ticket-1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        status: 'CONFIRMED',
      },
    });
    expect(tx.discountCode.findFirst).not.toHaveBeenCalled();
    expect(tx.registration.create).toHaveBeenCalledTimes(1);
  });
});
