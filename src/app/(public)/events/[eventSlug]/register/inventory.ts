/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { Prisma } from '@prisma/client';
import { type Registration } from '@prisma/client';
import { prisma } from '@/lib/db';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import {
  activePendingWhere,
  cleanupExpiredPendingRegistrationsWithClient,
  createRegistrationWithInventoryClient,
  INVENTORY_SOLD_STATUSES,
  runInventoryTransactionWithClient,
  type CreateRegistrationWithInventoryInput,
  type InventoryScope,
} from './inventory-core';

export {
  checkoutExpiresAtFromReservation,
  checkoutSessionExpiresAt,
  createRegistrationInInventoryTransaction,
  effectiveInventoryExpiresAt,
  expiredPendingWhere,
  hasActiveInventoryReservation,
  inventoryReservationExpiresAt,
  INVENTORY_SOLD_STATUSES,
  isInventorySerializationFailure,
  occupyingInventoryWhere,
  TicketInventoryError,
  type CreateRegistrationWithInventoryInput,
  type InventoryScope,
} from './inventory-core';

export interface TicketInventoryCount {
  sold: number;
  held: number;
  occupied: number;
  remaining: number;
}

export async function cleanupExpiredPendingRegistrations(
  scope: InventoryScope = {},
  now: Date = new Date(),
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  const expired = await cleanupExpiredPendingRegistrationsWithClient(
    tx,
    scope,
    now,
  );
  if (expired > 0) invalidatePublicTicketRemainingCounts();
  return expired;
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

export async function runInventoryTransaction<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const result = await runInventoryTransactionWithClient(prisma, operation);
  invalidatePublicTicketRemainingCounts();
  return result;
}

export async function createRegistrationWithInventory(
  input: CreateRegistrationWithInventoryInput
): Promise<Registration> {
  const registration = await createRegistrationWithInventoryClient(prisma, input);
  invalidatePublicTicketRemainingCounts();
  return registration;
}
