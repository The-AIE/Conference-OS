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
 *
 * #198 sequential ladders: catalog loaders may include out-of-window ladder
 * siblings for status display; purchase eligibility still requires the ladder
 * evaluator (see `evaluateTicketLadders` / inventory transaction).
 */

import {
  evaluateTicketLadders,
  type LadderInventoryTicket,
  type TierLadderStatus,
  type TierProgressionRule,
} from '@/lib/ticket-tiers';

export type PublicPurchasableTicketFields = {
  id: string;
  quantity: number;
  isComped: boolean;
  isScholarship: boolean;
  saleStartsAt?: Date | null;
  saleEndsAt?: Date | null;
  tierGroup?: string | null;
  tierOrder?: number | null;
  tierProgressionRule?: TierProgressionRule | null;
};

/** Prisma `where` for catalog rows that may be shown publicly (not necessarily buyable). */
export function publicCatalogTicketTypeWhere() {
  return {
    quantity: { gt: 0 },
    isComped: false,
    isScholarship: false,
  };
}

/** Prisma `where` clause: quantity>0, not comped, not scholarship, in sale window. */
export function publiclyPurchasableTicketTypeWhere(now: Date = new Date()) {
  return {
    ...publicCatalogTicketTypeWhere(),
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
 * Does not apply ladder unlock rules — use `filterPublicCatalogWithLadders`.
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

export type PublicLadderTicket = PublicPurchasableTicketFields & {
  occupied?: number;
  remaining?: number;
};

/**
 * Annotate public catalog tickets with ladder status and purchasable flags.
 * Standalone tickets keep prior sale-window + inventory semantics via the evaluator.
 */
export function annotatePublicTicketsWithLadders<T extends PublicLadderTicket>(
  tickets: T[],
  inventory: Map<string, { occupied: number; remaining: number }>,
  now: Date = new Date()
): Array<
  T & {
    ladderStatus: TierLadderStatus;
    purchasable: boolean;
    remaining: number;
  }
> {
  const ladderInput: LadderInventoryTicket[] = tickets.map((ticket) => ({
    id: ticket.id,
    quantity: ticket.quantity,
    tierGroup: ticket.tierGroup ?? null,
    tierOrder: ticket.tierOrder ?? null,
    tierProgressionRule: ticket.tierProgressionRule ?? null,
    saleStartsAt: ticket.saleStartsAt ?? null,
    saleEndsAt: ticket.saleEndsAt ?? null,
    occupied:
      inventory.get(ticket.id)?.occupied ??
      Math.max(0, ticket.quantity - (ticket.remaining ?? ticket.quantity)),
  }));
  const evaluated = evaluateTicketLadders(ladderInput, now);
  return tickets
    .filter((ticket) => isPubliclyPurchasableTicketType(ticket))
    .map((ticket) => {
      const evalRow = evaluated.get(ticket.id);
      const remaining =
        evalRow?.remaining ??
        inventory.get(ticket.id)?.remaining ??
        ticket.remaining ??
        ticket.quantity;
      return {
        ...ticket,
        ladderStatus: evalRow?.status ?? 'standalone',
        purchasable: evalRow?.purchasable === true,
        remaining,
      };
    });
}

/** Purchasable subset after ladder + inventory evaluation. */
export function filterPublicCatalogWithLadders<T extends PublicLadderTicket>(
  tickets: T[],
  inventory: Map<string, { occupied: number; remaining: number }>,
  now: Date = new Date()
): Array<
  T & {
    ladderStatus: TierLadderStatus;
    purchasable: boolean;
    remaining: number;
  }
> {
  return annotatePublicTicketsWithLadders(tickets, inventory, now).filter(
    (ticket) => ticket.purchasable
  );
}
