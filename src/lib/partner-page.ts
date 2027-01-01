/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Save and publish a community partner's event page (#889). Company profile
 * edits stay in #871. Registration-code publication is left untouched.
 */

import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { readCommunityPartnerLink } from '@/lib/community-partner-link';
import { isCommunityPartnerTier } from '@/lib/community-partners-core';
import { PAGE_TEXT_DISALLOWED, partnerPageContent, type PartnerPageContent } from '@/lib/partner-page-content';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { looksLikeCuid, uniquePartnerPaths } from '@/lib/sponsor-public-path';
import { slugify } from '@/lib/slug';

const id = z.string().trim().min(1).max(128);
const revision = z.number().int().min(0).max(2147483646);
const SLUG_MAX = 80;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type PartnerPageWriteResult =
  | { ok: true; pageId: string; revision: number }
  | { ok: false; reason: 'denied' | 'conflict' | 'invalid' };

type Tx = Prisma.TransactionClient;

function storedSlug(value: string) {
  return value.length >= 1 && value.length <= SLUG_MAX && SLUG_RE.test(value) && !looksLikeCuid(value);
}

/** A legacy name path too long for `legacySlug`. Stored in full, never truncated. */
function storedLongSlug(value: string) {
  return value.length > SLUG_MAX && SLUG_RE.test(value) && !looksLikeCuid(value);
}

/**
 * Lookup key for a long legacy path. Hash here and pass the bytes: computing
 * the key in SQL keeps the planner off the unique index. A reader must still
 * compare the stored text with the requested segment after the lookup.
 */
export function partnerPageLongSlugKey(segment: string) {
  return createHash('sha256').update(segment, 'utf8').digest();
}

function pathSegment(path: string) {
  return path.split('/').filter(Boolean).at(-1) ?? '';
}

