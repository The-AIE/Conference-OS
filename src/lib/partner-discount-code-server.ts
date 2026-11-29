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
import { withSerializableRetry } from "@/lib/prisma-retry";
import { isCommunityPartnerTier } from "@/lib/community-partners-core";
import { publicCatalogTicketTypeWhere } from "@/lib/public-tickets";
import {
  PARTNER_DISCOUNT_CODE_KEY,
  earliestPublicSaleStart,
  mergePartnerDiscountCodeId,
  readPartnerDiscountCodeId,
  shapePartnerDiscountCode,
  type PartnerDiscountCodeView,
} from "@/lib/partner-discount-code";

/**
 * The linked code for one already-authorized EventSponsor, shaped for the
 * partner dashboard. Null when nothing is linked or the link is stale
 * (code deleted, or belongs to another event).
 */
export async function loadPartnerDiscountCodeView(
  eventSponsor: { eventId: string; customBenefits: unknown },
  opts: { now?: Date } = {},
): Promise<PartnerDiscountCodeView | null> {
  const codeId = readPartnerDiscountCodeId(eventSponsor.customBenefits);
  if (!codeId) return null;

  const [code, event, ticketTypes] = await Promise.all([
    prisma.discountCode.findFirst({
      where: { id: codeId, eventId: eventSponsor.eventId },
      select: {
        code: true,
        discountPercent: true,
        discountAmount: true,
        maxUses: true,
        uses: true,
        expiresAt: true,
      },
    }),
    prisma.event.findUnique({
      where: { id: eventSponsor.eventId },
      select: { timezone: true, ticketSaleOpen: true },
    }),
    prisma.ticketType.findMany({
      where: {
        eventId: eventSponsor.eventId,
        ...publicCatalogTicketTypeWhere(),
      },
      select: {
        saleStartsAt: true,
        quantity: true,
        isComped: true,
        isScholarship: true,
      },
    }),
  ]);
  if (!code) return null;

  return shapePartnerDiscountCode(code, {
    salesOpenAt: earliestPublicSaleStart(ticketTypes),
    ticketSalesOpen: event?.ticketSaleOpen ?? false,
    now: opts.now ?? new Date(),
    timeZone: event?.timezone || "UTC",
  });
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
 * The uniqueness check and the read-merge-write of customBenefits run in
 * one Serializable transaction (`withSerializableRetry`, the same guard the
 * comp-allotment override uses on this column). Two organizers linking the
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
    await withSerializableRetry(async (tx) => {
      const es = await tx.eventSponsor.findFirst({
        where: { id: eventSponsorId, eventId },
        select: {
          id: true,
          customBenefits: true,
          tier: { select: { name: true, price: true, kind: true } },
        },
      });
      if (!es || !isCommunityPartnerTier(es.tier)) {
        throw new PartnerDiscountLinkError(
          "Community partner not found for this event.",
        );
      }

      if (discountCodeId) {
        const code = await tx.discountCode.findFirst({
          where: { id: discountCodeId, eventId, isScholarship: false },
          select: { id: true },
        });
        if (!code) {
          throw new PartnerDiscountLinkError(
            "Discount code not found for this event.",
          );
        }
        const holder = await tx.eventSponsor.findFirst({
          where: {
            eventId,
            id: { not: es.id },
            customBenefits: {
              path: [PARTNER_DISCOUNT_CODE_KEY],
              equals: discountCodeId,
            },
          },
          select: { id: true },
        });
        if (holder) {
          throw new PartnerDiscountLinkError(
            "That discount code is already linked to another partner.",
          );
        }
      }

      const next = mergePartnerDiscountCodeId(
        es.customBenefits,
        discountCodeId,
      );
      await tx.eventSponsor.update({
        where: { id: es.id },
        data: {
          customBenefits:
            next === null ? Prisma.DbNull : (next as Prisma.InputJsonValue),
        },
      });
    });
  } catch (error) {
    if (isSerializationConflict(error)) {
      throw new PartnerDiscountLinkError(
        "Partner discount codes changed at the same time. Reload and try again.",
      );
    }
    throw error;
  }
}
