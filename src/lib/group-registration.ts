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
  // Use the shared discount rounding authority for each seat so group quotes and charges use the same
  // whole-cent calculation.
  return applyDiscountCents(price, discount);
}
