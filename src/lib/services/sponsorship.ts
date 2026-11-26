/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import { assertNoActiveRegistration } from "@/lib/registrations/existing";
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";
import { toRegistrationAnswerCreateRows } from "@/lib/registration-answer-encryption";
import {
  activeBoothFor,
  boothAvailability,
  buildInventorySnapshot,
  computeInventoryItem,
  computeInventoryKpis,
  findCompTicketByClaimToken,
  getCompTicketUsage,
  getCompTicketUsageByEvent,
  getEventSponsorWithContractUrl,
  getSponsorshipInventory,
  listBoothsForSponsor,
  type CompTicketUsageSummary,
  type InventoryItem,
  type InventoryItemKind,
  type InventoryItemSource,
  type InventoryKpis,
} from "@/lib/services/sponsorship-read";
import {
  sealEventSponsorContractUrl,
  withOpenedEventSponsorContractUrl,
} from "@/lib/event-sponsor-contract-encryption";

export {
  activeBoothFor,
  boothAvailability,
  buildInventorySnapshot,
  computeInventoryItem,
  computeInventoryKpis,
  findCompTicketByClaimToken,
  getCompTicketUsage,
  getCompTicketUsageByEvent,
  getEventSponsorWithContractUrl,
  getSponsorshipInventory,
  listBoothsForSponsor,
};
export type {
  CompTicketUsageSummary,
  InventoryItem,
  InventoryItemKind,
  InventoryItemSource,
  InventoryKpis,
};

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

/**
 * A blank event id must not become a where-clause that matches every row.
 * Callers that cannot resolve an event fail closed.
 */
function requireEventId(eventId: string): void {
  if (typeof eventId !== "string" || eventId.length === 0) {
    throw new Error("Event is required.");
  }
}

/**
 * A non-string id is a Prisma filter (`{ not: "" }` matches every row) and
 * is rejected before any lookup or write. A blank id is not a record id.
 */
function requireRecordId(id: string, label: string): void {
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`${label} is required.`);
  }
}

/**
 * Legacy catalog tiers (`eventId === null`, the original global seed) may be
 * attached to an event. A tier owned by a different event may not: maxSponsors
 * is counted per event, so attaching it would bypass the owning event's cap.
 * Null is not treated as "matches this event"; it is its own branch.
 */
function assertTierAttachableToEvent(
  tier: { eventId: string | null },
  eventId: string,
): "global" | "event" {
  if (tier.eventId === null) return "global";
  if (tier.eventId === eventId) return "event";
  throw new Error("Sponsorship level belongs to a different event.");
}

type SponsorshipDb = Prisma.TransactionClient | typeof prisma;

async function requireEventSponsor(
  db: SponsorshipDb,
  eventId: string,
  eventSponsorId: string,
) {
  const es = await db.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true, eventId: true, tierId: true, customBenefits: true },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");
  return es;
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

// ─── Inventory / revenue commands ─────────────────────────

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
  requireEventId(eventId);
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
  requireEventId(eventId);
  return prisma.event.update({
    where: { id: eventId },
    data: { showProspectusAvailability: visible },
    select: { id: true, showProspectusAvailability: true },
  });
}

// ─── Sponsorship levels (tiers) ───────────────────────────

export async function createTier(eventId: string, input: z.input<typeof tierInputSchema>) {
  requireEventId(eventId);
  const data = tierInputSchema.parse(input);
  return prisma.sponsorTier.create({
    data: {
      ...data,
      benefits: {}, // legacy blob unused for builder tiers
      eventId,
    },
  });
}

export async function updateTier(
  eventId: string,
  tierId: string,
  input: Partial<z.infer<typeof tierInputSchema>>,
) {
  requireEventId(eventId);
  const data = tierInputSchema.partial().parse(input);
  const existing = await prisma.sponsorTier.findFirst({
    where: { id: tierId, eventId },
    select: { id: true },
  });
  if (!existing) throw new Error("Sponsorship level not found for this event.");
  const updated = await prisma.sponsorTier.updateMany({
    where: { id: tierId, eventId },
    data,
  });
  if (updated.count !== 1) throw new Error("Sponsorship level not found for this event.");
  return prisma.sponsorTier.findFirstOrThrow({ where: { id: tierId, eventId } });
}

