/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sponsorship service layer — every write for the prospectus builder,
 * sponsor portal, booth picker, and virtual booths flows through here
 * (architecture-notes: "one service layer, three doors"). Server actions,
 * REST, and MCP tools should all call these, never route-level prisma.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { z } from "zod";
import { mediumText } from "@/lib/schemas";
import { Prisma } from "@prisma/client";
import {
  HttpUrlValidationError,
  httpUrlSchema,
  normalizeOptionalHttpUrl,
  optionalHttpUrlSchema,
} from "@/lib/url-validation";
import { computeEffectiveBenefits } from "@/lib/sponsorship-effective-benefits";
import { ensurePrimaryFromEmbedded } from "@/lib/org-partner-contacts";
import {
  isPlaceholderEmail,
  isPlaceholderUrl,
} from "@/lib/placeholder-contact";
import {
  buildCompClaimPath,
  buildCompClaimUrl,
  computeCompAllotmentUsage,
  hashCompClaimToken,
  isCompClaimTokenShape,
  issueCompClaimToken,
  mergeCompAllotmentOverride,
  resolveCompAllotment,
  compClaimUnavailableReason,
} from "@/lib/sponsor-comp-tickets";
import {
  createRegistrationInInventoryTransaction,
  runInventoryTransaction,
  TicketInventoryError,
} from "@/app/(public)/events/[eventSlug]/register/inventory";
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";
import { toRegistrationAnswerCreateRows } from "@/lib/registration-answer-encryption";
import {
  sealEventSponsorContractUrl,
  withOpenedEventSponsorContractUrl,
} from "@/lib/event-sponsor-contract-encryption";

const log = createLogger("lib-services-sponsorship");

/** Structured failure when a mutation targets a terminal RETIRED BoothSpace. */
export const BOOTH_RETIRED_ERROR_MESSAGE = "Booth is retired and read-only";

export class BoothRetiredError extends Error {
  readonly code = "BOOTH_RETIRED" as const;
  constructor() {
    super(BOOTH_RETIRED_ERROR_MESSAGE);
    this.name = "BoothRetiredError";
  }
}

function throwIfBoothRetired(status: string): void {
  if (status === "RETIRED") {
    throw new BoothRetiredError();
  }
}

export {
  openEventSponsorContractUrl,
  sealEventSponsorContractUrl,
  withOpenedEventSponsorContractUrl,
} from "@/lib/event-sponsor-contract-encryption";

export {
  computeEffectiveBenefits,
  type EffectiveBenefitSource,
} from "@/lib/sponsorship-effective-benefits";

const MAX_OFFERS_PER_BOOTH = 3;
const BOOTH_HOLD_MINUTES = 30;

// ─── Zod schemas ──────────────────────────────────────────

const tierInputSchema = z.object({
  name: z.string().min(1).max(80),
  description: mediumText,
  kind: z.enum(["LEVEL", "ORGANIZING", "MEDIA"]).default("LEVEL"),
  price: z.number().int().min(0), // cents
  maxSponsors: z.number().int().min(1).nullable().optional(),
  logoSize: z.string().default("medium"),
  boothIncluded: z.boolean().default(false),
  boothSizeOptions: z.array(z.string()).default([]),
  ticketsIncluded: z.number().int().min(0).default(0),
  emailMailings: z.number().int().min(0).default(0),
  displayOrder: z.number().int().default(0),
  isPublished: z.boolean().default(true),
});

const benefitInputSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(2000),
  quantity: z.number().int().min(1).nullable().optional(),
  displayOrder: z.number().int().default(0),
  /** SponsorAddOn ids that also grant this benefit when purchased (#285). */
  alsoGrantedByAddOnIds: z.array(z.string().min(1)).default([]),
});

/**
 * Base add-on fields without Zod defaults. Used for true partial updates so
 * omitted keys are not rewritten (Zod 4 applies `.default()` on missing keys
 * even under `.partial()` — that was clobbering displayOrder/isActive on edit).
 */
const addOnFieldsSchema = z.object({
  name: z.string().min(1).max(120),
  description: mediumText,
  price: z.number().int().min(0), // cents
  inventory: z.number().int().min(1),
  displayOrder: z.number().int(),
  isActive: z.boolean(),
});

/** Create-time schema: same fields with safe defaults for optional columns. */
export const addOnInputSchema = addOnFieldsSchema.extend({
  inventory: z.number().int().min(1).default(1),
  displayOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

/** Partial update schema — no defaults; only provided keys are written. */
export const addOnUpdateSchema = addOnFieldsSchema.partial();

const boothBulkInputSchema = z.object({
  sizeLabel: z.string().min(1).max(20), // "10x10" | "10x12"
  prefix: z.string().max(10).default(""),
  startNumber: z.number().int().min(1),
  count: z.number().int().min(1).max(500),
  price: z.number().int().min(0).nullable().optional(),
  tierIds: z.array(z.string()).default([]),
});

export const virtualBoothInputSchema = z.object({
  headline: z.string().max(160).optional().nullable(),
  body: z.string().max(10000).optional().nullable(),
  videoUrl: optionalHttpUrlSchema("Virtual booth video URL"),
  isPublished: z.boolean().default(true),
});

export const offerInputSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(1000).optional().nullable(),
  url: httpUrlSchema("Offer URL"),
  ctaLabel: z.string().min(1).max(40).default("Learn more"),
});

export const assetInputSchema = z.object({
  kind: z.enum(["IMAGE", "VIDEO", "PDF", "LINK"]).default("IMAGE"),
  title: z.string().max(120).optional().nullable(),
  url: z.string(),
}).transform((data, context) => {
  try {
    const url = normalizeOptionalHttpUrl(data.url, {
      label: "Asset URL",
      kind: data.kind === "IMAGE" ? "image" : "link",
    });
    if (!url) {
      context.addIssue({ code: "custom", message: "Asset URL is required." });
      return z.NEVER;
    }
    return { ...data, url };
  } catch (error) {
    context.addIssue({
      code: "custom",
      message:
        error instanceof HttpUrlValidationError
          ? error.message
          : "Asset URL must be a valid HTTP(S) address.",
    });
    return z.NEVER;
  }
});

