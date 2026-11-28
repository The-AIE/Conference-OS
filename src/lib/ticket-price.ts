/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Store TicketType.price as integer cents and use the shared converters for dollar-valued forms
 * and display. Saving raw dollars into the cents column would price tickets 100 times too low.
 */

/** Dollars (possibly fractional / NaN from an input) → integer cents. */
export function dollarsToCents(dollars: number): number {
  const value = Number.isFinite(dollars) ? dollars : 0;
  return Math.round(Math.max(0, value) * 100);
}

/** Integer cents → dollars. */
export function centsToDollars(cents: number): number {
  return (Number.isFinite(cents) ? cents : 0) / 100;
}

/** Integer cents → `$X.XX` display string. */
export function formatCentsUsd(cents: number): string {
  return `$${centsToDollars(cents).toFixed(2)}`;
}

/**
 * Discount shape shared by every quote/charge/receipt call site. Both fields
 * are optional and nullable so a full `DiscountCode`, a `Pick<>` of it, or a
 * client-side subset all satisfy it.
 */
export interface DiscountInput {
  discountPercent?: number | null;
  discountAmount?: number | null;
}

/**
 * Use one integer-cents discount result for quotes, Stripe charges, and receipts: percentage
 * discounts floor the same expression as checkout, fixed discounts clamp at zero, and all
 * historical call sites converge on this helper. Because persisted percentages are
 * schema-constrained integers and the two old formulas diverge for fractional values, reject
 * fractional percentages as schema violations rather than choosing a rounding rule that could
 * mischarge.
 */
export function applyDiscountCents(
  priceCents: number,
  discount: DiscountInput | null | undefined
): number {
  const percent = discount?.discountPercent;
  if (percent) {
    if (!Number.isInteger(percent)) {
      // Unreachable given the `Int?` schema column; enforced so a future caller
      // that bypasses the schema cannot silently produce a divergent charge.
      throw new RangeError(
        `applyDiscountCents: discountPercent must be a whole number (schema Int); got ${percent}`
      );
    }
    return Math.floor(priceCents - (priceCents * percent) / 100);
  }
  if (discount?.discountAmount) {
    return Math.max(0, priceCents - discount.discountAmount);
  }
  return priceCents;
}