export async function deleteTier(eventId: string, tierId: string) {
  requireEventId(eventId);
  return prisma.$transaction(async (tx) => {
    const tier = await tx.sponsorTier.findFirst({
      where: { id: tierId, eventId },
    });
    if (!tier) throw new Error("Sponsorship level not found for this event.");
    // Count every sponsor on the tier, not only this event: a leftover row
    // on another event still holds the foreign key and must block deletion.
    const count = await tx.eventSponsor.count({ where: { tierId } });
    if (count > 0) {
      throw new Error(`Cannot delete: ${count} sponsor(s) are on this level. Move them first.`);
    }
    const deleted = await tx.sponsorTier.deleteMany({
      where: { id: tierId, eventId },
    });
    if (deleted.count !== 1) throw new Error("Sponsorship level not found for this event.");
    return tier;
  });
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

export async function createBenefit(
  eventId: string,
  tierId: string,
  input: z.input<typeof benefitInputSchema>,
) {
  requireEventId(eventId);
  const data = benefitInputSchema.parse(input);
  const tier = await prisma.sponsorTier.findFirst({
    where: { id: tierId, eventId },
    select: { id: true },
  });
  // Global tiers (eventId null) are not editable through an event route.
  if (!tier) throw new Error("Sponsorship level not found for this event.");
  await assertAddOnsOnEvent(eventId, data.alsoGrantedByAddOnIds);
  return prisma.sponsorBenefit.create({ data: { ...data, tierId } });
}

export async function updateBenefit(
  eventId: string,
  benefitId: string,
  input: Partial<z.infer<typeof benefitInputSchema>>,
) {
  requireEventId(eventId);
  const data = benefitInputSchema.partial().parse(input);
  const existing = await prisma.sponsorBenefit.findFirst({
    where: { id: benefitId, tier: { eventId } },
    select: { id: true },
  });
  if (!existing) throw new Error("Benefit not found for this event.");
  if (data.alsoGrantedByAddOnIds !== undefined) {
    await assertAddOnsOnEvent(eventId, data.alsoGrantedByAddOnIds);
  }
  const updated = await prisma.sponsorBenefit.updateMany({
    where: { id: benefitId, tier: { eventId } },
    data,
  });
  if (updated.count !== 1) throw new Error("Benefit not found for this event.");
  return prisma.sponsorBenefit.findFirstOrThrow({
    where: { id: benefitId, tier: { eventId } },
  });
}

export async function deleteBenefit(eventId: string, benefitId: string) {
  requireEventId(eventId);
  const existing = await prisma.sponsorBenefit.findFirst({
    where: { id: benefitId, tier: { eventId } },
    select: { id: true },
  });
  if (!existing) throw new Error("Benefit not found for this event.");
  const deleted = await prisma.sponsorBenefit.deleteMany({
    where: { id: benefitId, tier: { eventId } },
  });
  if (deleted.count !== 1) throw new Error("Benefit not found for this event.");
  return existing;
}

/**
 * Ensure SponsorBenefitStatus rows exist for every benefit in the effective
 * union (tier ∪ add-on-granted). Creates missing rows with completed=false;
 * does not delete orphan rows for benefits no longer in the set.
 */
export async function ensureBenefitStatusRows(
  eventId: string,
  eventSponsorId: string,
  benefitIds: string[],
) {
  requireEventId(eventId);
  if (benefitIds.length === 0) return [];
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true, tierId: true },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");
  const uniqueIds = [...new Set(benefitIds)];
  // This event's benefits, or benefits on the sponsor's own tier (including a
  // legacy global tier). A benefit that belongs only to another event is refused.
  const allowed = await prisma.sponsorBenefit.findMany({
    where: {
      id: { in: uniqueIds },
      OR: [{ tier: { eventId } }, { tierId: es.tierId }],
    },
    select: { id: true },
  });
  if (allowed.length !== uniqueIds.length) {
    throw new Error("One or more benefits are not part of this event.");
  }
  const existing = await prisma.sponsorBenefitStatus.findMany({
    where: { eventSponsorId, benefitId: { in: uniqueIds } },
    select: { benefitId: true },
  });
  const have = new Set(existing.map((r) => r.benefitId));
  const missing = uniqueIds.filter((id) => !have.has(id));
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
    where: { eventSponsorId, benefitId: { in: uniqueIds } },
  });
}

