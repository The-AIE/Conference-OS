/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { retrySerializationConflict, isDriverSerializationConflict } from '@/lib/serializable-retry-policy';
import { Prisma, type Registration } from '@prisma/client';
import {
  inSaleWindow,
  isTicketTypePurchasableOnLadder,
  type LadderInventoryTicket,
  type TierProgressionRule,
} from '@/lib/ticket-tiers';

import { type InventoryReservation, reservationHoldWindows, STRIPE_INVOICE_ORDER_WHERE, STRIPE_INVOICE_OPEN_HOLD_UNTIL, UNPAID_ORDER_HOLD_MS, effectiveInventoryExpiresAt, inventoryHoldCutoffs, pendingHoldWindows } from '@/lib/ticketing/inventory-policy';

import { invoiceDueDateHoldsEnabled } from '@/lib/ticketing/invoice-due-holds';

export { effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';

const CHECKOUT_MINIMUM_LIFETIME_MS = 32 * 60 * 1000;
const CHECKOUT_EXPIRY_BUCKET_MS = 5 * 60 * 1000;
const WEBHOOK_GRACE_MS = 10 * 60 * 1000;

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
    ticketOrder: InventoryReservation['ticketOrder'];
  },
  now: Date = new Date()
): boolean {
  return (
    registration.status === 'PENDING' &&
    effectiveInventoryExpiresAt(registration) > now
  );
}

export function activePendingWhere(now: Date): Prisma.RegistrationWhereInput {
  if (invoiceDueDateHoldsEnabled()) return {
    status: 'PENDING',
    OR: reservationHoldWindows(now).map(window => ({
      ...(window.invoice ? { ticketOrder: { ...STRIPE_INVOICE_ORDER_WHERE, ...(window.paymentMethod ? { paymentMethod: window.paymentMethod as 'INVOICE' } : {}) } } : {}),
      ...(window.createdAfter ? { createdAt: { gt: window.createdAfter } } : {}),
      ...(window.expiry === 'any' ? {} : { inventoryExpiresAt: window.expiresAt ?? (window.expiresAfter ? { gt: window.expiresAfter } : null) }),
    })),
  };
  return {
    status: 'PENDING',
    OR: [{ ticketOrder: STRIPE_INVOICE_ORDER_WHERE }, ...pendingHoldWindows(now).map(window => ({
      createdAt: { gt: window.createdAfter },
      inventoryExpiresAt: window.expiresAt ?? (window.expiresAfter ? { gt: window.expiresAfter } : null),
    }))],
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
    AND: [{ NOT: { ticketOrder: STRIPE_INVOICE_ORDER_WHERE } }, { OR: [{ inventoryExpiresAt: null }, { NOT: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } }] }],
    OR: [
      { inventoryExpiresAt: { lte: now } },
      { createdAt: { lte: inventoryHoldCutoffs(now).unpaidHoldCutoff } },
      {
        inventoryExpiresAt: null,
        createdAt: { lte: inventoryHoldCutoffs(now).legacyHoldCutoff },
      },
    ],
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

/** Inventory also recognizes PostgreSQL and Prisma adapter conflict causes. */
export function isInventorySerializationFailure(error: unknown): boolean {
  return isDriverSerializationConflict(error);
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
  return retrySerializationConflict(() => client.$transaction(operation, {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    maxWait: 5_000,
    timeout: 10_000,
  }), isInventorySerializationFailure, 4);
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
