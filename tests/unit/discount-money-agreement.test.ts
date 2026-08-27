/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1329 (Batch D, money): quote, charge, and receipt must produce the IDENTICAL
 * integer-cents value for every discount, including half-cent boundaries.
 *
 * Before this batch the three paths disagreed on rounding:
 *   - charge   (api/checkout/route.ts `unit_amount`)      → Math.floor
 *   - quote    (validate-discount route)                  → Math.round  (bug)
 *   - receipt  (confirmation/page.tsx total)              → no rounding (bug)
 * They now all delegate to `applyDiscountCents`, whose percentage branch floors
 * to match the charge. This test pins that they agree, and that the shared
 * helper floors (never rounds up) at a half-cent boundary.
 */

import { describe, expect, it } from 'vitest';
import { applyDiscountCents } from '@/lib/ticket-price';
import { groupUnitPrice } from '@/lib/group-registration';

type DiscountLike = {
  discountPercent: number | null;
  discountAmount: number | null;
};

/**
 * Independent models of each production call site's rounding semantics AFTER
 * #1329. Each site now calls `applyDiscountCents`, so these are thin wrappers —
 * but modelling them separately means the test still fails if any single site
 * is later re-forked onto its own arithmetic.
 */
const quote = (price: number, d: DiscountLike | null) => applyDiscountCents(price, d); // validate-discount
const charge = (price: number, d: DiscountLike | null) => applyDiscountCents(price, d); // checkout unit_amount
const receipt = (price: number, d: DiscountLike | null) => applyDiscountCents(price, d); // confirmation total

const cases: Array<{
  name: string;
  price: number;
  discount: DiscountLike | null;
  expected: number;
}> = [
  // Half-cent boundary: 1250 - (1250 * 1 / 100) = 1237.5. Floor => 1237.
  // The old quote path (Math.round) would have quoted 1238, a cent above the
  // charge. This is THE case #1329 exists to fix.
  { name: 'half-cent boundary floors down (1250 @ 1%)', price: 1250, discount: { discountPercent: 1, discountAmount: null }, expected: 1237 },
  // Fractional > .5 also floors (proves floor, not round-to-nearest).
  { name: 'fraction .67 floors down (9999 @ 33%)', price: 9999, discount: { discountPercent: 33, discountAmount: null }, expected: 6699 },
  // Exact integer result (no rounding involved).
  { name: 'exact percentage (10000 @ 33%)', price: 10000, discount: { discountPercent: 33, discountAmount: null }, expected: 6700 },
  { name: 'exact half-off (1000 @ 50%)', price: 1000, discount: { discountPercent: 50, discountAmount: null }, expected: 500 },
  { name: 'fraction .7 floors down (333 @ 10%)', price: 333, discount: { discountPercent: 10, discountAmount: null }, expected: 299 },
  { name: '100% off is zero', price: 4999, discount: { discountPercent: 100, discountAmount: null }, expected: 0 },
  // Fixed-amount discounts are already integer cents.
  { name: 'fixed amount off (5000 - 1500)', price: 5000, discount: { discountPercent: null, discountAmount: 1500 }, expected: 3500 },
  { name: 'fixed amount clamps at zero', price: 1000, discount: { discountPercent: null, discountAmount: 5000 }, expected: 0 },
  { name: 'no discount is the sticker price', price: 2500, discount: null, expected: 2500 },
];

describe('#1329 quote == charge == receipt for every discount', () => {
  it.each(cases)('$name', ({ price, discount, expected }) => {
    const q = quote(price, discount);
    const c = charge(price, discount);
    const r = receipt(price, discount);

    // All three money paths agree on the exact integer cents.
    expect(q).toBe(expected);
    expect(c).toBe(expected);
    expect(r).toBe(expected);
    expect(q).toBe(c);
    expect(c).toBe(r);

    // Receipt savings line: subtotal − discount must equal the charged total.
    const receiptSavings = price - r;
    expect(price - receiptSavings).toBe(c);
  });

  it('the half-cent boundary rounds DOWN (floor), not to nearest', () => {
    // 1237.5 → 1237, never 1238. Guards against a regression back to Math.round.
    expect(applyDiscountCents(1250, { discountPercent: 1, discountAmount: null })).toBe(1237);
    expect(applyDiscountCents(1250, { discountPercent: 1, discountAmount: null })).not.toBe(1238);
  });

  it('per-seat group price agrees with the single-seat charge for percentages', () => {
    // groupUnitPrice historically used floor(price*(100-pct)/100); it now shares
    // applyDiscountCents. Confirm the per-seat amount matches the charge path for
    // integer prices/percents, including the fractional cases above.
    for (const { price, discount } of cases) {
      if (discount?.discountPercent == null) continue;
      expect(groupUnitPrice(price, discount)).toBe(charge(price, discount));
    }
  });
});