/**
 * Load effective benefits (tier ∪ purchased-add-on grants) for one EventSponsor
 * and ensure fulfillment checklist rows exist for that union.
 */
export async function getEffectiveBenefitsForEventSponsor(
  eventId: string,
  eventSponsorId: string,
) {
  requireEventId(eventId);
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    include: {
      tier: {
        include: {
          benefitItems: { orderBy: { displayOrder: "asc" } },
        },
      },
      addOns: { select: { addOnId: true } },
    },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");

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
    eventId,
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
  eventId: string;
  eventSponsorId: string;
  benefitId: string;
  completed: boolean;
  byUserId?: string | null;
  notes?: string | null;
}) {
  const { eventId, eventSponsorId, benefitId, completed, byUserId, notes } = opts;
  requireEventId(eventId);

  // Money-adjacent: only allow checklist rows for benefits the sponsor is
  // entitled to (tier ∪ purchased add-on grants). The load is event-scoped,
  // so a sponsor id from another event fails before the upsert.
  const { benefits } = await getEffectiveBenefitsForEventSponsor(eventId, eventSponsorId);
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
  requireEventId(eventId);
  const data = addOnInputSchema.parse(input);
  // Money: price is integer cents (already validated). Refuse non-finite just in case.
  if (!Number.isFinite(data.price) || !Number.isInteger(data.price)) {
    throw new Error("Add-on price must be a whole number of cents.");
  }
  return prisma.sponsorAddOn.create({ data: { ...data, eventId } });
}

export async function updateAddOn(
  eventId: string,
  addOnId: string,
  input: Partial<z.infer<typeof addOnFieldsSchema>>,
) {
  requireEventId(eventId);
  const data = addOnUpdateSchema.parse(input);
  if (data.price !== undefined) {
    if (!Number.isFinite(data.price) || !Number.isInteger(data.price)) {
      throw new Error("Add-on price must be a whole number of cents.");
    }
  }
  if (Object.keys(data).length === 0) {
    throw new Error("No add-on fields to update.");
  }
  const existing = await prisma.sponsorAddOn.findFirst({
    where: { id: addOnId, eventId },
    select: { id: true },
  });
  if (!existing) throw new Error("Add-on not found for this event.");
  const updated = await prisma.sponsorAddOn.updateMany({
    where: { id: addOnId, eventId },
    data,
  });
  if (updated.count !== 1) throw new Error("Add-on not found for this event.");
  return prisma.sponsorAddOn.findFirstOrThrow({ where: { id: addOnId, eventId } });
}

export async function deleteAddOn(eventId: string, addOnId: string) {
  requireEventId(eventId);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.sponsorAddOn.findFirst({
      where: { id: addOnId, eventId },
      select: { id: true },
    });
    if (!existing) throw new Error("Add-on not found for this event.");
    const count = await tx.eventSponsorAddOn.count({ where: { addOnId } });
    if (count > 0) {
      throw new Error(`Cannot delete: ${count} sponsor(s) have purchased this add-on.`);
    }
    const deleted = await tx.sponsorAddOn.deleteMany({
      where: { id: addOnId, eventId },
    });
    if (deleted.count !== 1) throw new Error("Add-on not found for this event.");
    return existing;
  });
}

/**
 * Inventory-safe add-on claim. Runs in a transaction: counts existing
 * purchases and refuses when the inventory limit is hit.
 * Requires the add-on and event-sponsor to belong to the same event.
 */