async function lockEditor(tx: Tx, actorId: string, eventSponsorId: string) {
  const grants = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM "EventSponsorRep" r
    JOIN "EventSponsor" s ON s.id = r."eventSponsorId"
    JOIN "Event" e ON e.id = s."eventId"
    WHERE s.id = ${eventSponsorId} AND e."demoMode" IS NOT TRUE
      AND r."clerkUserId" = ${actorId} AND r."isSponsorAdmin" AND r."removedAt" IS NULL
    FOR SHARE OF r, s, e`;
  return grants.length > 0;
}

async function authorizePartner(tx: Tx, actorId: string, eventSponsorId: string) {
  if (!actorId || !(await lockEditor(tx, actorId, eventSponsorId))) return null;
  const sponsor = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId },
    select: {
      id: true, eventId: true, tierId: true, publishCodeOnPartnerPage: true, customBenefits: true,
      event: { select: { slug: true, demoMode: true } },
      sponsor: { select: { companyName: true } },
    },
  });
  if (!sponsor || sponsor.event.demoMode) return null;
  const lockedTier = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "SponsorTier" WHERE id = ${sponsor.tierId} FOR SHARE`;
  if (!lockedTier.length) return null;
  const tier = await tx.sponsorTier.findUnique({
    where: { id: sponsor.tierId },
    select: { eventId: true, name: true, price: true, kind: true },
  });
  if (!tier || (tier.eventId !== null && tier.eventId !== sponsor.eventId) ||
      !isCommunityPartnerTier(tier)) return null;
  const link = await readCommunityPartnerLink(tx, sponsor.eventId, sponsor.id);
  if (link.status !== 'typed' && link.status !== 'notes') return null;
  const org = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "AffiliateOrganization"
    WHERE id = ${link.affiliateOrganizationId} AND "eventId" = ${sponsor.eventId}
    FOR SHARE`;
  return org.length ? sponsor : null;
}

// The reader uses the same live event-specific grant and partner association
// as writes. Do not substitute a company contact, site role or cached grant.
export async function readPartnerPageEditor(actorId: string, sponsorId: string) {
  const parsed = id.safeParse(sponsorId);
  if (!actorId || !parsed.success) return null;
  return withSerializableRetry(async (tx) => {
    const sponsor = await authorizePartner(tx, actorId, parsed.data);
    if (!sponsor) return null;
    const page = await tx.partnerPage.findUnique({
      where: { eventSponsorId_eventId: { eventSponsorId: sponsor.id, eventId: sponsor.eventId } },
      select: { id: true, revision: true, publishedRevision: true, status: true, draft: true },
    });
    return {
      eventId: sponsor.eventId, eventSponsorId: sponsor.id,
      pageId: page?.id ?? null, revision: page?.revision ?? 0,
      publishedRevision: page?.publishedRevision ?? null,
      status: page?.status ?? 'DRAFT' as const, draft: page ? page.draft : {},
    };
  }, { classifier: 'driver' });
}

async function reservedPaths(tx: Tx, eventId: string, eventSlug: string, eventSponsorId: string) {
  // Lock every same-event company row before reading names. A concurrent
  // rename that committed after this snapshot then fails serialization and
  // retries, so the first save cannot keep a name path that is no longer unique.
  await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM "Sponsor" s
    JOIN "EventSponsor" es ON es."sponsorId" = s.id
    WHERE es."eventId" = ${eventId}
    ORDER BY s.id
    FOR SHARE OF s`;
  const [sponsors, pages] = await Promise.all([
    tx.eventSponsor.findMany({
      where: { eventId },
      select: { id: true, sponsor: { select: { companyName: true } } },
    }),
    tx.partnerPage.findMany({
      where: { eventId },
      select: { eventSponsorId: true, slug: true, legacySlug: true, legacyLongSlug: true },
    }),
  ]);
  const rows = sponsors.map((row) => ({ id: row.id, companyName: row.sponsor.companyName }));
  const paths = uniquePartnerPaths(eventSlug, rows);
  const taken = new Set<string>(sponsors.map((row) => row.id));
  for (const page of pages) {
    taken.add(page.slug);
    if (page.legacySlug) taken.add(page.legacySlug);
    if (page.legacyLongSlug) taken.add(page.legacyLongSlug);
  }
  const recorded = new Set(pages.map((page) => page.eventSponsorId));
  for (const row of rows) {
    const nameSlug = slugify(row.companyName);
    const segment = pathSegment(paths.get(row.id) ?? '');
    // A shared or unusable name is not a public path. Keep that slug reserved
    // so the first page record cannot claim it as a canonical segment.
    if (nameSlug && segment !== nameSlug) taken.add(nameSlug);
    if (row.id === eventSponsorId || recorded.has(row.id)) continue;
    if (segment && segment !== row.id) taken.add(segment);
  }
  return { paths, taken, companyName: rows.find((row) => row.id === eventSponsorId)?.companyName ?? '' };
}

function nextSlug(base: string, taken: Set<string>) {
  const stem = storedSlug(base) ? base : 'partner';
  if (!taken.has(stem)) return stem;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const candidate = `${stem.slice(0, SLUG_MAX - suffix.length)}${suffix}`;
    if (storedSlug(candidate) && !taken.has(candidate)) return candidate;
  }
  return null;
}

