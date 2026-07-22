/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure effective-benefits math for sponsorship entitlements (#285).
 * Kept free of Prisma / server-only so client components and unit tests
 * can import it without pulling the DB layer.
 */

/** Minimal benefit shape for pure effective-benefits math. */
export type EffectiveBenefitSource = {
  id: string;
  tierId: string;
  name: string;
  description: string;
  quantity: number | null;
  displayOrder: number;
  alsoGrantedByAddOnIds: string[];
};

/**
 * Pure: effective benefits for a sponsor = their tier's benefitItems
 * UNION any benefits whose alsoGrantedByAddOnIds contains a purchased add-on.
 * De-duplicates by benefit id. Sort: displayOrder, then name, then id.
 *
 * Money-adjacent entitlement logic (#285) — keep tests covering tier-only,
 * add-on-granted, dedupe, and add-on-not-purchased cases.
 */
export function computeEffectiveBenefits(
  tierBenefits: EffectiveBenefitSource[],
  /** Event-wide candidates that may be granted via add-on purchase. */
  eventBenefits: EffectiveBenefitSource[],
  purchasedAddOnIds: string[]
): EffectiveBenefitSource[] {
  const byId = new Map<string, EffectiveBenefitSource>();
  for (const b of tierBenefits) {
    byId.set(b.id, b);
  }
  const purchased = new Set(purchasedAddOnIds);
  if (purchased.size > 0) {
    for (const b of eventBenefits) {
      if (byId.has(b.id)) continue;
      if (b.alsoGrantedByAddOnIds.some((addOnId) => purchased.has(addOnId))) {
        byId.set(b.id, b);
      }
    }
  }
  return [...byId.values()].sort((a, b) => {
    if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return a.id.localeCompare(b.id);
  });
}
