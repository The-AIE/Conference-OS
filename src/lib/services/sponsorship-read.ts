/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { withOpenedEventSponsorContractUrl } from "@/lib/event-sponsor-contract-encryption";
import {
  computeCompAllotmentUsage,
  hashCompClaimToken,
  isCompClaimTokenShape,
  readCompAllotmentOverride,
  resolveCompAllotment,
} from "@/lib/sponsor-comp-tickets";
import { readSponsorPassBudget } from "@/lib/partner-pass-budget";
import { readSponsorPassBudgetsForEvent } from "@/lib/partner-pass-budget-event";
import { parseCommunityPartnerNotes } from "@/lib/community-partners-core";

export type InventoryItemKind = "TIER" | "ADDON";

/** Raw sellable row before revenue fields are derived. */
export type InventoryItemSource = {
  itemKind: InventoryItemKind;
  itemId: string;
  name: string;
  /** Price in cents. 0 = comped (Community Partner); contributes $0 revenue. */
  price: number;
  /** null = open/uncapped inventory. */
  capacity: number | null;
  committed: number;
};

export type InventoryItem = InventoryItemSource & {
  remaining: number | null;
  committedRevenue: number;
  potentialRevenue: number | null;
  pctSold: number | null;
};

export type InventoryKpis = {
  totalCommittedRevenue: number;
  totalPotentialRevenue: number;
  remainingOpportunity: number;
  /** null when there is no potential revenue base (all open/comped). */
  soldThroughPct: number | null;
};

/**
 * Pure: derive remaining, revenue, and % sold for one inventory line.
 * Comped (price === 0) items always have $0 revenue; open capacity keeps
 * remaining/potential/pctSold as null.
 */
export function computeInventoryItem(
  source: InventoryItemSource,
): InventoryItem {
  const committed = Math.max(0, Math.floor(source.committed));
  const price = Math.max(0, Math.floor(source.price));
  const capacity =
    source.capacity == null ? null : Math.max(0, Math.floor(source.capacity));
  const remaining = capacity == null ? null : Math.max(0, capacity - committed);
  const committedRevenue = price * committed;
  // Spec: potentialRevenue is null when capacity is open; otherwise price×capacity
  // (comped price 0 → $0 potential, still included on the row).
  const potentialRevenue = capacity == null ? null : price * capacity;
  const pctSold =
    capacity == null || capacity === 0 ? null : committed / capacity;
  return {
    itemKind: source.itemKind,
    itemId: source.itemId,
    name: source.name,
    price,
    capacity,
    committed,
    remaining,
    committedRevenue,
    potentialRevenue,
    pctSold,
  };
}

/**
 * Pure KPI rollup. Comped (price === 0) contribute $0 and are excluded from
 * sold-through revenue math. Open/uncapped items (capacity null) contribute
 * committed $ when price > 0 but do not add to potential.
 */
export function computeInventoryKpis(items: InventoryItem[]): InventoryKpis {
  let totalCommittedRevenue = 0;
  let totalPotentialRevenue = 0;
  let cappedCommittedRevenue = 0;

  for (const item of items) {
    // Comped: price 0 → committedRevenue is already 0; skip sold-through base.
    if (item.price === 0) continue;
    totalCommittedRevenue += item.committedRevenue;
    if (item.capacity != null && item.potentialRevenue != null) {
      totalPotentialRevenue += item.potentialRevenue;
      cappedCommittedRevenue += item.committedRevenue;
    }
  }

  const remainingOpportunity = Math.max(
    0,
    totalPotentialRevenue - cappedCommittedRevenue,
  );
  const soldThroughPct =
    totalPotentialRevenue > 0
      ? cappedCommittedRevenue / totalPotentialRevenue
      : null;

  return {
    totalCommittedRevenue,
    totalPotentialRevenue,
    remainingOpportunity,
    soldThroughPct,
  };
}

/** Pure: build inventory rows + KPIs from sources (no DB). */
export function buildInventorySnapshot(sources: InventoryItemSource[]): {
  items: InventoryItem[];
  kpis: InventoryKpis;
} {
  const items = sources.map(computeInventoryItem);
  return { items, kpis: computeInventoryKpis(items) };
}

/**
 * Load LEVEL tiers + active add-ons with organizer commitments and live KPIs.
 * ORGANIZING tiers are excluded. Comped (price 0) appear with $0 revenue.
 */