export const sponsorSignupSchema = z
  .object({
    companyName: z.string().min(1).max(120),
    website: optionalHttpUrlSchema("Sponsor website"),
    contactName: z.string().min(1).max(120),
    contactEmail: z.string().email(),
    logoUrl: optionalHttpUrlSchema("Sponsor logo URL", 2_048, "image"),
    description: mediumText,
    tierId: z.string().min(1),
  })
  .superRefine((data, ctx) => {
    if (isPlaceholderEmail(data.contactEmail)) {
      ctx.addIssue({
        code: "custom",
        path: ["contactEmail"],
        message:
          "Contact email looks like a placeholder (example.com / .example / demo@…). Use a real address.",
      });
    }
    if (data.website && isPlaceholderUrl(data.website)) {
      ctx.addIssue({
        code: "custom",
        path: ["website"],
        message:
          "Website looks like a placeholder (example.com / .example). Use a real URL or leave blank.",
      });
    }
  });

const inventoryCommitmentInputSchema = z.object({
  itemKind: z.enum(["TIER", "ADDON"]),
  itemId: z.string().min(1),
  committed: z.number().int().min(0),
});

// ─── Inventory / revenue tracker (pure math + DB) ─────────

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
export function computeInventoryItem(source: InventoryItemSource): InventoryItem {
  const committed = Math.max(0, Math.floor(source.committed));
  const price = Math.max(0, Math.floor(source.price));
  const capacity = source.capacity == null ? null : Math.max(0, Math.floor(source.capacity));
  const remaining = capacity == null ? null : Math.max(0, capacity - committed);
  const committedRevenue = price * committed;
  // Spec: potentialRevenue is null when capacity is open; otherwise price×capacity
  // (comped price 0 → $0 potential, still included on the row).
  const potentialRevenue = capacity == null ? null : price * capacity;
  const pctSold = capacity == null || capacity === 0 ? null : committed / capacity;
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

  const remainingOpportunity = Math.max(0, totalPotentialRevenue - cappedCommittedRevenue);
  const soldThroughPct =
    totalPotentialRevenue > 0 ? cappedCommittedRevenue / totalPotentialRevenue : null;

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
    commitments.map((c) => [`${c.itemKind}:${c.itemId}`, c.committed] as const)
  );

  const sources: InventoryItemSource[] = [
    ...tiers.map((t) => ({
      itemKind: "TIER" as const,
      itemId: t.id,
      name: t.name,
      price: t.price,
      capacity: t.maxSponsors,
      committed: committedByKey.get(`TIER:${t.id}`) ?? 0,
    })),
    ...addOns.map((a) => ({
      itemKind: "ADDON" as const,
      itemId: a.id,
      name: a.name,
      price: a.price,
      capacity: a.inventory,
      committed: committedByKey.get(`ADDON:${a.id}`) ?? 0,
    })),
  ];

  return buildInventorySnapshot(sources);
}

/**
 * Upsert committed count for one tier or add-on. Returns the recomputed item.
 */
export async function setInventoryCommitment(
  eventId: string,
  itemKind: InventoryItemKind,
  itemId: string,
  committed: number,
  userId?: string | null
): Promise<InventoryItem> {
  const data = inventoryCommitmentInputSchema.parse({ itemKind, itemId, committed });

  if (data.itemKind === "TIER") {
    const tier = await prisma.sponsorTier.findFirst({
      where: { id: data.itemId, eventId, kind: "LEVEL" },
    });
    if (!tier) throw new Error("Sponsorship level not found for this event.");
  } else {
    const addOn = await prisma.sponsorAddOn.findFirst({
      where: { id: data.itemId, eventId },
    });
    if (!addOn) throw new Error("Add-on not found for this event.");
  }

  await prisma.sponsorInventoryCommitment.upsert({
    where: {
      eventId_itemKind_itemId: {
        eventId,
        itemKind: data.itemKind,
        itemId: data.itemId,
      },
    },
    create: {
      eventId,
      itemKind: data.itemKind,
      itemId: data.itemId,
      committed: data.committed,
      updatedBy: userId ?? null,
    },
    update: {
      committed: data.committed,
      updatedBy: userId ?? null,
    },
  });

  const snapshot = await getSponsorshipInventory(eventId);
  const item = snapshot.items.find(
    (i) => i.itemKind === data.itemKind && i.itemId === data.itemId
  );
  if (!item) throw new Error("Inventory item missing after commit.");
  return item;
}

/** Flip the public prospectus availability labels (default OFF). */
export async function setProspectusAvailabilityVisible(eventId: string, visible: boolean) {
  return prisma.event.update({
    where: { id: eventId },
    data: { showProspectusAvailability: visible },
    select: { id: true, showProspectusAvailability: true },
  });
}

// ─── Sponsorship levels (tiers) ───────────────────────────

export async function createTier(eventId: string, input: z.infer<typeof tierInputSchema>) {
  const data = tierInputSchema.parse(input);
  return prisma.sponsorTier.create({
    data: {
      ...data,
      benefits: {}, // legacy blob unused for builder tiers
      eventId,
    },
  });
}

export async function updateTier(tierId: string, input: Partial<z.infer<typeof tierInputSchema>>) {
  const data = tierInputSchema.partial().parse(input);
  return prisma.sponsorTier.update({ where: { id: tierId }, data });
}

export async function deleteTier(tierId: string) {
  const count = await prisma.eventSponsor.count({ where: { tierId } });
  if (count > 0) {
    throw new Error(`Cannot delete: ${count} sponsor(s) are on this level. Move them first.`);
  }
  return prisma.sponsorTier.delete({ where: { id: tierId } });
}

// ─── Benefits ─────────────────────────────────────────────

async function assertAddOnsOnEvent(eventId: string | null | undefined, addOnIds: string[]) {
  if (addOnIds.length === 0) return;
  if (!eventId) {
    throw new Error("Cannot grant benefits via add-on on a global (non-event) tier.");
  }
  const found = await prisma.sponsorAddOn.findMany({
    where: { id: { in: addOnIds }, eventId },
    select: { id: true },
  });
  if (found.length !== addOnIds.length) {
    throw new Error("One or more add-ons are not part of this event.");
  }
}