export async function purchaseAddOn(
  eventId: string,
  eventSponsorId: string,
  addOnId: string,
) {
  requireEventId(eventId);
  const purchase = await prisma.$transaction(async (tx) => {
    const [addOn, eventSponsor] = await Promise.all([
      tx.sponsorAddOn.findFirst({ where: { id: addOnId, eventId } }),
      tx.eventSponsor.findFirst({
        where: { id: eventSponsorId, eventId },
        select: { id: true, eventId: true },
      }),
    ]);
    if (!addOn || !eventSponsor) {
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
    await getEffectiveBenefitsForEventSponsor(eventId, eventSponsorId);
  } catch (err) {
    log.error("purchaseAddOn: checklist refresh failed after claim", err);
  }
  return purchase;
}

export async function removeAddOnPurchase(
  eventId: string,
  eventSponsorId: string,
  addOnId: string,
) {
  requireEventId(eventId);
  const existing = await prisma.eventSponsorAddOn.findFirst({
    where: {
      eventSponsorId,
      addOnId,
      eventSponsor: { eventId },
      addOn: { eventId },
    },
    select: { id: true },
  });
  if (!existing) throw new Error("Add-on purchase not found for this event.");
  const deleted = await prisma.eventSponsorAddOn.deleteMany({
    where: {
      eventSponsorId,
      addOnId,
      eventSponsor: { eventId },
      addOn: { eventId },
    },
  });
  if (deleted.count !== 1) throw new Error("Add-on purchase not found for this event.");
  return existing;
}

export async function setAddOnPaid(
  eventId: string,
  eventSponsorId: string,
  addOnId: string,
  paid: boolean,
) {
  requireEventId(eventId);
  const existing = await prisma.eventSponsorAddOn.findFirst({
    where: {
      eventSponsorId,
      addOnId,
      eventSponsor: { eventId },
      addOn: { eventId },
    },
    select: { id: true },
  });
  if (!existing) throw new Error("Add-on purchase not found for this event.");
  const updated = await prisma.eventSponsorAddOn.updateMany({
    where: {
      eventSponsorId,
      addOnId,
      eventSponsor: { eventId },
      addOn: { eventId },
    },
    data: { paid },
  });
  if (updated.count !== 1) throw new Error("Add-on purchase not found for this event.");
  return prisma.eventSponsorAddOn.findFirstOrThrow({
    where: { eventSponsorId, addOnId, eventSponsor: { eventId } },
  });
}

// ─── Booth inventory & picker ─────────────────────────────

/** Bulk-create booth inventory, e.g. 20 × 10x10 starting at #101. */
export async function createBooths(eventId: string, input: z.input<typeof boothBulkInputSchema>) {
  requireEventId(eventId);
  const data = boothBulkInputSchema.parse(input);
  const tierIds = [...new Set(data.tierIds)];
  if (tierIds.length > 0) {
    // Empty restriction list means any level. A listed level must be this
    // event's tier or a legacy global catalog tier — never another event's.
    const found = await prisma.sponsorTier.findMany({
      where: {
        id: { in: tierIds },
        OR: [{ eventId }, { eventId: null }],
      },
      select: { id: true },
    });
    if (found.length !== tierIds.length) {
      throw new Error("One or more booth levels belong to a different event.");
    }
  }
  const rows = Array.from({ length: data.count }, (_, i) => ({
    eventId,
    boothNumber: `${data.prefix}${data.startNumber + i}`,
    sizeLabel: data.sizeLabel,
    price: data.price ?? null,
    tierIds: data.tierIds,
  }));
  return prisma.boothSpace.createMany({ data: rows, skipDuplicates: true });
}

async function assertBoothTierIds(eventId: string, tierIds: string[] | undefined) {
  if (!tierIds || tierIds.length === 0) return;
  const unique = [...new Set(tierIds)];
  const found = await prisma.sponsorTier.findMany({
    where: {
      id: { in: unique },
      OR: [{ eventId }, { eventId: null }],
    },
    select: { id: true },
  });
  if (found.length !== unique.length) {
    throw new Error("One or more booth levels belong to a different event.");
  }
}

export async function updateBooth(
  eventId: string,
  boothId: string,
  data: Partial<{ sizeLabel: string; price: number | null; tierIds: string[]; notes: string | null; status: "AVAILABLE" | "BLOCKED" }>
) {
  requireEventId(eventId);
  const booth = await prisma.boothSpace.findFirst({ where: { id: boothId, eventId } });
  if (!booth) throw new Error("Booth not found for this event.");
  throwIfBoothRetired(booth.status);
  await assertBoothTierIds(eventId, data.tierIds);
  const updated = await prisma.boothSpace.updateMany({
    where: { id: boothId, eventId, status: { not: "RETIRED" } },
    data,
  });
  if (updated.count !== 1) {
    const current = await prisma.boothSpace.findFirst({ where: { id: boothId, eventId } });
    if (!current) throw new Error("Booth not found for this event.");
    throwIfBoothRetired(current.status);
    throw new Error("Booth could not be updated.");
  }
  return prisma.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
}

export async function deleteBooth(eventId: string, boothId: string) {
  requireEventId(eventId);
  const booth = await prisma.boothSpace.findFirst({ where: { id: boothId, eventId } });
  if (!booth) throw new Error("Booth not found for this event.");
  throwIfBoothRetired(booth.status);
  if (booth.status === "ASSIGNED") {
    throw new Error("Cannot delete an assigned booth. Release it first.");
  }
  const deleted = await prisma.boothSpace.deleteMany({
    where: { id: boothId, eventId, status: { not: "RETIRED" } },
  });
  if (deleted.count !== 1) {
    const current = await prisma.boothSpace.findFirst({ where: { id: boothId, eventId } });
    if (!current) throw new Error("Booth not found for this event.");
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

/**
 * Place a 30-minute hold on a booth. Transactional & conflict-safe:
 * a concurrent claim of the same booth loses. Any prior un-confirmed hold
 * by the same sponsor is released.
 */
export async function holdBooth(eventId: string, eventSponsorId: string, boothId: string) {
  requireEventId(eventId);
  return prisma.$transaction(async (tx) => {
    const es = await tx.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId },
      include: { tier: true },
    });
    if (!es) throw new Error("Sponsorship not found for this event.");
    const existing = await tx.boothSpace.findFirst({
      where: { eventSponsorId, eventId, status: "ASSIGNED" },
    });
    if (existing) {
      throw new Error(`You already have booth ${existing.boothNumber}. Release it before picking another.`);
    }

    const booth = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
    if (!booth) throw new Error("Booth not found for this event.");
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
      where: { eventSponsorId, eventId, status: "HELD", id: { not: boothId } },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });

    const heldUntil = new Date(Date.now() + BOOTH_HOLD_MINUTES * 60 * 1000);
    const updated = await tx.boothSpace.updateMany({
      where: {
        id: boothId,
        eventId,
        OR: [
          { status: "AVAILABLE" },
          { status: "HELD", eventSponsorId },
          { status: "HELD", heldUntil: { lt: new Date() } },
        ],
      },
      data: { status: "HELD", eventSponsorId, heldUntil },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw new Error(`Booth ${booth.boothNumber} was just taken. Pick another.`);
    }
    return tx.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/** Confirm the held booth → ASSIGNED, and denormalize onto EventSponsor. */
export async function confirmBooth(eventId: string, eventSponsorId: string, boothId: string) {
  requireEventId(eventId);
  return prisma.$transaction(async (tx) => {
    const es = await tx.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId },
      select: { id: true },
    });
    if (!es) throw new Error("Sponsorship not found for this event.");
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, eventId, eventSponsorId, status: "HELD" },
      data: { status: "ASSIGNED", heldUntil: null },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw new Error("Your hold expired or the booth was released. Pick again.");
    }
    const booth = await tx.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
    const sponsor = await tx.eventSponsor.updateMany({
      where: { id: eventSponsorId, eventId },
      data: { boothNumber: booth.boothNumber, boothLocation: `${booth.sizeLabel} booth ${booth.boothNumber}` },
    });
    if (sponsor.count !== 1) throw new Error("Sponsorship not found for this event.");
    return booth;
  });
}

