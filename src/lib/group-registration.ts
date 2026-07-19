/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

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
  if (discount?.discountPercent)
    return Math.floor((price * (100 - discount.discountPercent)) / 100);
  if (discount?.discountAmount)
    return Math.max(0, price - discount.discountAmount);
  return price;
}
