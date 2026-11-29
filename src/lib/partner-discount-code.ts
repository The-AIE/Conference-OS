/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Partner portal: a community partner's own discount code, shown in the partner
 * portal. Pure helpers (no Prisma) so the shaping and the customBenefits
 * link can be unit-tested without a database.
 *
 * Link storage (no schema change, same precedent as `compTicketAllotment`):
 *   EventSponsor.customBenefits.partnerDiscountCodeId = DiscountCode.id
 *
 * Validity window: DiscountCode has no start field and checkout does not
 * check one, so a code can only be redeemed once a ticket type is on sale.
 * The window shown is therefore "from ticket on-sale until expiresAt".
 */

import { formatCentsUsd } from "@/lib/ticket-price";

/** Key stored inside EventSponsor.customBenefits. */
export const PARTNER_DISCOUNT_CODE_KEY = "partnerDiscountCodeId" as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The linked DiscountCode id, or null when unset / malformed. */
export function readPartnerDiscountCodeId(
  customBenefits: unknown,
): string | null {
  const raw = asRecord(customBenefits)?.[PARTNER_DISCOUNT_CODE_KEY];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/**
 * Set (or clear, with null) the linked code while preserving every other
 * customBenefits key. Returns null when nothing is left, so callers can
 * write Prisma.DbNull.
 */
export function mergePartnerDiscountCodeId(
  existing: unknown,
  discountCodeId: string | null,
): Record<string, unknown> | null {
  const base = { ...(asRecord(existing) ?? {}) };
  if (discountCodeId) {
    base[PARTNER_DISCOUNT_CODE_KEY] = discountCodeId;
  } else {
    delete base[PARTNER_DISCOUNT_CODE_KEY];
  }
  return Object.keys(base).length === 0 ? null : base;
}

export type PartnerDiscountCodeInput = {
  code: string;
  discountPercent: number | null;
  discountAmount: number | null;
  maxUses: number | null;
  uses: number;
  expiresAt: Date | null;
};

export type SaleWindowTicketType = {
  saleStartsAt: Date | null;
  quantity: number;
  isComped: boolean;
  isScholarship: boolean;
};

/**
 * Earliest on-sale moment across public-catalog ticket types (same filter as
 * `publicCatalogTicketTypeWhere`: quantity > 0, not comp, not scholarship).
 * Null when there is no eligible type, or when any eligible type is undated
 * (it sells as soon as Event.ticketSaleOpen is on).
 */
export function earliestPublicSaleStart(
  ticketTypes: readonly SaleWindowTicketType[],
): Date | null {
  let earliest: Date | null = null;
  for (const t of ticketTypes) {
    if (t.isComped || t.isScholarship || !(t.quantity > 0)) continue;
    // An undated public type is purchasable as soon as sales are switched
    // on, so no later dated start can be "the" opening date.
    if (!t.saleStartsAt) return null;
    if (!earliest || t.saleStartsAt < earliest) earliest = t.saleStartsAt;
  }
  return earliest;
}

export type PartnerDiscountCodeView = {
  code: string;
  /** "25% off" or "$50 off". */
  discountLabel: string;
  /** "Mar 2, 2027" or "When ticket sales open". */
  validFromLabel: string;
  /** "Apr 17, 2027" or "No expiry". */
  validUntilLabel: string;
  /** Redeemable right now: sales open, not expired, not used up. */
  isActive: boolean;
  isExpired: boolean;
  /** uses >= maxUses. Still shown so the partner sees the count. */
  isExhausted: boolean;
  /** Ticket sales have not opened yet — the code is issued ahead of on-sale. */
  isBeforeSales: boolean;
  uses: number;
  maxUses: number | null;
  /** "3 redeemed" or "3 of 50 redeemed". */
  redemptionLabel: string;
};

function formatDate(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  }
}

/** "25% off" / "$50.00 off". Percent wins when both are set (`applyDiscountCents`). */
export function formatPartnerDiscount(input: {
  discountPercent: number | null;
  discountAmount: number | null;
}): string {
  if (input.discountPercent != null && input.discountPercent > 0) {
    return `${input.discountPercent}% off`;
  }
  if (input.discountAmount != null && input.discountAmount > 0) {
    return `${formatCentsUsd(input.discountAmount)} off`;
  }
  return "Discount";
}

/** Percent wins over amount, matching `applyDiscountCents`; null when neither is set. */
function hasDiscount(input: {
  discountPercent: number | null;
  discountAmount: number | null;
}): boolean {
  return (
    (input.discountPercent != null && input.discountPercent > 0) ||
    (input.discountAmount != null && input.discountAmount > 0)
  );
}

/**
 * Shape the partner-facing view. Returns null for a code with no usable
 * discount (both fields empty) so the panel is omitted rather than showing
 * a code that does nothing.
 *
 * `ticketSalesOpen` is Event.ticketSaleOpen (the organizer's master switch);
 * `salesOpenAt` is the earliest public ticket-type saleStartsAt.
 */
export function shapePartnerDiscountCode(
  code: PartnerDiscountCodeInput,
  opts: {
    salesOpenAt: Date | null;
    ticketSalesOpen: boolean;
    now: Date;
    timeZone: string;
  },
): PartnerDiscountCodeView | null {
  if (!hasDiscount(code)) return null;
  const { salesOpenAt, ticketSalesOpen, now, timeZone } = opts;
  const isExpired = code.expiresAt != null && code.expiresAt < now;
  const isBeforeSales =
    !ticketSalesOpen || (salesOpenAt != null && salesOpenAt > now);
  const uses = Math.max(0, code.uses);
  const isExhausted = code.maxUses != null && uses >= code.maxUses;
  return {
    code: code.code,
    discountLabel: formatPartnerDiscount(code),
    validFromLabel: salesOpenAt
      ? formatDate(salesOpenAt, timeZone)
      : ticketSalesOpen
        ? "Now"
        : "When ticket sales open",
    validUntilLabel: code.expiresAt
      ? formatDate(code.expiresAt, timeZone)
      : "No expiry",
    isActive: !isExpired && !isBeforeSales && !isExhausted,
    isExpired,
    isExhausted,
    isBeforeSales,
    uses,
    maxUses: code.maxUses,
    redemptionLabel:
      code.maxUses != null
        ? `${uses} of ${code.maxUses} redeemed`
        : `${uses} redeemed`,
  };
}
