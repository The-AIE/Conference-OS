/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Per-partner community discount codes (#27): persistence.
 *
 * Creates a DiscountCode for a partner and links it through
 * EventSponsor.customBenefits (see partner-discount-code.ts). No schema change.
 */

import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { partnerKindForTier } from '@/lib/community-partners-core';
import {
  DEFAULT_PARTNER_DISCOUNT_PERCENT,
  isPartnerDiscountCodeLive,
  mergePartnerDiscountCodeId,
  normalizeDiscountCodeParam,
  partnerDiscountLabel,
  readPartnerDiscountCodeId,
  suggestPartnerDiscountCode,
} from '@/lib/partner-discount-code';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { uniquePartnerPaths } from '@/lib/sponsor-public-path';

const log = createLogger('partner-discount-codes');

export type PartnerDiscountCodeView = {
  id: string;
  code: string;
  label: string | null;
  usedCount: number;
  live: boolean;
};

export type CreatePartnerCodeResult =
  | { status: 'created' | 'existing'; code: string }
  | { status: 'error'; error: string };

function isPrismaCode(error: unknown, code: 'P2002' | 'P2034'): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === code
  );
}

/** Linked codes for a set of EventSponsors, keyed by EventSponsor id. */
export async function getPartnerDiscountCodes(
  eventId: string,
  eventSponsors: Array<{ id: string; customBenefits: unknown }>,
  now: Date = new Date()
): Promise<Map<string, PartnerDiscountCodeView>> {
  const codeIdBySponsor = new Map<string, string>();
  for (const es of eventSponsors) {
    const codeId = readPartnerDiscountCodeId(es.customBenefits);
    if (codeId) codeIdBySponsor.set(es.id, codeId);
  }
  const result = new Map<string, PartnerDiscountCodeView>();
  if (codeIdBySponsor.size === 0) return result;

  const codes = await prisma.discountCode.findMany({
    where: { eventId, id: { in: [...new Set(codeIdBySponsor.values())] } },
    include: {
      _count: {
        select: { registrations: { where: occupyingInventoryWhere({}, now) } },
      },
    },
  });
  const byId = new Map(codes.map((c) => [c.id, c]));

  for (const [eventSponsorId, codeId] of codeIdBySponsor) {
    const code = byId.get(codeId);
    if (!code) continue; // deleted in Discount Codes, or another event's id
    const usedCount = code._count.registrations;
    result.set(eventSponsorId, {
      id: code.id,
      code: code.code,
      label: partnerDiscountLabel(code),
      usedCount,
      live: isPartnerDiscountCodeLive(code, usedCount, now),
    });
  }
  return result;
}

/**
 * Public partner page path per EventSponsor id for one event. A name slug is
 * used only when no other EventSponsor in the event shares it; otherwise the
 * id, so a link can never open another organization's page or code.
 */
export async function getPartnerPagePaths(
  eventId: string,
  eventSlug: string
): Promise<Map<string, string>> {
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: { id: true, sponsor: { select: { companyName: true } } },
  });
  return uniquePartnerPaths(
    eventSlug,
    rows.map((r) => ({ id: r.id, companyName: r.sponsor.companyName }))
  );
}

/** One EventSponsor's linked code, or null. */
export async function getPartnerDiscountCode(eventSponsor: {
  id: string;
  eventId: string;
  customBenefits: unknown;
}): Promise<PartnerDiscountCodeView | null> {
  const map = await getPartnerDiscountCodes(eventSponsor.eventId, [eventSponsor]);
  return map.get(eventSponsor.id) ?? null;
}

/**
 * Create and link a partner's code. Returns the existing code when the partner
 * already has a live link, so running it twice never makes a duplicate.
 * Refuses (never links) a code name that already exists anywhere.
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
    return { status: 'error', error: 'Discount must be between 1% and 100%.' };
  }

  const es = await prisma.eventSponsor.findFirst({
    where: { id: input.eventSponsorId, eventId: input.eventId },
    select: {
      id: true,
      customBenefits: true,
      sponsor: { select: { companyName: true } },
      tier: { select: { name: true, price: true, kind: true } },
    },
  });
  if (!es) return { status: 'error', error: 'Partner not found for this event.' };
  if (!partnerKindForTier(es.tier)) {
    return { status: 'error', error: 'Only partners get a community code.' };
  }

  const linkedId = readPartnerDiscountCodeId(es.customBenefits);
  if (linkedId) {
    const linked = await prisma.discountCode.findFirst({
      where: { id: linkedId, eventId: input.eventId },
      select: { code: true },
    });
    if (linked) return { status: 'existing', code: linked.code };
  }

  const requested = input.code?.trim() ? normalizeDiscountCodeParam(input.code) : null;
  if (input.code?.trim() && !requested) {
    return {
      status: 'error',
      error: 'Use letters, numbers, dashes, or underscores (64 max).',
    };
  }
  const code = requested ?? suggestPartnerDiscountCode(es.sponsor.companyName, percent);
  if (!code) {
    return { status: 'error', error: 'Add a code name; this partner name has no letters or numbers.' };
  }

  const clash = await prisma.discountCode.findUnique({
    where: { code },
    select: { id: true },
  });
  if (clash) {
    return { status: 'error', error: `${code} is already in use. Pick another code.` };
  }

  // Serializable, and the link is re-checked inside: two organizers creating a
  // code for the same partner at once can't both succeed and orphan one code.
  let outcome: CreatePartnerCodeResult = { status: 'created', code };
  try {
    await prisma.$transaction(
      async (tx) => {
        const fresh = await tx.eventSponsor.findUniqueOrThrow({
          where: { id: es.id },
          select: { customBenefits: true },
        });
        const raceId = readPartnerDiscountCodeId(fresh.customBenefits);
        if (raceId && raceId !== linkedId) {
          const raced = await tx.discountCode.findFirst({
            where: { id: raceId, eventId: input.eventId },
            select: { code: true },
          });
          if (raced) {
            outcome = { status: 'existing', code: raced.code };
            return;
          }
        }
        const created = await tx.discountCode.create({
          data: { eventId: input.eventId, code, discountPercent: percent },
        });
        const next = mergePartnerDiscountCodeId(fresh.customBenefits, created.id);
        await tx.eventSponsor.update({
          where: { id: es.id },
          data: {
            customBenefits:
              next === null ? Prisma.DbNull : (next as Prisma.InputJsonValue),
          },
        });
        await tx.auditLog.create({
          data: {
            actorType: 'HUMAN',
            actorId: input.actorId,
            action: 'discount_code.create',
            entityType: 'DiscountCode',
            entityId: created.id,
            diff: {
              eventId: input.eventId,
              code,
              discountPercent: percent,
              partnerEventSponsorId: es.id,
            },
          },
        });
      },
      { isolationLevel: 'Serializable' }
    );
  } catch (error) {
    if (isPrismaCode(error, 'P2002')) {
      return { status: 'error', error: `${code} is already in use. Pick another code.` };
    }
    if (isPrismaCode(error, 'P2034')) {
      return {
        status: 'error',
        error: 'Someone else just changed this partner. Refresh and try again.',
      };
    }
    log.error('createPartnerDiscountCode failed:', error);
    return { status: 'error', error: 'Could not create the code. Try again.' };
  }
  return outcome;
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
        result: { status: 'error', error: 'Partner has no listing record.' },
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