export async function createBenefit(tierId: string, input: z.infer<typeof benefitInputSchema>) {
  const data = benefitInputSchema.parse(input);
  const tier = await prisma.sponsorTier.findUniqueOrThrow({
    where: { id: tierId },
    select: { eventId: true },
  });
  await assertAddOnsOnEvent(tier.eventId, data.alsoGrantedByAddOnIds);
  return prisma.sponsorBenefit.create({ data: { ...data, tierId } });
}

export async function updateBenefit(benefitId: string, input: Partial<z.infer<typeof benefitInputSchema>>) {
  const data = benefitInputSchema.partial().parse(input);
  if (data.alsoGrantedByAddOnIds !== undefined) {
    const existing = await prisma.sponsorBenefit.findUniqueOrThrow({
      where: { id: benefitId },
      include: { tier: { select: { eventId: true } } },
    });
    await assertAddOnsOnEvent(existing.tier.eventId, data.alsoGrantedByAddOnIds);
  }
  return prisma.sponsorBenefit.update({ where: { id: benefitId }, data });
}

export async function deleteBenefit(benefitId: string) {
  return prisma.sponsorBenefit.delete({ where: { id: benefitId } });
}

/**
 * Ensure SponsorBenefitStatus rows exist for every benefit in the effective
 * union (tier ∪ add-on-granted). Creates missing rows with completed=false;
 * does not delete orphan rows for benefits no longer in the set.
 */
export async function ensureBenefitStatusRows(eventSponsorId: string, benefitIds: string[]) {
  if (benefitIds.length === 0) return [];
  const existing = await prisma.sponsorBenefitStatus.findMany({
    where: { eventSponsorId, benefitId: { in: benefitIds } },
    select: { benefitId: true },
  });
  const have = new Set(existing.map((r) => r.benefitId));
  const missing = benefitIds.filter((id) => !have.has(id));
  if (missing.length > 0) {
    await prisma.sponsorBenefitStatus.createMany({
      data: missing.map((benefitId) => ({
        eventSponsorId,
        benefitId,
        completed: false,
      })),
      skipDuplicates: true,
    });
  }
  return prisma.sponsorBenefitStatus.findMany({
    where: { eventSponsorId, benefitId: { in: benefitIds } },
  });
}

/**
 * Load effective benefits (tier ∪ purchased-add-on grants) for one EventSponsor
 * and ensure fulfillment checklist rows exist for that union.
 */
export async function getEffectiveBenefitsForEventSponsor(eventSponsorId: string) {
  const es = await prisma.eventSponsor.findUniqueOrThrow({
    where: { id: eventSponsorId },
    include: {
      tier: {
        include: {
          benefitItems: { orderBy: { displayOrder: "asc" } },
        },
      },
      addOns: { select: { addOnId: true } },
    },
  });

  // Event-scoped benefits (candidates for add-on grants). Benefits live under
  // tiers; we scan all tiers for this event. Global tiers (eventId null) are
  // only included when they are the sponsor's own tier (already in tierBenefits).
  const eventTiers = await prisma.sponsorTier.findMany({
    where: { eventId: es.eventId },
    include: { benefitItems: { orderBy: { displayOrder: "asc" } } },
  });
  const eventBenefits = eventTiers.flatMap((t) => t.benefitItems);

  const effective = computeEffectiveBenefits(
    es.tier.benefitItems,
    eventBenefits,
    es.addOns.map((a) => a.addOnId)
  );

  const statuses = await ensureBenefitStatusRows(
    eventSponsorId,
    effective.map((b) => b.id)
  );

  return { benefits: effective, statuses, eventSponsor: es };
}

/**
 * Sponsor/organizer checklist toggle: has this sponsor taken advantage of
 * the benefit yet? Upserts the status row. Benefit must be in the effective
 * union (tier or add-on-granted) for this sponsor.
 */
export async function setBenefitStatus(opts: {
  eventSponsorId: string;
  benefitId: string;
  completed: boolean;
  byUserId?: string | null;
  notes?: string | null;
}) {
  const { eventSponsorId, benefitId, completed, byUserId, notes } = opts;

  // Money-adjacent: only allow checklist rows for benefits the sponsor is
  // entitled to (tier ∪ purchased add-on grants).
  const { benefits } = await getEffectiveBenefitsForEventSponsor(eventSponsorId);
  if (!benefits.some((b) => b.id === benefitId)) {
    throw new Error("This benefit is not part of the sponsor's entitlements.");
  }

  return prisma.sponsorBenefitStatus.upsert({
    where: { eventSponsorId_benefitId: { eventSponsorId, benefitId } },
    create: {
      eventSponsorId,
      benefitId,
      completed,
      completedAt: completed ? new Date() : null,
      completedBy: completed ? byUserId ?? null : null,
      notes: notes ?? null,
    },
    update: {
      completed,
      completedAt: completed ? new Date() : null,
      completedBy: completed ? byUserId ?? null : null,
      ...(notes !== undefined ? { notes } : {}),
    },
  });
}

// ─── Add-on sponsorships ──────────────────────────────────

export async function createAddOn(eventId: string, input: z.infer<typeof addOnInputSchema>) {
  if (!eventId) throw new Error("Event is required.");
  const data = addOnInputSchema.parse(input);
  // Money: price is integer cents (already validated). Refuse non-finite just in case.
  if (!Number.isFinite(data.price) || !Number.isInteger(data.price)) {
    throw new Error("Add-on price must be a whole number of cents.");
  }
  return prisma.sponsorAddOn.create({ data: { ...data, eventId } });
}

export async function updateAddOn(
  addOnId: string,
  input: Partial<z.infer<typeof addOnFieldsSchema>>,
  opts?: { eventId?: string }
) {
  const data = addOnUpdateSchema.parse(input);
  if (data.price !== undefined) {
    if (!Number.isFinite(data.price) || !Number.isInteger(data.price)) {
      throw new Error("Add-on price must be a whole number of cents.");
    }
  }
  if (Object.keys(data).length === 0) {
    throw new Error("No add-on fields to update.");
  }
  if (opts?.eventId) {
    const existing = await prisma.sponsorAddOn.findFirst({
      where: { id: addOnId, eventId: opts.eventId },
      select: { id: true },
    });
    if (!existing) throw new Error("Add-on not found for this event.");
  }
  return prisma.sponsorAddOn.update({ where: { id: addOnId }, data });
}