export async function releaseBooth(eventId: string, boothId: string) {
  requireEventId(eventId);
  return prisma.$transaction(async (tx) => {
    const booth = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
    if (!booth) throw new Error("Booth not found for this event.");
    throwIfBoothRetired(booth.status);
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, eventId, status: { not: "RETIRED" } },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });
    if (updated.count !== 1) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw new Error("Booth could not be released.");
    }
    if (booth.eventSponsorId) {
      await tx.eventSponsor.updateMany({
        where: { id: booth.eventSponsorId, eventId },
        data: { boothNumber: null, boothLocation: null },
      });
    }
    return tx.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
  });
}

// ─── Virtual tradeshow booth ──────────────────────────────

export async function upsertVirtualBooth(
  eventId: string,
  eventSponsorId: string,
  input: z.infer<typeof virtualBoothInputSchema>,
) {
  requireEventId(eventId);
  const data = virtualBoothInputSchema.parse(input);
  const clean = { ...data, videoUrl: data.videoUrl || null };
  return prisma.$transaction(async (tx) => {
    await requireEventSponsor(tx, eventId, eventSponsorId);
    return tx.virtualBooth.upsert({
      where: { eventSponsorId },
      create: { eventSponsorId, ...clean },
      update: clean,
    });
  });
}

async function requireBooth(db: SponsorshipDb, eventSponsorId: string) {
  const booth = await db.virtualBooth.findUnique({ where: { eventSponsorId } });
  if (booth) return booth;
  return db.virtualBooth.create({ data: { eventSponsorId } });
}

