/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Partner portal: persistence for a community partner's linked discount code.
 *
 * Authz boundary: the partner portal resolves the code ONLY from the
 * EventSponsor row it already authorized (`requireAuthOrDemoEventSponsor` +
 * sponsor ownership in the page) and ONLY within that row's event. Nothing
 * about which code to show is ever taken from the client.
 */

import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { uniqueSponsorPaths, type SponsorPathSection } from "@/lib/sponsor-public-path";
import { isCommunityPartnerTier } from "@/lib/community-partners-core";
import { occupyingInventoryWhere } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import {
  EventSponsorCustomBenefitsNotFoundError,
  updateEventSponsorCustomBenefits,
  updateEventSponsorCustomBenefitsInTransaction,
} from "@/lib/event-sponsor-custom-benefits";
import {
  DEFAULT_PARTNER_DISCOUNT_PERCENT,
  MASKED_DISCOUNT_CODE,
  PARTNER_DISCOUNT_CODE_KEY,
  mergePartnerDiscountCodeId,
  mergePublishedPartnerDiscountCodeId,
  normalizeDiscountCodeParam,
  partnerCodePublishWarnings,
  readPartnerDiscountCodeId,
  shapePartnerDiscountCode,
  suggestPartnerDiscountCode,
  type PartnerDiscountCodeView,
} from "@/lib/partner-discount-code";

const log = createLogger("partner-discount-code");

/**
 * The linked code for one already-authorized EventSponsor, shaped for the
 * partner dashboard. Null when nothing is linked or the link is stale
 * (code deleted, or belongs to another event).
 */
export async function loadPartnerDiscountCodeView(
  eventSponsor: { eventId: string; customBenefits: unknown },
  opts: { now?: Date; maskCode?: boolean } = {},
): Promise<PartnerDiscountCodeView | null> {
  const codeId = readPartnerDiscountCodeId(eventSponsor.customBenefits);
  if (!codeId) return null;
  const now = opts.now ?? new Date();

  const [code, event, uses] = await Promise.all([
    prisma.discountCode.findFirst({
      where: { id: codeId, eventId: eventSponsor.eventId },
      select: {
        code: true,
        discountPercent: true,
        discountAmount: true,
        maxUses: true,
        expiresAt: true,
      },
    }),
    prisma.event.findUnique({
      where: { id: eventSponsor.eventId },
      select: { timezone: true, ticketSaleOpen: true },
    }),
    prisma.registration.count({
      where: {
        discountCodeId: codeId,
        ...occupyingInventoryWhere({}, now),
      },
    }),
  ]);
  if (!code) return null;

  return shapePartnerDiscountCode(
    {
      ...code,
      code: opts.maskCode ? MASKED_DISCOUNT_CODE : code.code,
      uses,
    },
    {
      ticketSalesOpen: event?.ticketSaleOpen ?? false,
      now,
      timeZone: event?.timezone || "UTC",
    },
  );
}

export type LinkableDiscountCode = {
  id: string;
  code: string;
  discountPercent: number | null;
  discountAmount: number | null;
};

/** Event discount codes an organizer may link to a partner (never scholarship codes). */
export async function listLinkableDiscountCodes(
  eventId: string,
): Promise<LinkableDiscountCode[]> {
  return prisma.discountCode.findMany({
    where: { eventId, isScholarship: false },
    orderBy: { code: "asc" },
    select: {
      id: true,
      code: true,
      discountPercent: true,
      discountAmount: true,
    },
  });
}

export class PartnerDiscountLinkError extends Error {}

function isSerializationConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  );
}

/**
 * Link (or, with null, unlink) a discount code to a community-partner
 * EventSponsor. Both rows must belong to `eventId`; the sponsor must be on
 * the Community Partner tier; a code can be linked to only one partner.
 *
 * The uniqueness check and customBenefits merge use the shared Serializable
 * writer also used by comp-allotment overrides. Two organizers linking the
 * same code to different partners cannot both win: the loser retries, sees
 * the winner's link, and gets "already linked". A conflict that survives the
 * retries is reported as a validation error.
 */
