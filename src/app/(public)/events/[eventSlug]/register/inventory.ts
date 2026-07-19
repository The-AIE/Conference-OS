/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Prisma, type Registration } from '@prisma/client';
import { prisma } from '@/lib/db';

const CHECKOUT_MINIMUM_LIFETIME_MS = 32 * 60 * 1000;
const CHECKOUT_EXPIRY_BUCKET_MS = 5 * 60 * 1000;
const WEBHOOK_GRACE_MS = 10 * 60 * 1000;
const LEGACY_PENDING_HOLD_MS = 45 * 60 * 1000;
const MAX_SERIALIZATION_ATTEMPTS = 4;

export const INVENTORY_SOLD_STATUSES = ['CONFIRMED', 'CHECKED_IN'] as const;

export interface TicketInventoryCount {
  sold: number;
  held: number;
  occupied: number;
  remaining: number;
}

interface InventoryScope {
  eventId?: string;
  ticketTypeId?: string;
}

export class TicketInventoryError extends Error {
  constructor(
    public readonly code:
      | 'EVENT_NOT_FOUND'
      | 'SALES_CLOSED'
      | 'TICKET_NOT_FOUND'
      | 'TICKET_SOLD_OUT'
      | 'EVENT_SOLD_OUT',
    message: string
  ) {
    super(message);
    this.name = 'TicketInventoryError';
  }
}

export function checkoutSessionExpiresAt(now: Date): Date {
  const minimum = now.getTime() + CHECKOUT_MINIMUM_LIFETIME_MS;
  return new Date(
    Math.ceil(minimum / CHECKOUT_EXPIRY_BUCKET_MS) * CHECKOUT_EXPIRY_BUCKET_MS
  );
}

export function inventoryReservationExpiresAt(now: Date): Date {
  return new Date(checkoutSessionExpiresAt(now).getTime() + WEBHOOK_GRACE_MS);
}

export function checkoutExpiresAtFromReservation(
  inventoryExpiresAt: Date
): Date {
  return new Date(inventoryExpiresAt.getTime() - WEBHOOK_GRACE_MS);
}

export function effectiveInventoryExpiresAt(registration: {
  createdAt: Date;
  inventoryExpiresAt: Date | null;
}): Date {
  return (
    registration.inventoryExpiresAt ??
    new Date(registration.createdAt.getTime() + LEGACY_PENDING_HOLD_MS)
  );
}

export function hasActiveInventoryReservation(
  registration: {
    status: string;
    createdAt: Date;
    inventoryExpiresAt: Date | null;
  },
  now: Date = new Date()
): boolean {
  return (
    registration.status === 'PENDING' &&
    effectiveInventoryExpiresAt(registration) > now
  );
}

function activePendingWhere(now: Date): Prisma.RegistrationWhereInput {
  return {
    status: 'PENDING',
    OR: [
      { inventoryExpiresAt: { gt: now } },
      {
        inventoryExpiresAt: null,
        createdAt: { gt: new Date(now.getTime() - LEGACY_PENDING_HOLD_MS) },
      },
    ],
  };
}

export function occupyingInventoryWhere(
  scope: InventoryScope,
  now: Date = new Date()
): Prisma.RegistrationWhereInput {
  return {
    ...scope,
    OR: [
      { status: { in: [...INVENTORY_SOLD_STATUSES] } },
      activePendingWhere(now),
    ],
  };
}

export function expiredPendingWhere(
  scope: InventoryScope,
  now: Date = new Date()
): Prisma.RegistrationWhereInput {
  return {
    ...scope,
    status: 'PENDING',
    OR: [
      { inventoryExpiresAt: { lte: now } },
      {
        inventoryExpiresAt: null,
        createdAt: { lte: new Date(now.getTime() - LEGACY_PENDING_HOLD_MS) },
      },
    ],
  };
}

export async function cleanupExpiredPendingRegistrations(
  scope: InventoryScope = {},
  now: Date = new Date(),
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  const result = await tx.registration.updateMany({
    where: expiredPendingWhere(scope, now),
    data: { status: 'CANCELLED' },
  });
  return result.count;
}