export async function addOffer(
  eventId: string,
  eventSponsorId: string,
  input: z.input<typeof offerInputSchema>,
) {
  requireEventId(eventId);
  const data = offerInputSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await requireEventSponsor(tx, eventId, eventSponsorId);
    const booth = await requireBooth(tx, eventSponsorId);
    const count = await tx.virtualBoothOffer.count({ where: { boothId: booth.id } });
    if (count >= MAX_OFFERS_PER_BOOTH) {
      throw new Error(`Up to ${MAX_OFFERS_PER_BOOTH} offers per booth. Remove one first.`);
    }
    return tx.virtualBoothOffer.create({
      data: { ...data, boothId: booth.id, displayOrder: count },
    });
  });
}

export async function updateOffer(
  eventId: string,
  offerId: string,
  input: Partial<z.infer<typeof offerInputSchema>>,
) {
  requireEventId(eventId);
  requireRecordId(offerId, "Offer");
  const data = offerInputSchema.partial().parse(input);
  const existing = await prisma.virtualBoothOffer.findFirst({
    where: { id: offerId, booth: { eventSponsor: { eventId } } },
    select: { id: true },
  });
  if (!existing) throw new Error("Offer not found for this event.");
  const updated = await prisma.virtualBoothOffer.updateMany({
    where: { id: offerId, booth: { eventSponsor: { eventId } } },
    data,
  });
  if (updated.count !== 1) throw new Error("Offer not found for this event.");
  return prisma.virtualBoothOffer.findFirstOrThrow({
    where: { id: offerId, booth: { eventSponsor: { eventId } } },
  });
}

export async function deleteOffer(eventId: string, offerId: string) {
  requireEventId(eventId);
  requireRecordId(offerId, "Offer");
  const existing = await prisma.virtualBoothOffer.findFirst({
    where: { id: offerId, booth: { eventSponsor: { eventId } } },
    select: { id: true },
  });
  if (!existing) throw new Error("Offer not found for this event.");
  const deleted = await prisma.virtualBoothOffer.deleteMany({
    where: { id: offerId, booth: { eventSponsor: { eventId } } },
  });
  if (deleted.count !== 1) throw new Error("Offer not found for this event.");
  return existing;
}

export async function addAsset(
  eventId: string,
  eventSponsorId: string,
  input: z.infer<typeof assetInputSchema>,
) {
  requireEventId(eventId);
  const data = assetInputSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await requireEventSponsor(tx, eventId, eventSponsorId);
    const booth = await requireBooth(tx, eventSponsorId);
    const count = await tx.virtualBoothAsset.count({ where: { boothId: booth.id } });
    return tx.virtualBoothAsset.create({
      data: { ...data, boothId: booth.id, displayOrder: count },
    });
  });
}

export async function deleteAsset(eventId: string, assetId: string) {
  requireEventId(eventId);
  requireRecordId(assetId, "Asset");
  const existing = await prisma.virtualBoothAsset.findFirst({
    where: { id: assetId, booth: { eventSponsor: { eventId } } },
    select: { id: true },
  });
  if (!existing) throw new Error("Asset not found for this event.");
  const deleted = await prisma.virtualBoothAsset.deleteMany({
    where: { id: assetId, booth: { eventSponsor: { eventId } } },
  });
  if (deleted.count !== 1) throw new Error("Asset not found for this event.");
  return existing;
}