export async function setPartnerDiscountCode(
  eventId: string,
  eventSponsorId: string,
  discountCodeId: string | null,
): Promise<void> {
  try {
    await updateEventSponsorCustomBenefits(
      eventId,
      eventSponsorId,
      async ({ current, eventSponsor: es, tx }) => {
        if (!isCommunityPartnerTier(es.tier)) {
          throw new PartnerDiscountLinkError(
            "Community partner not found for this event.",
          );
        }

        if (discountCodeId) {
          await requireLinkablePartnerDiscountCode(tx, eventId, es.id, discountCodeId);
        }

        if (readPartnerDiscountCodeId(current) !== discountCodeId) {
          await unpublishPartnerCode(tx, es.id);
        }
        const next = mergePartnerDiscountCodeId(current, discountCodeId);
        return { customBenefits: next, result: undefined };
      },
    );
  } catch (error) {
    if (error instanceof EventSponsorCustomBenefitsNotFoundError) {
      throw new PartnerDiscountLinkError(
        "Community partner not found for this event.",
      );
    }
    if (isSerializationConflict(error)) {
      throw new PartnerDiscountLinkError(
        "Partner discount codes changed at the same time. Reload and try again.",
      );
    }
    throw error;
  }
}

async function requireLinkablePartnerDiscountCode(
  tx: Prisma.TransactionClient,
  eventId: string,
  eventSponsorId: string,
  discountCodeId: string,
): Promise<void> {
  const code = await tx.discountCode.findFirst({
    where: { id: discountCodeId, eventId, isScholarship: false },
    select: { id: true },
  });
  if (!code) {
    throw new PartnerDiscountLinkError("Discount code not found for this event.");
  }
  const holder = await tx.eventSponsor.findFirst({
    where: {
      eventId,
      id: { not: eventSponsorId },
      customBenefits: { path: [PARTNER_DISCOUNT_CODE_KEY], equals: discountCodeId },
    },
    select: { id: true },
  });
  if (holder) {
    throw new PartnerDiscountLinkError("That discount code is already linked to another partner.");
  }
}

/**
 * Initialize an optional member code inside the winning, authorized partner
 * approval transaction. Never call the standalone organizer setter from that
 * transaction. No selected code means leave existing state alone; a reused
 * listing's code and public opt-in must not be replaced by approval.
 */
export async function initializePartnerDiscountCodeInTransaction(
  tx: Prisma.TransactionClient,
  eventId: string,
  eventSponsorId: string,
  discountCodeId: string | null,
): Promise<void> {
  if (discountCodeId == null) return;
  await updateEventSponsorCustomBenefitsInTransaction<void>(
    tx,
    eventId,
    eventSponsorId,
    async ({ current, eventSponsor: es }) => {
      if (!isCommunityPartnerTier(es.tier) ||
          (es.tier.eventId !== null && es.tier.eventId !== eventId)) {
        throw new PartnerDiscountLinkError("Community partner not found for this event.");
      }
      const existingId = readPartnerDiscountCodeId(current);
      if (existingId && existingId !== discountCodeId) {
        throw new PartnerDiscountLinkError("This partner already has a linked code. Keep it or choose another partner.");
      }
      await requireLinkablePartnerDiscountCode(tx, eventId, es.id, discountCodeId);
      if (existingId === discountCodeId) {
        return { unchanged: true, result: undefined };
      }
      await unpublishPartnerCode(tx, es.id);
      return {
        customBenefits: mergePartnerDiscountCodeId(current, discountCodeId),
        result: undefined,
      };
    },
  );
}

/**
 * Linked codes for several EventSponsors of one event, keyed by EventSponsor
 * id, shaped exactly like {@link loadPartnerDiscountCodeView}. Stale links
 * (code deleted, or another event's id) are left out.
 */
export async function loadPartnerDiscountCodeViews(
  eventId: string,
  eventSponsors: Array<{ id: string; customBenefits: unknown }>,
  opts: { now?: Date; maskCode?: boolean } = {},
): Promise<Map<string, PartnerDiscountCodeView>> {
  const details = await loadPartnerDiscountCodeDetails(eventId, eventSponsors, opts);
  return new Map([...details].map(([id, detail]) => [id, detail.view]));
}