export async function deleteAddOn(addOnId: string, opts?: { eventId?: string }) {
  if (opts?.eventId) {
    const existing = await prisma.sponsorAddOn.findFirst({
      where: { id: addOnId, eventId: opts.eventId },
      select: { id: true },
    });
    if (!existing) throw new Error("Add-on not found for this event.");
  }
  const count = await prisma.eventSponsorAddOn.count({ where: { addOnId } });
  if (count > 0) {
    throw new Error(`Cannot delete: ${count} sponsor(s) have purchased this add-on.`);
  }
  return prisma.sponsorAddOn.delete({ where: { id: addOnId } });
}

/**
 * Inventory-safe add-on claim. Runs in a transaction: counts existing
 * purchases and refuses when the inventory limit is hit.
 * Requires the add-on and event-sponsor to belong to the same event.
 */
export async function purchaseAddOn(eventSponsorId: string, addOnId: string) {
  const purchase = await prisma.$transaction(async (tx) => {
    const [addOn, eventSponsor] = await Promise.all([
      tx.sponsorAddOn.findUniqueOrThrow({ where: { id: addOnId } }),
      tx.eventSponsor.findUniqueOrThrow({
        where: { id: eventSponsorId },
        select: { id: true, eventId: true },
      }),
    ]);
    if (addOn.eventId !== eventSponsor.eventId) {
      throw new Error("Add-on does not belong to this event.");
    }
    if (!addOn.isActive) throw new Error("This add-on is no longer available.");
    const taken = await tx.eventSponsorAddOn.count({ where: { addOnId } });
    if (taken >= addOn.inventory) {
      throw new Error(`${addOn.name} is sold out.`);
    }
    return tx.eventSponsorAddOn.create({ data: { eventSponsorId, addOnId } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  // Refresh fulfillment checklist so add-on-granted benefits appear immediately.
  // Do not fail the purchase if checklist materialization errors — the claim
  // already committed; organizer can re-open the sponsor row to rebuild rows.
  try {
    await getEffectiveBenefitsForEventSponsor(eventSponsorId);
  } catch (err) {
    log.error("purchaseAddOn: checklist refresh failed after claim", err);
  }
  return purchase;
}

export async function removeAddOnPurchase(eventSponsorId: string, addOnId: string) {
  return prisma.eventSponsorAddOn.delete({
    where: { eventSponsorId_addOnId: { eventSponsorId, addOnId } },
  });
}

export async function setAddOnPaid(eventSponsorId: string, addOnId: string, paid: boolean) {
  return prisma.eventSponsorAddOn.update({
    where: { eventSponsorId_addOnId: { eventSponsorId, addOnId } },
    data: { paid },
  });
}

// ─── Booth inventory & picker ─────────────────────────────

/** Bulk-create booth inventory, e.g. 20 × 10x10 starting at #101. */
export async function createBooths(eventId: string, input: z.infer<typeof boothBulkInputSchema>) {
  const data = boothBulkInputSchema.parse(input);
  const rows = Array.from({ length: data.count }, (_, i) => ({
    eventId,
    boothNumber: `${data.prefix}${data.startNumber + i}`,
    sizeLabel: data.sizeLabel,
    price: data.price ?? null,
    tierIds: data.tierIds,
  }));
  return prisma.boothSpace.createMany({ data: rows, skipDuplicates: true });
}

export async function updateBooth(
  boothId: string,
  data: Partial<{ sizeLabel: string; price: number | null; tierIds: string[]; notes: string | null; status: "AVAILABLE" | "BLOCKED" }>
) {
  const updated = await prisma.boothSpace.updateMany({
    where: { id: boothId, status: { not: "RETIRED" } },
    data,
  });
  if (updated.count === 0) {
    const booth = await prisma.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
    throwIfBoothRetired(booth.status);
    throw new Error("Booth could not be updated.");
  }
  return prisma.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
}

export async function deleteBooth(boothId: string) {
  const booth = await prisma.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
  throwIfBoothRetired(booth.status);
  if (booth.status === "ASSIGNED") {
    throw new Error("Cannot delete an assigned booth. Release it first.");
  }
  const deleted = await prisma.boothSpace.deleteMany({
    where: { id: boothId, status: { not: "RETIRED" } },
  });
  if (deleted.count === 0) {
    const current = await prisma.boothSpace.findUnique({ where: { id: boothId } });
    if (!current) throw new Error("Booth not found.");
    throwIfBoothRetired(current.status);
    if (current.status === "ASSIGNED") {
      throw new Error("Cannot delete an assigned booth. Release it first.");
    }
    throw new Error("Booth could not be deleted.");
  }
  return booth;
}

function boothIsClaimable(booth: { status: string; heldUntil: Date | null; eventSponsorId: string | null }, eventSponsorId: string) {
  if (booth.status === "AVAILABLE") return true;
  if (booth.status === "HELD" && booth.eventSponsorId === eventSponsorId) return true;
  if (booth.status === "HELD" && booth.heldUntil && booth.heldUntil < new Date()) return true;
  return false;
}

/** Booths this sponsor's level is allowed to pick, with live availability. */
export async function listBoothsForSponsor(eventSponsorId: string) {
  const es = await prisma.eventSponsor.findUniqueOrThrow({
    where: { id: eventSponsorId },
    include: { tier: true },
  });
  const booths = await prisma.boothSpace.findMany({
    where: { eventId: es.eventId },
    orderBy: [{ sizeLabel: "asc" }, { boothNumber: "asc" }],
  });
  const sizeOptions = es.tier.boothSizeOptions;
  const now = new Date();
  return booths
    .filter((b) => {
      if (b.status === "BLOCKED" || b.status === "RETIRED") return false;
      if (sizeOptions.length > 0 && !sizeOptions.includes(b.sizeLabel)) return false;
      if (b.tierIds.length > 0 && !b.tierIds.includes(es.tierId)) return false;
      return true;
    })
    .map((b) => ({
      ...b,
      isFree:
        b.status === "AVAILABLE" ||
        (b.status === "HELD" && !!b.heldUntil && b.heldUntil < now),
    }));
}

/**
 * The sponsor's currently-active booth: assigned, or held with an
 * unexpired hold. Pure helper so client components don't need Date.now().
 */
export function activeBoothFor<T extends { status: string; heldUntil: Date | null }>(booths: T[]): T | undefined {
  const now = new Date();
  return booths.find(
    (b) => b.status === "ASSIGNED" || (b.status === "HELD" && !!b.heldUntil && b.heldUntil > now)
  );
}

/**
 * Place a 30-minute hold on a booth. Transactional & conflict-safe:
 * a concurrent claim of the same booth loses. Any prior un-confirmed hold
 * by the same sponsor is released.
 */
export async function holdBooth(eventSponsorId: string, boothId: string) {
  return prisma.$transaction(async (tx) => {
    const es = await tx.eventSponsor.findUniqueOrThrow({
      where: { id: eventSponsorId },
      include: { tier: true },
    });
    const existing = await tx.boothSpace.findFirst({
      where: { eventSponsorId, status: "ASSIGNED" },
    });
    if (existing) {
      throw new Error(`You already have booth ${existing.boothNumber}. Release it before picking another.`);
    }

    const booth = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
    throwIfBoothRetired(booth.status);
    if (booth.eventId !== es.eventId) throw new Error("Booth belongs to a different event.");
    if (es.tier.boothSizeOptions.length > 0 && !es.tier.boothSizeOptions.includes(booth.sizeLabel)) {
      throw new Error(`Your level allows ${es.tier.boothSizeOptions.join(" or ")} booths only.`);
    }
    if (booth.tierIds.length > 0 && !booth.tierIds.includes(es.tierId)) {
      throw new Error("This booth is reserved for a different sponsorship level.");
    }
    if (!boothIsClaimable(booth, eventSponsorId)) {
      throw new Error(`Booth ${booth.boothNumber} was just taken. Pick another.`);
    }

    // Release any prior hold by this sponsor
    await tx.boothSpace.updateMany({
      where: { eventSponsorId, status: "HELD", id: { not: boothId } },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });

    const heldUntil = new Date(Date.now() + BOOTH_HOLD_MINUTES * 60 * 1000);
    const updated = await tx.boothSpace.updateMany({
      where: {
        id: boothId,
        OR: [
          { status: "AVAILABLE" },
          { status: "HELD", eventSponsorId },
          { status: "HELD", heldUntil: { lt: new Date() } },
        ],
      },
      data: { status: "HELD", eventSponsorId, heldUntil },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
      throwIfBoothRetired(current.status);
      throw new Error(`Booth ${booth.boothNumber} was just taken. Pick another.`);
    }
    return tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/** Confirm the held booth → ASSIGNED, and denormalize onto EventSponsor. */
export async function confirmBooth(eventSponsorId: string, boothId: string) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, eventSponsorId, status: "HELD" },
      data: { status: "ASSIGNED", heldUntil: null },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
      throwIfBoothRetired(current.status);
      throw new Error("Your hold expired or the booth was released. Pick again.");
    }
    const booth = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
    await tx.eventSponsor.update({
      where: { id: eventSponsorId },
      data: { boothNumber: booth.boothNumber, boothLocation: `${booth.sizeLabel} booth ${booth.boothNumber}` },
    });
    return booth;
  });
}

export async function releaseBooth(boothId: string) {
  return prisma.$transaction(async (tx) => {
    const booth = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
    throwIfBoothRetired(booth.status);
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, status: { not: "RETIRED" } },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
      throwIfBoothRetired(current.status);
      throw new Error("Booth could not be released.");
    }
    if (booth.eventSponsorId) {
      await tx.eventSponsor.update({
        where: { id: booth.eventSponsorId },
        data: { boothNumber: null, boothLocation: null },
      });
    }
    return tx.boothSpace.findUniqueOrThrow({ where: { id: boothId } });
  });
}

/** Availability summary for the prospectus page, e.g. {"10x10": {total, available}}. */
export async function boothAvailability(eventId: string) {
  const booths = await prisma.boothSpace.findMany({ where: { eventId } });
  const now = new Date();
  const summary: Record<string, { total: number; available: number }> = {};
  for (const b of booths) {
    if (b.status === "BLOCKED" || b.status === "RETIRED") continue;
    summary[b.sizeLabel] ??= { total: 0, available: 0 };
    summary[b.sizeLabel].total += 1;
    const free =
      b.status === "AVAILABLE" || (b.status === "HELD" && !!b.heldUntil && b.heldUntil < now);
    if (free) summary[b.sizeLabel].available += 1;
  }
  return summary;
}

// ─── Virtual tradeshow booth ──────────────────────────────

export async function upsertVirtualBooth(eventSponsorId: string, input: z.infer<typeof virtualBoothInputSchema>) {
  const data = virtualBoothInputSchema.parse(input);
  const clean = { ...data, videoUrl: data.videoUrl || null };
  return prisma.virtualBooth.upsert({
    where: { eventSponsorId },
    create: { eventSponsorId, ...clean },
    update: clean,
  });
}

async function requireBooth(eventSponsorId: string) {
  const booth = await prisma.virtualBooth.findUnique({ where: { eventSponsorId } });
  if (booth) return booth;
  return prisma.virtualBooth.create({ data: { eventSponsorId } });
}

export async function addOffer(eventSponsorId: string, input: z.infer<typeof offerInputSchema>) {
  const data = offerInputSchema.parse(input);
  const booth = await requireBooth(eventSponsorId);
  const count = await prisma.virtualBoothOffer.count({ where: { boothId: booth.id } });
  if (count >= MAX_OFFERS_PER_BOOTH) {
    throw new Error(`Up to ${MAX_OFFERS_PER_BOOTH} offers per booth. Remove one first.`);
  }
  return prisma.virtualBoothOffer.create({
    data: { ...data, boothId: booth.id, displayOrder: count },
  });
}

export async function updateOffer(offerId: string, input: Partial<z.infer<typeof offerInputSchema>>) {
  const data = offerInputSchema.partial().parse(input);
  return prisma.virtualBoothOffer.update({ where: { id: offerId }, data });
}

export async function deleteOffer(offerId: string) {
  return prisma.virtualBoothOffer.delete({ where: { id: offerId } });
}

export async function addAsset(eventSponsorId: string, input: z.infer<typeof assetInputSchema>) {
  const data = assetInputSchema.parse(input);
  const booth = await requireBooth(eventSponsorId);
  const count = await prisma.virtualBoothAsset.count({ where: { boothId: booth.id } });
  return prisma.virtualBoothAsset.create({
    data: { ...data, boothId: booth.id, displayOrder: count },
  });
}

export async function deleteAsset(assetId: string) {
  return prisma.virtualBoothAsset.delete({ where: { id: assetId } });
}

// ─── Sponsors on an event ─────────────────────────────────

/**
 * Organizer adds a sponsor at a level (or a company signs up). Enforces the
 * level's maxSponsors inventory limit.
 */
export async function addSponsorToEvent(eventId: string, input: z.infer<typeof sponsorSignupSchema>) {
  const data = sponsorSignupSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const tier = await tx.sponsorTier.findUniqueOrThrow({ where: { id: data.tierId } });
    if (tier.maxSponsors != null) {
      const taken = await tx.eventSponsor.count({ where: { eventId, tierId: tier.id } });
      if (taken >= tier.maxSponsors) {
        throw new Error(`${tier.name} is sold out (${tier.maxSponsors} max).`);
      }
    }
    let sponsor = await tx.sponsor.findFirst({
      where: { contactEmail: { equals: data.contactEmail, mode: "insensitive" } },
    });
    if (!sponsor) {
      sponsor = await tx.sponsor.create({
        data: {
          companyName: data.companyName,
          website: data.website || null,
          logoUrl: data.logoUrl || null,
          description: data.description || null,
          contactName: data.contactName,
          contactEmail: data.contactEmail,
        },
      });
    }
    await ensurePrimaryFromEmbedded(
      { kind: "sponsor", id: sponsor.id },
      { name: data.contactName, email: data.contactEmail },
      tx
    );
    const existing = await tx.eventSponsor.findFirst({
      where: { eventId, sponsorId: sponsor.id },
    });
    if (existing) {
      throw new Error(`${sponsor.companyName} is already a sponsor of this event.`);
    }
    return tx.eventSponsor.create({
      data: { eventId, sponsorId: sponsor.id, tierId: tier.id },
      include: { sponsor: true, tier: true },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function setSponsorPaid(eventSponsorId: string, paid: boolean) {
  return prisma.eventSponsor.update({ where: { id: eventSponsorId }, data: { paid } });
}

/**
 * Set or clear EventSponsor.logoUrl (#1220). Empty/null clears the
 * event-scoped override; the company Sponsor.logoUrl is left untouched.
 * data: URIs and other non-HTTPS schemes fail closed via the shared
 * image-URL normalizer.
 */
export async function setEventSponsorLogoUrl(
  eventSponsorId: string,
  logoUrl: string | null | undefined
) {
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { id: true },
  });
  if (!es) throw new Error('Sponsorship not found.');

  const normalized =
    logoUrl == null || logoUrl === ''
      ? null
      : normalizeOptionalHttpUrl(logoUrl, {
          label: 'Sponsor logo URL',
          kind: 'image',
        });

  return prisma.eventSponsor.update({
    where: { id: eventSponsorId },
    data: { logoUrl: normalized },
  });
}

/**
 * Set or clear EventSponsor.contractUrl. The URL is sealed at rest under
 * FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL (#95 / I-14). Empty/null clears.
 * Prefer this over raw prisma writes so dual-write sealing stays consistent.
 */
export async function setEventSponsorContractUrl(
  eventSponsorId: string,
  contractUrl: string | null | undefined
) {
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { id: true },
  });
  if (!es) throw new Error("Sponsorship not found.");

  const normalized =
    contractUrl == null || contractUrl === ""
      ? null
      : normalizeOptionalHttpUrl(contractUrl, { label: "Contract URL" });

  const updated = await prisma.eventSponsor.update({
    where: { id: eventSponsorId },
    data: {
      contractUrl: sealEventSponsorContractUrl(normalized),
    },
  });
  return withOpenedEventSponsorContractUrl(updated);
}

