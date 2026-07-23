/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Canonical filter for ticket types that may appear in public purchase paths
 * (individual /register and group /register/group).
 *
 * Comp and scholarship tiers are invite-only / approval-only inventory and must
 * never be sold through the public catalog (P0 revenue leak).
 */

export type PublicPurchasableTicketFields = {
  id: string;
  quantity: number;
  isComped: boolean;
  isScholarship: boolean;
  saleStartsAt?: Date | null;
  saleEndsAt?: Date | null;
};

/** Prisma `where` clause: quantity>0, not comped, not scholarship, in sale window. */
export function publiclyPurchasableTicketTypeWhere(now: Date = new Date()) {
  return {
    quantity: { gt: 0 },
    isComped: false,
    isScholarship: false,
    AND: [
      {
        OR: [{ saleStartsAt: null }, { saleStartsAt: { lte: now } }],
      },
      {
        OR: [{ saleEndsAt: null }, { saleEndsAt: { gte: now } }],
      },
    ],
  };
}

/**
 * Pure predicate used by catalogs and unit tests.
 * When `remaining` is provided (inventory-aware path), require remaining > 0.
 */
export function isPubliclyPurchasableTicketType(
  ticket: Pick<
    PublicPurchasableTicketFields,
    'quantity' | 'isComped' | 'isScholarship'
  >,
  options?: { remaining?: number }
): boolean {
  if (ticket.quantity <= 0) return false;
  if (ticket.isComped) return false;
  if (ticket.isScholarship) return false;
  if (options?.remaining !== undefined && options.remaining <= 0) return false;
  return true;
}

/**
 * Filter a list of ticket types to those publicly sellable.
 * Pass inventory remaining counts so individual and group catalogs agree.
 */
export function filterPubliclyPurchasableTicketTypes<
  T extends Pick<
    PublicPurchasableTicketFields,
    'id' | 'quantity' | 'isComped' | 'isScholarship'
  >,
>(
  tickets: T[],
  inventory?: Map<string, { remaining: number }>
): T[] {
  return tickets.filter((ticket) =>
    isPubliclyPurchasableTicketType(ticket, {
      remaining: inventory?.get(ticket.id)?.remaining,
    })
  );
}