export type PartnerDiscountCodeDetail = {
  view: PartnerDiscountCodeView;
  /** Shown to organizers before the code goes on the public partner page. */
  publishWarnings: string[];
};

/** {@link loadPartnerDiscountCodeViews} plus the organizer's publish warnings. */
export async function loadPartnerDiscountCodeDetails(
  eventId: string,
  eventSponsors: Array<{ id: string; customBenefits: unknown }>,
  opts: { now?: Date; maskCode?: boolean } = {},
): Promise<Map<string, PartnerDiscountCodeDetail>> {
  const codeIdBySponsor = new Map<string, string>();
  for (const es of eventSponsors) {
    const codeId = readPartnerDiscountCodeId(es.customBenefits);
    if (codeId) codeIdBySponsor.set(es.id, codeId);
  }
  const views = new Map<string, PartnerDiscountCodeDetail>();
  if (codeIdBySponsor.size === 0) return views;
  const now = opts.now ?? new Date();

  const [codes, event] = await Promise.all([
    prisma.discountCode.findMany({
      where: { eventId, id: { in: [...new Set(codeIdBySponsor.values())] } },
      select: {
        id: true,
        code: true,
        discountPercent: true,
        discountAmount: true,
        maxUses: true,
        expiresAt: true,
        _count: {
          select: { registrations: { where: occupyingInventoryWhere({}, now) } },
        },
      },
    }),
    prisma.event.findUnique({
      where: { id: eventId },
      select: { timezone: true, ticketSaleOpen: true },
    }),
  ]);
  const byId = new Map(codes.map((code) => [code.id, code]));

  for (const [eventSponsorId, codeId] of codeIdBySponsor) {
    const code = byId.get(codeId);
    if (!code) continue;
    const view = shapePartnerDiscountCode(
      {
        code: opts.maskCode ? MASKED_DISCOUNT_CODE : code.code,
        discountPercent: code.discountPercent,
        discountAmount: code.discountAmount,
        maxUses: code.maxUses,
        expiresAt: code.expiresAt,
        uses: code._count.registrations,
      },
      {
        ticketSalesOpen: event?.ticketSaleOpen ?? false,
        now,
        timeZone: event?.timezone || "UTC",
      },
    );
    if (view) {
      views.set(eventSponsorId, { view, publishWarnings: partnerCodePublishWarnings(code) });
    }
  }
  return views;
}

/**
 * Public booth path per EventSponsor id for one event, under /sponsors or
 * /partners. Built from every EventSponsor in the event, so a name slug can
 * never open another organization's page or code.
 */
export async function getEventSponsorPagePaths(
  eventId: string,
  eventSlug: string,
  section: SponsorPathSection,
): Promise<Map<string, string>> {
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: { id: true, sponsor: { select: { companyName: true } } },
  });
  return uniqueSponsorPaths(
    eventSlug,
    rows.map((row) => ({ id: row.id, companyName: row.sponsor.companyName })),
    section,
  );
}

/** Public partner page path per EventSponsor id for one event. */
export function getPartnerPagePaths(
  eventId: string,
  eventSlug: string,
): Promise<Map<string, string>> {
  return getEventSponsorPagePaths(eventId, eventSlug, "partners");
}

export type CreatePartnerCodeResult =
  | { status: "created" | "existing"; code: string }
  | { status: "error"; error: string };

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

/**
 * Create a percent-off DiscountCode for a community partner and link it.
 * Returns the existing code when the partner already has a valid link, so
 * running it twice never makes a duplicate. A code name already in use
 * anywhere is refused, never linked.
 *
 * Runs through the shared Serializable customBenefits writer: two organizers
 * creating a code for the same partner at once cannot both win; the loser
 * retries, sees the winner's link, and reports it as existing.
 */