export async function getSponsorshipInventory(eventId: string) {
  const [tiers, addOns, commitments] = await Promise.all([
    prisma.sponsorTier.findMany({
      where: { eventId, kind: "LEVEL" },
      orderBy: { displayOrder: "asc" },
      select: { id: true, name: true, price: true, maxSponsors: true },
    }),
    prisma.sponsorAddOn.findMany({
      where: { eventId, isActive: true },
      orderBy: { displayOrder: "asc" },
      select: { id: true, name: true, price: true, inventory: true },
    }),
    prisma.sponsorInventoryCommitment.findMany({
      where: { eventId },
      select: { itemKind: true, itemId: true, committed: true },
    }),
  ]);

  const committedByKey = new Map(
    commitments.map(
      (commitment) =>
        [
          `${commitment.itemKind}:${commitment.itemId}`,
          commitment.committed,
        ] as const,
    ),
  );

  const sources: InventoryItemSource[] = [
    ...tiers.map((tier) => ({
      itemKind: "TIER" as const,
      itemId: tier.id,
      name: tier.name,
      price: tier.price,
      capacity: tier.maxSponsors,
      committed: committedByKey.get(`TIER:${tier.id}`) ?? 0,
    })),
    ...addOns.map((addOn) => ({
      itemKind: "ADDON" as const,
      itemId: addOn.id,
      name: addOn.name,
      price: addOn.price,
      capacity: addOn.inventory,
      committed: committedByKey.get(`ADDON:${addOn.id}`) ?? 0,
    })),
  ];

  return buildInventorySnapshot(sources);
}

/** Booths this sponsor's level is allowed to pick, with live availability. */
export async function listBoothsForSponsor(eventSponsorId: string) {
  const eventSponsor = await prisma.eventSponsor.findUniqueOrThrow({
    where: { id: eventSponsorId },
    include: { tier: true },
  });
  const booths = await prisma.boothSpace.findMany({
    where: { eventId: eventSponsor.eventId },
    orderBy: [{ sizeLabel: "asc" }, { boothNumber: "asc" }],
  });
  const sizeOptions = eventSponsor.tier.boothSizeOptions;
  const now = new Date();
  return booths
    .filter((booth) => {
      if (booth.status === "BLOCKED" || booth.status === "RETIRED") {
        return false;
      }
      if (sizeOptions.length > 0 && !sizeOptions.includes(booth.sizeLabel)) {
        return false;
      }
      if (
        booth.tierIds.length > 0 &&
        !booth.tierIds.includes(eventSponsor.tierId)
      ) {
        return false;
      }
      return true;
    })
    .map((booth) => ({
      ...booth,
      isFree:
        booth.status === "AVAILABLE" ||
        (booth.status === "HELD" && !!booth.heldUntil && booth.heldUntil < now),
    }));
}

/**
 * The sponsor's currently-active booth: assigned, or held with an
 * unexpired hold. Pure helper so callers share the same lifecycle rule.
 */
export function activeBoothFor<
  T extends { status: string; heldUntil: Date | null },
>(booths: T[]): T | undefined {
  const now = new Date();
  return booths.find(
    (booth) =>
      booth.status === "ASSIGNED" ||
      (booth.status === "HELD" && !!booth.heldUntil && booth.heldUntil > now),
  );
}

/** Availability summary for the prospectus page, e.g. {"10x10": {total, available}}. */
export async function boothAvailability(eventId: string) {
  const booths = await prisma.boothSpace.findMany({ where: { eventId } });
  const now = new Date();
  const summary: Record<string, { total: number; available: number }> = {};
  for (const booth of booths) {
    if (booth.status === "BLOCKED" || booth.status === "RETIRED") continue;
    summary[booth.sizeLabel] ??= { total: 0, available: 0 };
    summary[booth.sizeLabel].total += 1;
    const free =
      booth.status === "AVAILABLE" ||
      (booth.status === "HELD" && !!booth.heldUntil && booth.heldUntil < now);
    if (free) summary[booth.sizeLabel].available += 1;
  }
  return summary;
}

/**
 * Load one EventSponsor with contractUrl opened for application use.
 * Dual-read: sealed blobs decrypt; legacy plaintext passes through.
 */