export async function getTicketInventoryCounts(
  ticketTypes: Array<{ id: string; quantity: number }>,
  scope: Pick<InventoryScope, 'eventId'> = {},
  now: Date = new Date()
): Promise<Map<string, TicketInventoryCount>> {
  const ticketTypeIds = ticketTypes.map((ticket) => ticket.id);
  if (ticketTypeIds.length === 0) return new Map();

  const [soldGroups, heldGroups] = await Promise.all([
    prisma.registration.groupBy({
      by: ['ticketTypeId'],
      where: {
        ...scope,
        ticketTypeId: { in: ticketTypeIds },
        status: { in: [...INVENTORY_SOLD_STATUSES] },
      },
      _count: { _all: true },
    }),
    prisma.registration.groupBy({
      by: ['ticketTypeId'],
      where: {
        ...scope,
        ticketTypeId: { in: ticketTypeIds },
        ...activePendingWhere(now),
      },
      _count: { _all: true },
    }),
  ]);

  const sold = new Map(
    soldGroups.map((group) => [group.ticketTypeId, group._count._all])
  );
  const held = new Map(
    heldGroups.map((group) => [group.ticketTypeId, group._count._all])
  );

  return new Map(
    ticketTypes.map((ticket) => {
      const soldCount = sold.get(ticket.id) ?? 0;
      const heldCount = held.get(ticket.id) ?? 0;
      const occupied = soldCount + heldCount;
      return [
        ticket.id,
        {
          sold: soldCount,
          held: heldCount,
          occupied,
          remaining: Math.max(0, ticket.quantity - occupied),
        },
      ];
    })
  );
}

function isSerializationFailure(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  ) {
    return true;
  }

  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    candidate.code === 'P2034' ||
    candidate.code === '40001' ||
    (typeof candidate.message === 'string' &&
      candidate.message.includes('could not serialize access'))
  );
}

export async function runInventoryTransaction<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_SERIALIZATION_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5_000,
        timeout: 10_000,
      });
    } catch (error) {
      if (!isSerializationFailure(error) || attempt === MAX_SERIALIZATION_ATTEMPTS) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 20));
    }
  }

  throw new Error('Inventory transaction retry loop exited unexpectedly');
}

interface CreateRegistrationWithInventoryInput {
  data: Prisma.RegistrationUncheckedCreateInput;
  requireTicketSalesOpen?: boolean;
  now?: Date;
}

export async function createRegistrationInInventoryTransaction(
  tx: Prisma.TransactionClient,
  input: CreateRegistrationWithInventoryInput
): Promise<Registration> {
  const now = input.now ?? new Date();
  const eventId = input.data.eventId;
  const ticketTypeId = input.data.ticketTypeId;

  await cleanupExpiredPendingRegistrations({ ticketTypeId }, now, tx);

  const ticketType = await tx.ticketType.findFirst({
    where: { id: ticketTypeId, eventId },
    select: {
      id: true,
      name: true,
      quantity: true,
      event: {
        select: {
          id: true,
          ticketSaleOpen: true,
          totalCapacity: true,
        },
      },
    },
  });

  if (!ticketType) {
    throw new TicketInventoryError('TICKET_NOT_FOUND', 'Ticket type not found');
  }
  if (input.requireTicketSalesOpen && !ticketType.event.ticketSaleOpen) {
    throw new TicketInventoryError(
      'SALES_CLOSED',
      'Ticket sales are not open for this event'
    );
  }

  const [ticketOccupied, eventOccupied] = await Promise.all([
    tx.registration.count({
      where: occupyingInventoryWhere({ ticketTypeId }, now),
    }),
    ticketType.event.totalCapacity == null
      ? Promise.resolve(0)
      : tx.registration.count({
          where: occupyingInventoryWhere({ eventId }, now),
        }),
  ]);

  if (ticketOccupied >= ticketType.quantity) {
    throw new TicketInventoryError(
      'TICKET_SOLD_OUT',
      `"${ticketType.name}" is sold out`
    );
  }
  if (
    ticketType.event.totalCapacity != null &&
    eventOccupied >= ticketType.event.totalCapacity
  ) {
    throw new TicketInventoryError(
      'EVENT_SOLD_OUT',
      'This event has reached its total capacity'
    );
  }

  const status = input.data.status ?? 'CONFIRMED';
  return tx.registration.create({
    data: {
      ...input.data,
      inventoryExpiresAt:
        status === 'PENDING'
          ? input.data.inventoryExpiresAt ?? inventoryReservationExpiresAt(now)
          : null,
    },
  });
}

export async function createRegistrationWithInventory(
  input: CreateRegistrationWithInventoryInput
): Promise<Registration> {
  return runInventoryTransaction((tx) =>
    createRegistrationInInventoryTransaction(tx, input)
  );
}
