/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * `TicketType.price` is stored as integer **cents**. Forms and display use
 * **dollars**. Use these converters everywhere so the two never diverge again
 * (see #289 / the #277 config audit: the settings ticket form was saving raw
 * dollars into the cents column, pricing tickets 100x too low).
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
 * Apply a discount to an integer-cents price and return the integer-cents
 * amount to **quote, charge, AND receipt** — the single rounding authority for
 * the money path (#1329).
 *
 * Percentage discounts floor, matching the Stripe charge path in
 * `api/checkout/route.ts` (`unit_amount`), so quote, charge, and receipt can
 * never disagree by a rounding cent. The percentage expression is written
 * exactly as the charge path had it — `price - (price * percent) / 100` — so
 * consolidating the six former call sites onto this helper cannot shift any
 * charged amount. Fixed-amount discounts are already integer cents and clamp
 * at zero.
 *
 * INTEGER-PERCENT INVARIANT (enforced below). `DiscountCode.discountPercent`
 * is schema-constrained to a whole number (`prisma/schema.prisma`:
 * `discountPercent Int?`), and every call site reads that persisted column, so
 * `percent` is always an integer in production. The invariant matters because
 * the two historical rounding forms this helper unifies —
 *   - the charge/register path:  `floor(price - price * pct / 100)`
 *   - the group per-seat path:    `floor(price * (100 - pct) / 100)`
 * are the SAME integer for every integer percent (pinned exhaustively for
 * pct 0..100 in `discount-money-agreement.test.ts`) but DIVERGE at the floor
 * boundary for a FRACTIONAL percent (e.g. 3000¢ @ 66.7% → 1998 vs 1999). A
 * fractional percent is therefore a schema violation with no single correct
 * rounding, so we fail closed rather than silently pick a form and mischarge.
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