export async function getEventSponsorWithContractUrl(eventSponsorId: string) {
  const eventSponsor = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
  });
  if (!eventSponsor) return null;
  return withOpenedEventSponsorContractUrl(eventSponsor);
}

export type CompTicketUsageSummary = ReturnType<
  typeof computeCompAllotmentUsage
> & {
  eventSponsorId: string;
  eventId: string;
  eventSlug: string;
  tierTicketsIncluded: number;
  overrideAllotment: number | null;
};

/** Load allotment + seat usage for one EventSponsor. */
export async function getCompTicketUsage(
  eventSponsorId: string,
  client: Pick<
    Prisma.TransactionClient,
    | "eventSponsor"
    | "affiliateOrganization"
    | "scholarshipApplication"
    | "sponsorCompTicket"
    | "registration"
  > = prisma,
  options?: { honorOverride?: boolean },
): Promise<CompTicketUsageSummary> {
  const usage = await readSponsorPassBudget(client, eventSponsorId, options);
  return {
    allotment: usage.allotment,
    used: usage.used,
    claimed: usage.claimed,
    open: usage.open,
    revoked: usage.revoked,
    remaining: usage.remaining,
    canAllocate: usage.canAllocate,
    summaryLabel: usage.summaryLabel,
    eventSponsorId: usage.eventSponsorId,
    eventId: usage.eventId,
    eventSlug: usage.eventSlug,
    tierTicketsIncluded: usage.tierTicketsIncluded,
    overrideAllotment: usage.overrideAllotment,
  };
}

/** Look up a claim seat by raw token for the public claim page (no mutation). */
export async function findCompTicketByClaimToken(claimToken: string) {
  if (!isCompClaimTokenShape(claimToken)) return null;
  const tokenHash = hashCompClaimToken(claimToken);
  return prisma.sponsorCompTicket.findUnique({
    where: { claimTokenHash: tokenHash },
    include: {
      event: {
        select: {
          id: true,
          slug: true,
          name: true,
          registrationQuestions: {
            where: { active: true },
            orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
          },
        },
      },
      eventSponsor: {
        select: {
          id: true,
          sponsor: { select: { companyName: true } },
        },
      },
    },
  });
}

/** Batch usage for organizer sponsorship list (one query for all sponsors on event). */
export async function getCompTicketUsageByEvent(eventId: string) {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: {
      id: true,
      notes: true,
      customBenefits: true,
      tier: { select: { ticketsIncluded: true } },
      compTickets: { select: { status: true } },
    },
  });
  const map = new Map<
    string,
    ReturnType<typeof computeCompAllotmentUsage> & {
      tierTicketsIncluded: number;
      overrideAllotment: number | null;
    }
  >();
  let partnerBudgets: Awaited<ReturnType<typeof readSponsorPassBudgetsForEvent>> | null = null;
  if (sponsors.some(
    (eventSponsor) => parseCommunityPartnerNotes(eventSponsor.notes).isCommunityPartner,
  )) {
    try {
      partnerBudgets = await readSponsorPassBudgetsForEvent(prisma, eventId);
    } catch {
      partnerBudgets = null;
    }
  }
  for (const eventSponsor of sponsors) {
    if (parseCommunityPartnerNotes(eventSponsor.notes).isCommunityPartner) {
      const usage = partnerBudgets?.get(eventSponsor.id);
      if (!usage) {
        const fallback = computeCompAllotmentUsage(0, eventSponsor.compTickets);
        map.set(eventSponsor.id, {
          ...fallback,
          tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
          overrideAllotment: readCompAllotmentOverride(eventSponsor.customBenefits),
        });
        continue;
      }
      map.set(eventSponsor.id, {
        allotment: usage.allotment,
        used: usage.used,
        claimed: usage.claimed,
        open: usage.open,
        revoked: usage.revoked,
        remaining: usage.remaining,
        canAllocate: usage.canAllocate,
        summaryLabel: usage.summaryLabel,
        tierTicketsIncluded: usage.tierTicketsIncluded,
        overrideAllotment: usage.overrideAllotment,
      });
      continue;
    }
    const allotment = resolveCompAllotment({
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
      customBenefits: eventSponsor.customBenefits,
    });
    map.set(eventSponsor.id, {
      ...computeCompAllotmentUsage(allotment, eventSponsor.compTickets),
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
      overrideAllotment: readCompAllotmentOverride(eventSponsor.customBenefits),
    });
  }
  return map;
}