async function createPage(
  tx: Tx,
  actorId: string,
  sponsor: { id: string; eventId: string; event: { slug: string } },
  draft: PartnerPageContent,
): Promise<PartnerPageWriteResult> {
  const { paths, taken, companyName } = await reservedPaths(tx, sponsor.eventId, sponsor.event.slug, sponsor.id);
  const segment = pathSegment(paths.get(sponsor.id) ?? '');
  const named = Boolean(segment && segment !== sponsor.id);
  // A stored page keeps its original path after a company rename. Do not
  // hand that reserved segment to a later partner whose name now matches.
  const free = named && !taken.has(segment);
  const legacySlug = free && storedSlug(segment) ? segment : null;
  // A longer name path is recorded in full on this first save, before a
  // rename can lose it. The canonical slug is a separate, shorter value.
  const legacyLongSlug = free && storedLongSlug(segment) ? segment : null;
  const slug = legacySlug ?? nextSlug(slugify(companyName).slice(0, SLUG_MAX).replace(/-+$/g, ''), taken);
  if (!slug || taken.has(slug)) return { ok: false, reason: 'conflict' };
  try {
    const created = await tx.partnerPage.create({
      data: {
        eventId: sponsor.eventId, eventSponsorId: sponsor.id, slug, legacySlug,
        legacyLongSlug,
        legacyLongSlugKey: legacyLongSlug ? partnerPageLongSlugKey(legacyLongSlug) : null,
        draft, updatedBy: actorId,
      },
      select: { id: true, revision: true },
    });
    return { ok: true, pageId: created.id, revision: created.revision };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { ok: false, reason: 'conflict' };
    }
    throw error;
  }
}

/** The page content schema's limit for `name`. */
const PAGE_NAME_MAX = 120;
const DRAFT_PAGE_NAME_PLACEHOLDER = 'Community partner';

/**
 * The part of a partner name a page name can hold: whole characters only, never
 * half of a surrogate pair, without the characters page text refuses, and no
 * longer than the page-name limit.
 */
export function draftPageName(companyName: string): string {
  let name = '';
  for (const character of companyName.trim()) {
    if (PAGE_TEXT_DISALLOWED.test(character)) continue;
    // Space left in front once a refused character is gone must not use up the limit.
    if (name === '' && character.trim() === '') continue;
    if (name.length + character.length > PAGE_NAME_MAX) break;
    name += character;
  }
  return name.trim();
}

/**
 * Give an approved partner its page record inside the caller's serializable
 * approval transaction (#888). An existing record is returned untouched: its
 * draft, published content, status and paths are never rewritten here. The
 * caller has already authorized the organizer; this does no access check and
 * publishes nothing.
 */
export async function ensurePartnerPageInTransaction(
  tx: Tx, actorId: string, eventId: string, eventSponsorId: string,
): Promise<{ ok: true; pageId: string; created: boolean } | { ok: false; reason: 'not_found' | 'conflict' }> {
  const sponsor = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: {
      id: true, eventId: true, event: { select: { slug: true } }, partnerPage: { select: { id: true } },
      sponsor: { select: { companyName: true, website: true } },
    },
  });
  if (!sponsor) return { ok: false, reason: 'not_found' };
  if (sponsor.partnerPage) return { ok: true, pageId: sponsor.partnerPage.id, created: false };
  // The first draft starts from what the organizer already holds. A website the
  // page rules would refuse is left out rather than blocking the approval.
  // A group name may be longer than a page name, or hold characters a page name
  // may not. The draft starts with the part that fits; the partner's own name is
  // unchanged and the editor can reword it.
  // A name with nothing a page name can hold still gets a draft, under a plain
  // placeholder, so a valid application is never refused over its first page name.
  const fitted = draftPageName(sponsor.sponsor.companyName);
  const blank = {
    name: partnerPageContent.shape.name.safeParse(fitted).success ? fitted : DRAFT_PAGE_NAME_PLACEHOLDER,
    logoUrl: null, description: null, socialLinks: [], callToAction: null,
  };
  const draft = partnerPageContent.safeParse({ ...blank, website: sponsor.sponsor.website ?? null });
  const fallback = draft.success ? draft : partnerPageContent.safeParse({ ...blank, website: null });
  if (!fallback.success) return { ok: false, reason: 'conflict' };
  const created = await createPage(tx, actorId, sponsor, fallback.data);
  if (!created.ok) return { ok: false, reason: 'conflict' };
  await audit(tx, actorId, created.pageId, 'PARTNER_PAGE_CREATED_ON_APPROVAL', { revision: created.revision });
  return { ok: true, pageId: created.pageId, created: true };
}

