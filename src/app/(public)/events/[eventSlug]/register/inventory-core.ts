/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type Registration } from '@prisma/client';
import {
  inSaleWindow,
  isTicketTypePurchasableOnLadder,
  type LadderInventoryTicket,
  type TierProgressionRule,
} from '@/lib/ticket-tiers';

import { UNPAID_ORDER_HOLD_MS, effectiveInventoryExpiresAt, inventoryHoldCutoffs, pendingHoldWindows, type StripeInvoiceHoldOrder } from '@/lib/ticketing/inventory-policy';

export { effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';

const CHECKOUT_MINIMUM_LIFETIME_MS = 32 * 60 * 1000;
const CHECKOUT_EXPIRY_BUCKET_MS = 5 * 60 * 1000;
const WEBHOOK_GRACE_MS = 10 * 60 * 1000;
const MAX_SERIALIZATION_ATTEMPTS = 4;

export const INVENTORY_SOLD_STATUSES = [
  'GROUP_RESERVED',
  'CONFIRMED',
  'CHECKED_IN',
  'DISPUTED',
] as const;

export interface InventoryScope {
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
      | 'EVENT_SOLD_OUT'
      | 'TIER_LOCKED',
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

export function hasActiveInventoryReservation(
  registration: {
    status: string;
    createdAt: Date;
    inventoryExpiresAt: Date | null;
    ticketOrder?: StripeInvoiceHoldOrder;
  },
  now: Date = new Date()
): boolean {
  return (
    registration.status === 'PENDING' &&
    effectiveInventoryExpiresAt(registration) > now
  );
}

// Mirrors holdsUntilStripeInvoiceDue for queries: a sent Stripe invoice is
// exempt from the unpaid-order ceiling until its own stored expiry.
function stripeInvoiceHoldWhere(now: Date) {
  return {
    inventoryExpiresAt: { gt: now },
    ticketOrder: { is: { stripeInvoiceId: { not: null }, paymentStatus: 'PENDING' as const } },
  } satisfies Prisma.RegistrationWhereInput;
}

export function activePendingWhere(now: Date): Prisma.RegistrationWhereInput {
  return {
    status: 'PENDING',
    OR: [
      ...pendingHoldWindows(now).map(window => ({
        createdAt: { gt: window.createdAfter },
        inventoryExpiresAt: window.expiresAfter ? { gt: window.expiresAfter } : null,
      })),
      stripeInvoiceHoldWhere(now),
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
      { createdAt: { lte: inventoryHoldCutoffs(now).unpaidHoldCutoff } },
      {
        inventoryExpiresAt: null,
        createdAt: { lte: inventoryHoldCutoffs(now).legacyHoldCutoff },
      },
    ],
    // AND keeps this clause from colliding with callers that spread a NOT.
    AND: [{ NOT: stripeInvoiceHoldWhere(now) }],
  };
}

type InventoryRegistrationClient = Pick<
  Prisma.TransactionClient,
  'registration'
>;

export async function cleanupExpiredPendingRegistrationsWithClient(
  tx: InventoryRegistrationClient,
  scope: InventoryScope = {},
  now: Date = new Date()
): Promise<number> {
  const result = await tx.registration.updateMany({
    // Expired single-card PENDING rows are non-occupying but recoverable.
    // CANCELLED remains reserved for explicit/demo cancellation.
    where: { ...expiredPendingWhere(scope, now), NOT: { ticketOrderId: null, groupSeat: null } },
    data: { status: 'CANCELLED' },
  });
  return result.count;
}

function serializationCandidate(error: object): {
  code?: unknown;
  message?: unknown;
  name?: unknown;
  cause?: unknown;
  kind?: unknown;
} {
  return error as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
    cause?: unknown;
    kind?: unknown;
  };
}

/**
 * Retry serializable inventory conflicts and deadlocks so the losing transaction rechecks capacity
 * instead of surfacing a driver error. Recognize PostgreSQL 40001/40P01 through Prisma 7
 * DriverAdapterError TransactionWriteConflict or wrapped P2034, bound retries by
 * MAX_SERIALIZATION_ATTEMPTS, and exclude unrelated errors.
 */
export function isInventorySerializationFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 4 && current && typeof current === 'object' && !seen.has(current);
    depth += 1
  ) {
    seen.add(current);
    if (
      current instanceof Prisma.PrismaClientKnownRequestError &&
      current.code === 'P2034'
    ) {
      return true;
    }
    const candidate = serializationCandidate(current);
    if (
      candidate.code === 'P2034' ||
      candidate.code === '40001' ||
      candidate.code === '40P01'
    ) {
      return true;
    }
    if (candidate.kind === 'TransactionWriteConflict') return true;
    if (
      candidate.name === 'DriverAdapterError' &&
      candidate.message === 'TransactionWriteConflict'
    ) {
      return true;
    }
    if (typeof candidate.message === 'string') {
      if (candidate.message.includes('could not serialize access')) return true;
      if (
        candidate.message ===
        'Transaction failed due to a write conflict or a deadlock. Please retry your transaction'
      ) {
        return true;
      }
    }
    current = candidate.cause;
  }
  return false;
}