/**
 * Load one EventSponsor with contractUrl opened for application use.
 * Dual-read: sealed blobs decrypt; legacy plaintext passes through.
 */
export async function getEventSponsorWithContractUrl(eventSponsorId: string) {
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
  });
  if (!es) return null;
  return withOpenedEventSponsorContractUrl(es);
}

export async function removeSponsorFromEvent(eventSponsorId: string) {
  return prisma.eventSponsor.delete({ where: { id: eventSponsorId } });
}

/**
 * Portal access: the signed-in Clerk user may open an EventSponsor when
 * their Sponsor record is linked to their Clerk id, or their email matches
 * the sponsor contact email (which auto-links the account), or they're an
 * organizer/admin (checked by the caller).
 */
export async function sponsorForUser(clerkUserId: string, email?: string | null) {
  let sponsor = await prisma.sponsor.findFirst({
    where: { clerkUserId },
    include: { contacts: true },
  });
  if (!sponsor && email) {
    sponsor = await prisma.sponsor.findFirst({
      where: {
        OR: [
          { contactEmail: { equals: email, mode: "insensitive" } },
          {
            contacts: {
              some: { email: { equals: email, mode: "insensitive" } },
            },
          },
        ],
      },
      include: { contacts: true },
    });
    if (sponsor && !sponsor.clerkUserId) {
      sponsor = await prisma.sponsor.update({
        where: { id: sponsor.id },
        data: { clerkUserId },
        include: { contacts: true },
      });
    }
  }
  return sponsor;
}