// ─── Sponsors on an event ─────────────────────────────────

/**
 * Organizer adds a sponsor at a level (or a company signs up). Enforces the
 * level's maxSponsors inventory limit.
 */
export async function addSponsorToEvent(eventId: string, input: z.infer<typeof sponsorSignupSchema>) {
  requireEventId(eventId);
  const data = sponsorSignupSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const tier = await tx.sponsorTier.findUnique({ where: { id: data.tierId } });
    if (!tier) throw new Error("Sponsorship level not found.");
    // Throws before any sponsor insert. Global catalog tiers (eventId null)
    // are explicit; a tier owned by another event is not.
    assertTierAttachableToEvent(tier, eventId);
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

export async function setSponsorPaid(eventId: string, eventSponsorId: string, paid: boolean) {
  requireEventId(eventId);
  const existing = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true },
  });
  if (!existing) throw new Error("Sponsorship not found for this event.");
  const updated = await prisma.eventSponsor.updateMany({
    where: { id: eventSponsorId, eventId },
    data: { paid },
  });
  if (updated.count !== 1) throw new Error("Sponsorship not found for this event.");
  return prisma.eventSponsor.findFirstOrThrow({ where: { id: eventSponsorId, eventId } });
}

/**
 * Set or clear EventSponsor.logoUrl (#1220). Empty/null clears the
 * event-scoped override; the company Sponsor.logoUrl is left untouched.
 * data: URIs and other non-HTTPS schemes fail closed via the shared
 * image-URL normalizer.
 */
export async function setEventSponsorLogoUrl(
  eventId: string,
  eventSponsorId: string,
  logoUrl: string | null | undefined
) {
  requireEventId(eventId);
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");

  const normalized =
    logoUrl == null || logoUrl === ''
      ? null
      : normalizeOptionalHttpUrl(logoUrl, {
          label: 'Sponsor logo URL',
          kind: 'image',
        });

  const updated = await prisma.eventSponsor.updateMany({
    where: { id: eventSponsorId, eventId },
    data: { logoUrl: normalized },
  });
  if (updated.count !== 1) throw new Error("Sponsorship not found for this event.");
  return prisma.eventSponsor.findFirstOrThrow({ where: { id: eventSponsorId, eventId } });
}

/**
 * Set or clear EventSponsor.contractUrl. The URL is sealed at rest under
 * FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL (#95 / I-14). Empty/null clears.
 * Prefer this over raw prisma writes so dual-write sealing stays consistent.
 */
export async function setEventSponsorContractUrl(
  eventId: string,
  eventSponsorId: string,
  contractUrl: string | null | undefined
) {
  requireEventId(eventId);
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");

  const normalized =
    contractUrl == null || contractUrl === ""
      ? null
      : normalizeOptionalHttpUrl(contractUrl, { label: "Contract URL" });

  const updated = await prisma.eventSponsor.updateMany({
    where: { id: eventSponsorId, eventId },
    data: {
      contractUrl: sealEventSponsorContractUrl(normalized),
    },
  });
  if (updated.count !== 1) throw new Error("Sponsorship not found for this event.");
  const row = await prisma.eventSponsor.findFirstOrThrow({
    where: { id: eventSponsorId, eventId },
  });
  return withOpenedEventSponsorContractUrl(row);
}

export async function removeSponsorFromEvent(eventId: string, eventSponsorId: string) {
  requireEventId(eventId);
  const existing = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true },
  });
  if (!existing) throw new Error("Sponsorship not found for this event.");
  const deleted = await prisma.eventSponsor.deleteMany({
    where: { id: eventSponsorId, eventId },
  });
  if (deleted.count !== 1) throw new Error("Sponsorship not found for this event.");
  return existing;
}

/**
 * Portal access: the signed-in Clerk user may open an EventSponsor when
 * their Sponsor record is linked to their Clerk id, or their email matches
 * the sponsor contact email (which auto-links the account), or they're an
 * organizer/admin (checked by the caller).
 *
 * Not event-scoped (#411): Sponsor is a company record shared across events.
 * Linking clerkUserId is not an event write. There is no event row to put in
 * a where clause; requiring an eventId here would reject a first login that
 * has not named an event yet.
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
  eventId: z.string().min(1),
  eventSponsorId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  count: z.number().int().min(1).max(100),
  /** Optional absolute expiry; omit for no expiry. */
  expiresAt: z.date().nullable().optional(),
});

