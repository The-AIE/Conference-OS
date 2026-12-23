/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Combine tier benefits with purchased add-on benefits without duplicating grants. */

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
 * Return the union of tier benefitItems and benefits granted by purchased alsoGrantedByAddOnIds.
 * Deduplicate by benefit ID and sort by displayOrder, then name, then ID. Tests must cover
 * tier-only, add-on-granted, duplicate, and unpurchased-add-on cases.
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