// ─── #139 Comp tickets (allotment + claim links) ──────────

export {
  buildCompClaimPath,
  buildCompClaimUrl,
  computeCompAllotmentUsage,
  resolveCompAllotment,
  mergeCompAllotmentOverride,
  hashCompClaimToken,
  issueCompClaimToken,
  isCompClaimTokenShape,
  compClaimUnavailableReason,
} from "@/lib/sponsor-comp-tickets";

const COMP_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const allocateCompTicketsSchema = z.object({
  eventSponsorId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  count: z.number().int().min(1).max(100),
  /** Optional absolute expiry; omit for no expiry. */
  expiresAt: z.date().nullable().optional(),
});

export type CompTicketUsageSummary = ReturnType<typeof computeCompAllotmentUsage> & {
  eventSponsorId: string;
  eventId: string;
  eventSlug: string;
  tierTicketsIncluded: number;
  overrideAllotment: number | null;
};

/**
 * Load allotment + seat usage for one EventSponsor.
 */
export async function getCompTicketUsage(
  eventSponsorId: string
): Promise<CompTicketUsageSummary> {
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: {
      id: true,
      eventId: true,
      customBenefits: true,
      tier: { select: { ticketsIncluded: true } },
      event: { select: { slug: true } },
      compTickets: { select: { status: true } },
    },
  });
  if (!es) throw new Error("Sponsorship not found.");

  const allotment = resolveCompAllotment({
    tierTicketsIncluded: es.tier.ticketsIncluded,
    customBenefits: es.customBenefits,
  });
  const overrideRaw =
    es.customBenefits &&
    typeof es.customBenefits === "object" &&
    !Array.isArray(es.customBenefits)
      ? (es.customBenefits as Record<string, unknown>).compTicketAllotment
      : null;
  const overrideAllotment =
    typeof overrideRaw === "number" && Number.isFinite(overrideRaw)
      ? Math.max(0, Math.floor(overrideRaw))
      : null;

  const usage = computeCompAllotmentUsage(allotment, es.compTickets);
  return {
    ...usage,
    eventSponsorId: es.id,
    eventId: es.eventId,
    eventSlug: es.event.slug,
    tierTicketsIncluded: es.tier.ticketsIncluded,
    overrideAllotment,
  };
}

