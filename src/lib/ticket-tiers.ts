/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sequential ticket ladders (#198).
 *
 * Pure helpers only — no DB access. Validation is centralized here so every
 * organizer mutation path (canonical Tickets screen + legacy settings) shares
 * one invariant. Purchase eligibility is evaluated from authoritative occupied
 * inventory (confirmed/sold statuses + active unexpired holds), not the stale
 * TicketType.sold counter.
 */

export const TIER_PROGRESSION_RULES = [
  'SOLD_OUT',
  'SOLD_OUT_OR_EXPIRED',
] as const;

export type TierProgressionRule = (typeof TIER_PROGRESSION_RULES)[number];

export type TierLadderStatus =
  | 'standalone'
  | 'active'
  | 'sold_out'
  | 'upcoming'
  | 'closed';

export const TIER_LADDER_STATUS_LABELS: Readonly<
  Record<TierLadderStatus, string>
> = {
  standalone: 'Available',
  active: 'Available now',
  sold_out: 'Sold out',
  upcoming: 'Opens when prior tier fills',
  closed: 'Sales closed',
};

export function isTierProgressionRule(
  value: unknown
): value is TierProgressionRule {
  return (
    typeof value === 'string' &&
    (TIER_PROGRESSION_RULES as readonly string[]).includes(value)
  );
}

export function normalizeTierGroup(
  value: string | null | undefined
): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Fields used when validating a proposed ladder membership on one row. */
export type LadderMembershipInput = {
  id?: string;
  tierGroup: string | null | undefined;
  tierOrder: number | null | undefined;
  tierProgressionRule: TierProgressionRule | null | undefined;
};

/** Sibling rows already stored for the same event (excluding the row being saved when id matches). */
export type LadderSibling = {
  id: string;
  tierGroup: string | null;
  tierOrder: number | null;
  tierProgressionRule: TierProgressionRule | null;
};

export type LadderValidationResult =
  | {
      ok: true;
      tierGroup: string | null;
      tierOrder: number | null;
      tierProgressionRule: TierProgressionRule | null;
    }
  | { ok: false; error: string };

/**
 * Validate ladder fields for one ticket type against its event siblings.
 * Standalone (null tierGroup) clears order + rule. Ladder members require a
 * positive unique order and a uniform progression rule within the group.
 */
export function validateLadderMembership(
  input: LadderMembershipInput,
  siblings: LadderSibling[]
): LadderValidationResult {
  const tierGroup = normalizeTierGroup(input.tierGroup ?? null);

  if (!tierGroup) {
    if (
      input.tierOrder != null ||
      (input.tierProgressionRule != null && input.tierProgressionRule !== undefined)
    ) {
      // Allow clearing: if group is empty, order/rule must also be empty.
      if (input.tierOrder != null && input.tierOrder !== undefined) {
        return {
          ok: false,
          error: 'Tier order requires a tier group. Clear both to keep a standalone ticket.',
        };
      }
      if (input.tierProgressionRule != null) {
        return {
          ok: false,
          error:
            'Progression rule requires a tier group. Clear both to keep a standalone ticket.',
        };
      }
    }
    return {
      ok: true,
      tierGroup: null,
      tierOrder: null,
      tierProgressionRule: null,
    };
  }

  if (tierGroup.length > 80) {
    return { ok: false, error: 'Tier group name must be 80 characters or fewer' };
  }

  const tierOrder = input.tierOrder;
  if (
    tierOrder == null ||
    !Number.isInteger(tierOrder) ||
    (tierOrder as number) < 1
  ) {
    return {
      ok: false,
      error: 'Tier order must be a positive integer (1-based) within the group',
    };
  }

  if (!isTierProgressionRule(input.tierProgressionRule)) {
    return {
      ok: false,
      error: 'Choose a progression rule (sold out only, or sold out / sale ended)',
    };
  }
  const tierProgressionRule = input.tierProgressionRule;

  const groupSiblings = siblings.filter(
    (sibling) =>
      sibling.id !== input.id &&
      normalizeTierGroup(sibling.tierGroup) === tierGroup
  );

  if (groupSiblings.some((sibling) => sibling.tierOrder === tierOrder)) {
    return {
      ok: false,
      error: `Tier order ${tierOrder} is already used in group "${tierGroup}"`,
    };
  }

  const rules = new Set(
    groupSiblings
      .map((sibling) => sibling.tierProgressionRule)
      .filter((rule): rule is TierProgressionRule => rule != null)
  );
  if (rules.size > 0 && !rules.has(tierProgressionRule)) {
    const existing = [...rules][0];
    return {
      ok: false,
      error: `All tickets in group "${tierGroup}" must share progression rule ${existing}`,
    };
  }

  return {
    ok: true,
    tierGroup,
    tierOrder,
    tierProgressionRule,
  };
}

/** Inventory snapshot for one ticket type (sold + active holds). */
export type LadderInventoryTicket = {
  id: string;
  name?: string;
  quantity: number;
  tierGroup: string | null;
  tierOrder: number | null;
  tierProgressionRule: TierProgressionRule | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
  /** Authoritative occupied count: confirmed/sold + active unexpired holds. */
  occupied: number;
};

export type LadderEvaluation = {
  id: string;
  status: TierLadderStatus;
  purchasable: boolean;
  remaining: number;
};

function inSaleWindow(
  ticket: Pick<LadderInventoryTicket, 'saleStartsAt' | 'saleEndsAt'>,
  now: Date
): boolean {
  if (ticket.saleStartsAt && ticket.saleStartsAt.getTime() > now.getTime()) {
    return false;
  }
  if (ticket.saleEndsAt && ticket.saleEndsAt.getTime() < now.getTime()) {
    return false;
  }
  return true;
}

function saleNotStarted(
  ticket: Pick<LadderInventoryTicket, 'saleStartsAt'>,
  now: Date
): boolean {
  return Boolean(
    ticket.saleStartsAt && ticket.saleStartsAt.getTime() > now.getTime()
  );
}

function saleEnded(
  ticket: Pick<LadderInventoryTicket, 'saleEndsAt'>,
  now: Date
): boolean {
  return Boolean(
    ticket.saleEndsAt && ticket.saleEndsAt.getTime() < now.getTime()
  );
}

function isSoldOut(ticket: LadderInventoryTicket): boolean {
  return ticket.occupied >= ticket.quantity;
}

/**
 * Whether a prior tier has "exhausted" and unlocked the next one under the
 * group's progression rule.
 */
export function isPriorTierExhausted(
  prior: LadderInventoryTicket,
  rule: TierProgressionRule,
  now: Date
): boolean {
  if (isSoldOut(prior)) return true;
  if (rule === 'SOLD_OUT_OR_EXPIRED' && saleEnded(prior, now)) return true;
  return false;
}

/**
 * Evaluate ladder + standalone purchase status for a set of ticket types.
 * Occupied counts must already include active holds and exclude expired holds.
 */
export function evaluateTicketLadders(
  tickets: LadderInventoryTicket[],
  now: Date = new Date()
): Map<string, LadderEvaluation> {
  const result = new Map<string, LadderEvaluation>();

  const byGroup = new Map<string, LadderInventoryTicket[]>();
  for (const ticket of tickets) {
    const group = normalizeTierGroup(ticket.tierGroup);
    if (!group || ticket.tierOrder == null) {
      const remaining = Math.max(0, ticket.quantity - ticket.occupied);
      const windowOk = inSaleWindow(ticket, now);
      const soldOut = isSoldOut(ticket);
      let status: TierLadderStatus = 'standalone';
      if (soldOut) status = 'sold_out';
      else if (saleEnded(ticket, now)) status = 'closed';
      else if (saleNotStarted(ticket, now)) status = 'upcoming';
      result.set(ticket.id, {
        id: ticket.id,
        status,
        purchasable: !soldOut && windowOk && remaining > 0,
        remaining,
      });
      continue;
    }
    const list = byGroup.get(group) ?? [];
    list.push(ticket);
    byGroup.set(group, list);
  }

  for (const [, members] of byGroup) {
    const sorted = [...members].sort(
      (a, b) => (a.tierOrder ?? 0) - (b.tierOrder ?? 0)
    );
    const rule: TierProgressionRule =
      sorted.find((m) => m.tierProgressionRule)?.tierProgressionRule ??
      'SOLD_OUT';

    let unlocked = true;
    for (const member of sorted) {
      const remaining = Math.max(0, member.quantity - member.occupied);
      const soldOut = isSoldOut(member);
      const windowOk = inSaleWindow(member, now);

      let status: TierLadderStatus;
      let purchasable = false;

      if (!unlocked) {
        status = 'upcoming';
        purchasable = false;
      } else if (soldOut) {
        status = 'sold_out';
        purchasable = false;
      } else if (saleEnded(member, now)) {
        status = 'closed';
        purchasable = false;
      } else if (saleNotStarted(member, now)) {
        status = 'upcoming';
        purchasable = false;
      } else if (windowOk && remaining > 0) {
        status = 'active';
        purchasable = true;
      } else {
        status = 'closed';
        purchasable = false;
      }

      result.set(member.id, {
        id: member.id,
        status,
        purchasable,
        remaining,
      });

      // Next tier unlocks only after this one is exhausted under the rule.
      unlocked = isPriorTierExhausted(member, rule, now);
    }
  }

  return result;
}

/**
 * True when the given ticket type may be purchased right now under ladder rules.
 * Standalone tickets with no group are purchasable when in-window with remaining.
 */
export function isTicketTypePurchasableOnLadder(
  tickets: LadderInventoryTicket[],
  ticketTypeId: string,
  now: Date = new Date()
): boolean {
  return evaluateTicketLadders(tickets, now).get(ticketTypeId)?.purchasable === true;
}

/**
 * Assign 1-based tierOrder by array position for a tier group (reorder helper).
 */
export function assignTierOrdersByPosition(
  orderedIds: string[]
): Map<string, number> {
  const map = new Map<string, number>();
  orderedIds.forEach((id, index) => {
    map.set(id, index + 1);
  });
  return map;
}