async function audit(
  tx: Tx, actorId: string, pageId: string, action: string,
  diff: Prisma.InputJsonValue,
) {
  await tx.auditLog.create({
    data: { actorType: 'HUMAN', actorId, entityType: 'PartnerPage', entityId: pageId, action, diff },
  });
}

export async function savePartnerPageDraft(
  actorId: string,
  input: { eventSponsorId: string; revision: number; draft: unknown },
): Promise<PartnerPageWriteResult> {
  const parsed = z.object({
    eventSponsorId: id, revision, draft: partnerPageContent,
  }).strict().safeParse(input);
  if (!actorId) return { ok: false, reason: 'denied' };
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const { eventSponsorId, revision: expected, draft } = parsed.data;

  return withSerializableRetry(async (tx) => {
    const sponsor = await authorizePartner(tx, actorId, eventSponsorId);
    if (!sponsor) return { ok: false, reason: 'denied' };
    const page = await tx.partnerPage.findUnique({
      where: { eventSponsorId },
      select: { id: true, eventId: true, revision: true, published: true, status: true },
    });
    if (!page) {
      if (expected !== 0) return { ok: false, reason: 'conflict' };
      const created = await createPage(tx, actorId, sponsor, draft);
      if (!created.ok) return created;
      await audit(tx, actorId, created.pageId, 'partner.page.save', {
        eventId: sponsor.eventId, eventSponsorId, revision: created.revision,
      });
      return created;
    }
    if (page.eventId !== sponsor.eventId || page.revision !== expected) {
      return { ok: false, reason: 'conflict' };
    }
    const updated = await tx.partnerPage.updateMany({
      where: { id: page.id, eventSponsorId, eventId: sponsor.eventId, revision: expected },
      data: { draft, updatedBy: actorId, revision: { increment: 1 } },
    });
    if (!updated.count) return { ok: false, reason: 'conflict' };
    await audit(tx, actorId, page.id, 'partner.page.save', {
      eventId: sponsor.eventId, eventSponsorId, revision: expected + 1,
    });
    return { ok: true, pageId: page.id, revision: expected + 1 };
  }, { classifier: 'driver' });
}

export async function publishPartnerPage(
  actorId: string,
  input: { eventSponsorId: string; revision: number },
): Promise<PartnerPageWriteResult> {
  const parsed = z.object({ eventSponsorId: id, revision: revision.min(1) }).strict().safeParse(input);
  if (!actorId) return { ok: false, reason: 'denied' };
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const { eventSponsorId, revision: expected } = parsed.data;

  return withSerializableRetry(async (tx) => {
    const sponsor = await authorizePartner(tx, actorId, eventSponsorId);
    if (!sponsor) return { ok: false, reason: 'denied' };
    const page = await tx.partnerPage.findUnique({
      where: { eventSponsorId },
      select: {
        id: true, eventId: true, revision: true, status: true, draft: true, publishedRevision: true,
      },
    });
    if (!page || page.eventId !== sponsor.eventId || page.revision !== expected) {
      return { ok: false, reason: 'conflict' };
    }
    if (page.status === 'WITHDRAWN') return { ok: false, reason: 'denied' };
    if (page.publishedRevision === expected) return { ok: false, reason: 'conflict' };
    const content = partnerPageContent.safeParse(page.draft);
    if (!content.success || !isDeepStrictEqual(content.data, page.draft)) {
      return { ok: false, reason: 'invalid' };
    }
    const updated = await tx.partnerPage.updateMany({
      where: {
        id: page.id, eventSponsorId, eventId: sponsor.eventId,
        revision: expected, status: page.status,
      },
      data: {
        published: content.data, publishedRevision: expected,
        publishedAt: new Date(), publishedBy: actorId, status: 'PUBLISHED',
      },
    });
    if (!updated.count) return { ok: false, reason: 'conflict' };
    await audit(tx, actorId, page.id, 'partner.page.publish', {
      eventId: sponsor.eventId, eventSponsorId, revision: expected,
    });
    return { ok: true, pageId: page.id, revision: expected };
  }, { classifier: 'driver' });
}
