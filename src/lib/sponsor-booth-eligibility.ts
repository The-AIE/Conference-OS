/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from "@prisma/client";

export const boothSponsorSelect = {
  id: true, eventId: true, tierId: true, customBenefits: true,
  tier: { select: { eventId: true, boothIncluded: true, boothSizeOptions: true } },
  addOns: { select: { id: true, eventSponsorId: true, addOn: { select: { eventId: true } } } },
} as const satisfies Prisma.EventSponsorSelect;

type BoothSponsor = Prisma.EventSponsorGetPayload<{ select: typeof boothSponsorSelect }>;
type Booth = { eventId: string; status: string; sizeLabel: string; tierIds: string[] };

/** Organizers grant individual purchases. Removing and repurchasing never revives a grant. */
export function boothPurchaseIds(benefits: unknown): string[] {
  if (!benefits || typeof benefits !== "object" || !("boothPurchaseIds" in benefits)) return [];
  const ids = benefits.boothPurchaseIds;
  return Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length) ? ids : [];
}

/** Eligibility is independent of who currently holds or owns the inventory. */
export function boothRestriction(es: BoothSponsor, booth: Booth) {
  if (es.eventId !== booth.eventId || (es.tier.eventId !== null && es.tier.eventId !== es.eventId) ||
      booth.status === "BLOCKED" || booth.status === "RETIRED") return "unavailable";
  const sizes = es.tier.boothSizeOptions;
  if (sizes.length && !sizes.includes(booth.sizeLabel)) return "size";
  if (booth.tierIds.length) return booth.tierIds.includes(es.tierId) ? null : "tier";
  if (es.tier.boothIncluded) return null;
  const ids = boothPurchaseIds(es.customBenefits);
  return es.addOns.some(p => p.eventSponsorId === es.id && p.addOn.eventId === es.eventId && ids.includes(p.id))
    ? null : "grant";
}

export function expiredHold(booth: { status: string; heldUntil: Date | null }, now: Date) {
  return booth.status === "HELD" && booth.heldUntil !== null && booth.heldUntil <= now;
}
