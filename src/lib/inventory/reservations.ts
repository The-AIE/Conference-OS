/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from '@prisma/client';
import { STRIPE_INVOICE_ORDER_WHERE, STRIPE_INVOICE_OPEN_HOLD_UNTIL, effectiveInventoryExpiresAt, inventoryHoldCutoffs, pendingHoldWindows } from '@/lib/ticketing/inventory-policy';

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
  },
  now: Date = new Date()
): boolean {
  return (
    registration.status === 'PENDING' &&
    effectiveInventoryExpiresAt(registration) > now
  );
}

export function activePendingWhere(now: Date): Prisma.RegistrationWhereInput {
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