export async function createPartnerDiscountCode(input: {
  eventId: string;
  eventSponsorId: string;
  actorId: string;
  code?: string | null;
  percent?: number;
}): Promise<CreatePartnerCodeResult> {
  const percent = Math.floor(input.percent ?? DEFAULT_PARTNER_DISCOUNT_PERCENT);
  if (!Number.isFinite(percent) || percent < 1 || percent > 100) {
    return { status: "error", error: "Discount must be between 1% and 100%." };
  }
  const requested = input.code?.trim()
    ? normalizeDiscountCodeParam(input.code)
    : null;
  if (input.code?.trim() && !requested) {
    return {
      status: "error",
      error: "Use letters, numbers, dashes, or underscores (64 max).",
    };
  }

  const named = await prisma.eventSponsor.findFirst({
    where: { id: input.eventSponsorId, eventId: input.eventId },
    select: { sponsor: { select: { companyName: true } } },
  });
  if (!named) {
    return { status: "error", error: "Community partner not found for this event." };
  }

  let attemptedCode: string | null = requested;
  try {
    return await updateEventSponsorCustomBenefits<CreatePartnerCodeResult>(
      input.eventId,
      input.eventSponsorId,
      async ({ current, eventSponsor: es, tx }) => {
        if (!isCommunityPartnerTier(es.tier)) {
          throw new PartnerDiscountLinkError(
            "Community partner not found for this event.",
          );
        }
        const linkedId = readPartnerDiscountCodeId(current);
        if (linkedId) {
          const linked = await tx.discountCode.findFirst({
            where: { id: linkedId, eventId: input.eventId },
            select: { code: true },
          });
          if (linked) {
            return {
              customBenefits: mergePartnerDiscountCodeId(current, linkedId),
              result: { status: "existing", code: linked.code },
            };
          }
        }

        const code =
          requested ?? suggestPartnerDiscountCode(named.sponsor.companyName, percent);
        if (!code) {
          throw new PartnerDiscountLinkError(
            "Add a code name; this partner name has no letters or numbers.",
          );
        }
        attemptedCode = code;

        const clash = await tx.discountCode.findUnique({
          where: { code },
          select: { id: true },
        });
        if (clash) {
          throw new PartnerDiscountLinkError(
            `${code} is already in use. Pick another code.`,
          );
        }
        const created = await tx.discountCode.create({
          data: { eventId: input.eventId, code, discountPercent: percent },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            actorType: "HUMAN",
            actorId: input.actorId,
            action: "discount_code.create",
            entityType: "DiscountCode",
            entityId: created.id,
            diff: {
              eventId: input.eventId,
              code,
              discountPercent: percent,
              partnerEventSponsorId: es.id,
            },
          },
        });
        await unpublishPartnerCode(tx, es.id);
        return {
          customBenefits: mergePartnerDiscountCodeId(current, created.id),
          result: { status: "created", code },
        };
      },
    );
  } catch (error) {
    if (error instanceof PartnerDiscountLinkError) {
      return { status: "error", error: error.message };
    }
    if (error instanceof EventSponsorCustomBenefitsNotFoundError) {
      return { status: "error", error: "Community partner not found for this event." };
    }
    if (isUniqueViolation(error)) {
      return { status: "error", error: `${attemptedCode ?? "That code"} is already in use. Pick another code.` };
    }
    if (isSerializationConflict(error)) {
      return {
        status: "error",
        error: "Someone else just changed this partner. Refresh and try again.",
      };
    }
    log.error("createPartnerDiscountCode failed:", error);
    return { status: "error", error: "Could not create the code. Try again." };
  }
}

/** Create codes for every listed partner that lacks one. One line per partner. */
export async function createMissingPartnerDiscountCodes(input: {
  eventId: string;
  actorId: string;
  partners: Array<{ eventSponsorId: string; name: string }>;
  percent?: number;
}): Promise<Array<{ name: string; result: CreatePartnerCodeResult }>> {
  const out: Array<{ name: string; result: CreatePartnerCodeResult }> = [];
  // Sequential on purpose: each create checks name clashes against the last.
  for (const partner of input.partners) {
    if (!partner.eventSponsorId) {
      out.push({
        name: partner.name,
        result: { status: "error", error: "Partner has no listing record." },
      });
      continue;
    }
    const result = await createPartnerDiscountCode({
      eventId: input.eventId,
      eventSponsorId: partner.eventSponsorId,
      actorId: input.actorId,
      percent: input.percent,
    });
    out.push({ name: partner.name, result });
  }
  return out;
}