/**
 * Organizer override for this EventSponsor's comp allotment.
 * Stored in customBenefits.compTicketAllotment (no schema change).
 * Pass null to clear and fall back to tier.ticketsIncluded.
 */
export async function setCompTicketAllotmentOverride(
  eventSponsorId: string,
  allotment: number | null
) {
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { id: true, customBenefits: true },
  });
  if (!es) throw new Error("Sponsorship not found.");

  if (allotment != null && (!Number.isFinite(allotment) || allotment < 0)) {
    throw new Error("Allotment must be a non-negative integer.");
  }

  // Refuse to drop allotment below seats already issued (non-revoked).
  if (allotment != null) {
    const usage = await getCompTicketUsage(eventSponsorId);
    if (Math.floor(allotment) < usage.used) {
      throw new Error(
        `Cannot set allotment to ${Math.floor(allotment)}: ${usage.used} pass(es) already allocated.`
      );
    }
  }

  const next = mergeCompAllotmentOverride(es.customBenefits, allotment);
  return prisma.eventSponsor.update({
    where: { id: eventSponsorId },
    data: {
      customBenefits:
        next === null
          ? Prisma.DbNull
          : (next as Prisma.InputJsonValue),
    },
  });
}

export type AllocatedCompTicket = {
  id: string;
  claimToken: string;
  claimPath: string;
  claimUrl: string;
  ticketTypeId: string | null;
  claimTokenExpiresAt: Date | null;
  status: "ALLOCATED";
};

/**
 * Generate per-seat SponsorCompTicket rows with hashed claim tokens.
 * Enforces allotment: used + count must not exceed allotment.
 * Returns raw tokens once (never stored).
 */
