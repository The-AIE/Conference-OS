/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { applyDiscountCents } from "@/lib/ticket-price";

export function validateGroupOrderSize(
  quantity: number,
  claimExpiryDays: number,
): string | null {
  if (!Number.isInteger(quantity) || quantity < 2 || quantity > 100)
    return "Group orders must contain 2–100 seats";
  if (
    !Number.isInteger(claimExpiryDays) ||
    claimExpiryDays < 1 ||
    claimExpiryDays > 365
  )
    return "Claim expiry must be 1–365 days";
  return null;
}

export function groupUnitPrice(
  price: number,
  discount: {
    discountPercent: number | null;
    discountAmount: number | null;
  } | null,
) {
  // Per-seat price through the shared rounding authority (#1329). The former
  // percentage form `floor(price * (100 - pct) / 100)` is arithmetically the
  // same integer as the charge path's `floor(price - price * pct / 100)` for
  // all integer prices and integer percents, so this preserves every charged
  // per-seat amount while consolidating the rounding.
  return applyDiscountCents(price, discount);
}