/**
 * Opt a community partner in or out of putting its code in the public partner
 * page's Register link. Scoped to `eventId`; refuses non-community partners.
 * Returns the partner's company name so callers can revalidate its page.
 */
/**
 * A newly linked code has not been through the organizer's publish warnings,
 * so any change of the linked code takes it off the partner page.
 */
async function unpublishPartnerCode(
  tx: Prisma.TransactionClient,
  eventSponsorId: string,
): Promise<void> {
  await tx.eventSponsor.update({
    where: { id: eventSponsorId },
    data: { publishCodeOnPartnerPage: false },
  });
}

/**
 * Turn the partner page's code on or off. Publishing names the DiscountCode
 * the organizer reviewed; it is refused if the linked code is no longer that
 * one. A code deleted and recreated under the same string is a different id.
 */
export async function setPartnerCodePublished(input: {
  eventId: string;
  eventSponsorId: string;
  publish: boolean;
  /** DiscountCode id the organizer saw the warnings for. Required to publish. */
  expectedDiscountCodeId: string | null;
  actorId: string;
}): Promise<{ companyName: string }> {
  const { eventId, eventSponsorId, publish, actorId } = input;
  try {
    return await withSerializableRetry(async (tx) => {
      const es = await tx.eventSponsor.findFirst({
        where: { id: eventSponsorId, eventId },
        select: {
          id: true,
          customBenefits: true,
          tier: { select: { name: true, price: true, kind: true } },
          sponsor: { select: { companyName: true } },
        },
      });
      if (!es || !isCommunityPartnerTier(es.tier)) {
        throw new PartnerDiscountLinkError("Community partner not found for this event.");
      }
      const linkedId = readPartnerDiscountCodeId(es.customBenefits);
      const linked = linkedId
        ? await tx.discountCode.findFirst({
            where: { id: linkedId, eventId },
            select: { id: true, code: true },
          })
        : null;
      if (publish) {
        if (!linked) {
          throw new PartnerDiscountLinkError("Link a discount code before publishing it.");
        }
        if (!input.expectedDiscountCodeId || linked.id !== input.expectedDiscountCodeId) {
          throw new PartnerDiscountLinkError(
            "This partner's code changed. Reload, review the warnings, and try again.",
          );
        }
      }
      const nextBenefits = mergePublishedPartnerDiscountCodeId(
        es.customBenefits,
        publish && linked ? linked.id : null,
      );
      await tx.eventSponsor.update({
        where: { id: es.id },
        data: {
          publishCodeOnPartnerPage: publish,
          customBenefits: nextBenefits
            ? (nextBenefits as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
      await tx.auditLog.create({
        data: {
          actorType: "HUMAN",
          actorId,
          action: publish
            ? "event_sponsor.partner_code_publish"
            : "event_sponsor.partner_code_unpublish",
          entityType: "EventSponsor",
          entityId: es.id,
          diff: {
            eventId,
            publishCodeOnPartnerPage: publish,
            discountCodeId: linked?.id ?? null,
            code: linked?.code ?? null,
          },
        },
      });
      return { companyName: es.sponsor.companyName };
    });
  } catch (error) {
    if (isSerializationConflict(error)) {
      throw new PartnerDiscountLinkError(
        "This partner changed at the same time. Reload and try again.",
      );
    }
    throw error;
  }
}

/** Company name of one EventSponsor in `eventId`, or null. */
export async function eventSponsorCompanyName(
  eventId: string,
  eventSponsorId: string,
): Promise<string | null> {
  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { sponsor: { select: { companyName: true } } },
  });
  return es?.sponsor.companyName ?? null;
}