export async function allocateCompTickets(
  input: z.infer<typeof allocateCompTicketsSchema>
): Promise<{ seats: AllocatedCompTicket[]; usage: CompTicketUsageSummary }> {
  const data = allocateCompTicketsSchema.parse(input);

  const es = await prisma.eventSponsor.findUnique({
    where: { id: data.eventSponsorId },
    select: {
      id: true,
      eventId: true,
      customBenefits: true,
      tier: { select: { ticketsIncluded: true } },
      event: { select: { id: true, slug: true } },
    },
  });
  if (!es) throw new Error("Sponsorship not found.");

  const ticketType = await prisma.ticketType.findFirst({
    where: { id: data.ticketTypeId, eventId: es.eventId },
    select: { id: true, name: true },
  });
  if (!ticketType) throw new Error("Ticket type not found for this event.");

  // Serializable so two concurrent allocate calls cannot overshoot allotment.
  const seats = await prisma.$transaction(
    async (tx) => {
      const existing = await tx.sponsorCompTicket.findMany({
        where: { eventSponsorId: es.id },
        select: { status: true },
      });
      const allotment = resolveCompAllotment({
        tierTicketsIncluded: es.tier.ticketsIncluded,
        customBenefits: es.customBenefits,
      });
      const usage = computeCompAllotmentUsage(allotment, existing);
      if (!usage.canAllocate(data.count)) {
        throw new Error(
          `Allotment exceeded: ${usage.remaining} of ${usage.allotment} remaining; requested ${data.count}.`
        );
      }

      const created: AllocatedCompTicket[] = [];
      for (let i = 0; i < data.count; i += 1) {
        const issued = issueCompClaimToken({
          expiresAt: data.expiresAt ?? null,
        });
        const row = await tx.sponsorCompTicket.create({
          data: {
            eventSponsorId: es.id,
            eventId: es.eventId,
            ticketTypeId: ticketType.id,
            claimTokenHash: issued.tokenHash,
            claimTokenExpiresAt: issued.expiresAt,
            status: "ALLOCATED",
          },
          select: {
            id: true,
            ticketTypeId: true,
            claimTokenExpiresAt: true,
            status: true,
          },
        });
        created.push({
          id: row.id,
          claimToken: issued.token,
          claimPath: buildCompClaimPath(es.event.slug, issued.token),
          claimUrl: buildCompClaimUrl(es.event.slug, issued.token),
          ticketTypeId: row.ticketTypeId,
          claimTokenExpiresAt: row.claimTokenExpiresAt,
          status: "ALLOCATED",
        });
      }
      return created;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  );

  const usage = await getCompTicketUsage(es.id);
  return { seats, usage };
}

/**
 * Mark an open seat as SENT (optional lifecycle step after sharing the link).
 */
export async function markCompTicketSent(compTicketId: string) {
  const updated = await prisma.sponsorCompTicket.updateMany({
    where: {
      id: compTicketId,
      status: { in: ["ALLOCATED", "SENT"] },
    },
    data: { status: "SENT" },
  });
  if (updated.count !== 1) {
    throw new Error("Pass not found or is no longer open.");
  }
  return prisma.sponsorCompTicket.findUniqueOrThrow({ where: { id: compTicketId } });
}

/**
 * Revoke an unclaimed seat; frees allotment capacity.
 * Claimed seats cannot be revoked (cancel the registration separately).
 */
export async function revokeCompTicket(compTicketId: string) {
  const row = await prisma.sponsorCompTicket.findUnique({
    where: { id: compTicketId },
    select: { id: true, status: true },
  });
  if (!row) throw new Error("Pass not found.");
  if (row.status === "CLAIMED") {
    throw new Error("Claimed passes cannot be revoked; cancel the registration instead.");
  }
  if (row.status === "REVOKED") return row;
  return prisma.sponsorCompTicket.update({
    where: { id: compTicketId },
    data: { status: "REVOKED" },
  });
}

export type ClaimCompTicketInput = {
  claimToken: string;
  eventSlug: string;
  firstName: string;
  lastName: string;
  email: string;
  answers?: RegistrationAnswerInput;
};

/**
 * Public redemption: validate token hash + status + expiry, create a real
 * unpaid Registration (CONFIRMED, paidAmountCents 0), mark seat CLAIMED.
 */
export async function claimCompTicket(input: ClaimCompTicketInput): Promise<{
  registrationId: string;
  eventId: string;
  eventSlug: string;
}> {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim().toLowerCase();
  if (
    !firstName ||
    !lastName ||
    firstName.length > 100 ||
    lastName.length > 100 ||
    !COMP_EMAIL.test(email) ||
    email.length > 320
  ) {
    throw new Error("Enter a valid attendee name and email.");
  }
  if (!isCompClaimTokenShape(input.claimToken)) {
    throw new Error("This claim link is invalid.");
  }

  const tokenHash = hashCompClaimToken(input.claimToken);

  try {
    const result = await runInventoryTransaction(async (tx) => {
      const seat = await tx.sponsorCompTicket.findUnique({
        where: { claimTokenHash: tokenHash },
        include: {
          event: {
            select: {
              id: true,
              slug: true,
              name: true,
            },
          },
        },
      });
      if (!seat) throw new Error("CLAIM:This claim link is invalid.");

      const unavailable = compClaimUnavailableReason({
        status: seat.status,
        claimTokenExpiresAt: seat.claimTokenExpiresAt,
        eventSlug: seat.event.slug,
        expectedEventSlug: input.eventSlug,
      });
      if (unavailable) throw new Error(`CLAIM:${unavailable}`);

      if (!seat.ticketTypeId) {
        throw new Error("CLAIM:This pass is not bound to a ticket type.");
      }

      const questions = await tx.registrationQuestion.findMany({
        where: { eventId: seat.eventId, active: true },
        select: {
          id: true,
          label: true,
          helpText: true,
          type: true,
          options: true,
          required: true,
          displayOrder: true,
          ticketTypeIds: true,
          conditionalQuestionId: true,
          conditionalEquals: true,
        },
      });
      const validation = validateRegistrationAnswers(
        questions,
        seat.ticketTypeId,
        input.answers ?? {}
      );
      if (!validation.ok) throw new Error(`CLAIM:${validation.error}`);

      // Create real registration without payment; occupies inventory.
      // requireTicketSalesOpen: false — comps redeem even when public sales close.
      const registration = await createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: false,
        data: {
          eventId: seat.eventId,
          ticketTypeId: seat.ticketTypeId,
          clerkUserId: `sponsor_comp_${seat.id}`,
          firstName,
          lastName,
          email,
          status: "CONFIRMED",
          paidAmountCents: 0,
          organization: null,
        },
      });

      if (validation.values.length) {
        await tx.registrationAnswer.createMany({
          data: toRegistrationAnswerCreateRows(
            registration.id,
            validation.values,
            questions
          ),
        });
      }

      const claimed = await tx.sponsorCompTicket.updateMany({
        where: {
          id: seat.id,
          status: { in: ["ALLOCATED", "SENT"] },
          claimedByRegistrationId: null,
        },
        data: {
          status: "CLAIMED",
          claimedByEmail: email,
          claimedByRegistrationId: registration.id,
        },
      });
      if (claimed.count !== 1) {
        // Race: another claim won. Leave the orphan registration? Prefer fail
        // loudly; inventory will hold a cancelled path — cancel the reg.
        await tx.registration.update({
          where: { id: registration.id },
          data: { status: "CANCELLED" },
        });
        throw new Error("CLAIM:This complimentary pass has already been claimed.");
      }

      return {
        registrationId: registration.id,
        eventId: seat.eventId,
        eventSlug: seat.event.slug,
      };
    });
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CLAIM:")) {
      throw new Error(error.message.slice(6));
    }
    if (error instanceof TicketInventoryError) {
      throw new Error(error.message);
    }
    throw error;
  }
}

/**
 * Look up a claim seat by raw token for the public claim page (no mutation).
 */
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

/**
 * Batch usage for organizer sponsorship list (one query for all sponsors on event).
 */
export async function getCompTicketUsageByEvent(eventId: string) {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: {
      id: true,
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
  for (const es of sponsors) {
    const allotment = resolveCompAllotment({
      tierTicketsIncluded: es.tier.ticketsIncluded,
      customBenefits: es.customBenefits,
    });
    const overrideRaw =
      es.customBenefits &&
      typeof es.customBenefits === "object" &&
      !Array.isArray(es.customBenefits)
        ? (es.customBenefits as Record<string, unknown>).compTicketAllotment
        : null;
    const overrideAllotment =
      typeof overrideRaw === "number" && Number.isFinite(overrideRaw)
        ? Math.max(0, Math.floor(overrideRaw))
        : null;
    map.set(es.id, {
      ...computeCompAllotmentUsage(allotment, es.compTickets),
      tierTicketsIncluded: es.tier.ticketsIncluded,
      overrideAllotment,
    });
  }
  return map;
}