interface InventoryTransactionRunner {
  $transaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
    options: {
      isolationLevel: Prisma.TransactionIsolationLevel;
      maxWait: number;
      timeout: number;
    }
  ): Promise<T>;
}

export async function runInventoryTransactionWithClient<T>(
  client: InventoryTransactionRunner,
  operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_SERIALIZATION_ATTEMPTS; attempt += 1) {
    try {
      return await client.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5_000,
        timeout: 10_000,
      });
    } catch (error) {
      if (
        !isInventorySerializationFailure(error) ||
        attempt === MAX_SERIALIZATION_ATTEMPTS
      ) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 20));
    }
  }

  throw new Error('Inventory transaction retry loop exited unexpectedly');
}

export interface CreateRegistrationWithInventoryInput {
  data: Prisma.RegistrationUncheckedCreateInput;
  requireTicketSalesOpen?: boolean;
  clock?: () => Date;
  now?: Date;
}

export async function createRegistrationInInventoryTransaction(
  tx: Prisma.TransactionClient,
  input: CreateRegistrationWithInventoryInput
): Promise<Registration> {
  const reservationAttemptNow = input.clock?.() ?? new Date();
  const now = input.now ?? reservationAttemptNow;
  const eventId = input.data.eventId;
  const ticketTypeId = input.data.ticketTypeId;

  // Enforce discount capacity before inventory writes. Import discount-usage dynamically to avoid its
  // occupancy-predicate cycle with this module, letting import failures reject the transaction.
  const discountCodeId = input.data.discountCodeId;
  if (typeof discountCodeId === 'string' && discountCodeId.trim()) {
    const { assertDiscountUsable } = await import('@/lib/discount-usage');
    await assertDiscountUsable(tx, {
      eventId,
      discountCodeId,
      seats: 1,
      now,
    });
  } else if (discountCodeId != null && discountCodeId !== '') {
    const { DiscountNotUsableError } = await import('@/lib/discount-usage');
    throw new DiscountNotUsableError('NOT_FOUND', 'Discount code not found');
  }

  await cleanupExpiredPendingRegistrationsWithClient(tx, { ticketTypeId }, now);

  const ticketType = await tx.ticketType.findFirst({
    where: { id: ticketTypeId, eventId },
    select: {
      id: true,
      name: true,
      quantity: true,
      tierGroup: true,
      tierOrder: true,
      tierProgressionRule: true,
      saleStartsAt: true,
      saleEndsAt: true,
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
  // Public purchases must recheck standalone dates at reservation time, including direct ticket IDs.
  // Ladder tiers retain their progression rules below; administrative grants do not require sales open.
  if (
    input.requireTicketSalesOpen &&
    !ticketType.tierGroup &&
    !inSaleWindow(ticketType, reservationAttemptNow)
  ) {
    throw new TicketInventoryError(
      'SALES_CLOSED',
      'Ticket sales are not open for this ticket type'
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

  // Reject locked ladder tiers inside the serializable transaction so concurrent last-seat rollover
  // and direct requests cannot bypass availability rules.
  if (ticketType.tierGroup) {
    const ladderMembers = await tx.ticketType.findMany({
      where: { eventId, tierGroup: ticketType.tierGroup },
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
    const occupiedByType = await Promise.all(
      ladderMembers.map(async (member) => {
        const occupied =
          member.id === ticketTypeId
            ? ticketOccupied
            : await tx.registration.count({
                where: occupyingInventoryWhere({ ticketTypeId: member.id }, now),
              });
        return [member.id, occupied] as const;
      })
    );
    const occupiedMap = new Map(occupiedByType);
    const ladderInput: LadderInventoryTicket[] = ladderMembers.map((member) => ({
      id: member.id,
      name: member.name,
      quantity: member.quantity,
      tierGroup: member.tierGroup,
      tierOrder: member.tierOrder,
      tierProgressionRule: member.tierProgressionRule as TierProgressionRule | null,
      saleStartsAt: member.saleStartsAt,
      saleEndsAt: member.saleEndsAt,
      occupied: occupiedMap.get(member.id) ?? 0,
    }));
    if (!isTicketTypePurchasableOnLadder(ladderInput, ticketTypeId, now)) {
      throw new TicketInventoryError(
        'TIER_LOCKED',
        `"${ticketType.name}" is not the active tier in its ladder`
      );
    }
  }

  const status = input.data.status ?? 'CONFIRMED';
  return tx.registration.create({
    data: {
      ...input.data,
      inventoryExpiresAt:
        status === 'PENDING'
          ? new Date(Math.min(
              new Date(input.data.inventoryExpiresAt ?? inventoryReservationExpiresAt(now)).getTime(),
              now.getTime() + UNPAID_ORDER_HOLD_MS,
            ))
          : null,
    },
  });
}

export async function createRegistrationWithInventoryClient(
  client: InventoryTransactionRunner,
  input: CreateRegistrationWithInventoryInput
): Promise<Registration> {
  return runInventoryTransactionWithClient(client, (tx) =>
    createRegistrationInInventoryTransaction(tx, input)
  );
}