/**
 * Organizer override for this EventSponsor's comp allotment.
 * Stored in customBenefits.compTicketAllotment (no schema change).
 * Pass null to clear and fall back to tier.ticketsIncluded.
 */
export async function setCompTicketAllotmentOverride(
  eventId: string,
  eventSponsorId: string,
  allotment: number | null
) {
  requireEventId(eventId);
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true, customBenefits: true },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");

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
  const updated = await prisma.eventSponsor.updateMany({
    where: { id: eventSponsorId, eventId },
    data: {
      customBenefits:
        next === null
          ? Prisma.DbNull
          : (next as Prisma.InputJsonValue),
    },
  });
  if (updated.count !== 1) throw new Error("Sponsorship not found for this event.");
  return prisma.eventSponsor.findFirstOrThrow({ where: { id: eventSponsorId, eventId } });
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
  requireEventId(data.eventId);

  const es = await prisma.eventSponsor.findFirst({
    where: { id: data.eventSponsorId, eventId: data.eventId },
    select: {
      id: true,
      eventId: true,
      customBenefits: true,
      tier: { select: { ticketsIncluded: true } },
      event: { select: { id: true, slug: true } },
    },
  });
  if (!es) throw new Error("Sponsorship not found for this event.");

  const ticketType = await prisma.ticketType.findFirst({
    where: { id: data.ticketTypeId, eventId: data.eventId },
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
export async function markCompTicketSent(eventId: string, compTicketId: string) {
  requireEventId(eventId);
  requireRecordId(compTicketId, "Pass");
  const existing = await prisma.sponsorCompTicket.findFirst({
    where: { id: compTicketId, eventId, status: { in: ["ALLOCATED", "SENT"] } },
    select: { id: true },
  });
  if (!existing) throw new Error("Pass not found or is no longer open.");
  const updated = await prisma.sponsorCompTicket.updateMany({
    where: {
      id: compTicketId,
      eventId,
      status: { in: ["ALLOCATED", "SENT"] },
    },
    data: { status: "SENT" },
  });
  if (updated.count !== 1) {
    throw new Error("Pass not found or is no longer open.");
  }
  return prisma.sponsorCompTicket.findFirstOrThrow({ where: { id: compTicketId, eventId } });
}

/**
 * Revoke an unclaimed seat; frees allotment capacity.
 * Claimed seats cannot be revoked (cancel the registration separately).
 */
export async function revokeCompTicket(eventId: string, compTicketId: string) {
  requireEventId(eventId);
  requireRecordId(compTicketId, "Pass");
  const row = await prisma.sponsorCompTicket.findFirst({
    where: { id: compTicketId, eventId },
    select: { id: true, status: true },
  });
  if (!row) throw new Error("Pass not found for this event.");
  if (row.status === "CLAIMED") {
    throw new Error("Claimed passes cannot be revoked; cancel the registration instead.");
  }
  if (row.status === "REVOKED") return row;
  const updated = await prisma.sponsorCompTicket.updateMany({
    where: { id: compTicketId, eventId, status: row.status },
    data: { status: "REVOKED" },
  });
  if (updated.count !== 1) throw new Error("Pass not found for this event.");
  return prisma.sponsorCompTicket.findFirstOrThrow({ where: { id: compTicketId, eventId } });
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
      const event = await tx.event.findUnique({
        where: { slug: input.eventSlug },
        select: { id: true, slug: true },
      });
      // A slug that does not resolve is not an event. Fail before any write.
      if (!event) throw new Error("CLAIM:This claim link is invalid.");

      const seat = await tx.sponsorCompTicket.findFirst({
        where: { claimTokenHash: tokenHash, eventId: event.id },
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
      if (!seat || seat.eventId !== event.id) {
        throw new Error("CLAIM:This claim link is invalid.");
      }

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

      // #2001: already registered on this email → AlreadyRegisteredError
      // propagates with its plain message; the pass stays unclaimed.
      await assertNoActiveRegistration(seat.eventId, email, tx);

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
          eventId: event.id,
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
