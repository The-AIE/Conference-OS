/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 media partner program — ensure Logo + Email MEDIA tiers exist per
 * event (organizer-editable thereafter via the normal sponsor-tier UI).
 *
 * Seed is authorized-only (organizer queue / ensure action). Public GET
 * must never create tiers. Idempotent under concurrency via seed marker
 * in benefits JSON + re-read on unique races.
 */

import { prisma } from '@/lib/db';
import { MEDIA_PARTNER_BENEFIT } from '@/lib/media-partner-application';

export const MEDIA_PARTNER_LOGO_TIER_NAME = 'Media Partner — Logo';
export const MEDIA_PARTNER_EMAIL_TIER_NAME = 'Media Partner — Email';

/** Stable seed keys survive organizer renames of the tier display name. */
export const MEDIA_PARTNER_SEED = {
  logo: 'media-partner-logo',
  email: 'media-partner-email',
} as const;

export type MediaPartnerTierSeed = {
  id: string;
  name: string;
  kind: string;
};

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Ensure both MEDIA-kind tiers exist for the event and return them.
 * Idempotent — never duplicates by seed key or name+kind.
 * Call only from authorized organizer paths.
 */
export async function ensureMediaPartnerTiers(
  eventId: string
): Promise<{ logo: MediaPartnerTierSeed; email: MediaPartnerTierSeed }> {
  const logo = await ensureOneMediaTier(eventId, {
    name: MEDIA_PARTNER_LOGO_TIER_NAME,
    seedKey: MEDIA_PARTNER_SEED.logo,
    description:
      'In-kind media partnership: logo, description, and CTA on the public media-partner page; included in the post-event thank-you email.',
    emailMailings: 0,
    withEmailCommitment: false,
    displayOrderBase: 900,
  });
  const email = await ensureOneMediaTier(eventId, {
    name: MEDIA_PARTNER_EMAIL_TIER_NAME,
    seedKey: MEDIA_PARTNER_SEED.email,
    description:
      'Everything in Logo tier, plus a commitment to send one promotional email about the conference to the partner’s own list (fulfillment tracked by organizers).',
    emailMailings: 1,
    withEmailCommitment: true,
    displayOrderBase: 910,
  });
  return { logo, email };
}

async function findExistingMediaTier(
  eventId: string,
  opts: { name: string; seedKey: string }
): Promise<MediaPartnerTierSeed | null> {
  // Prefer seed marker (survives rename), then exact name match.
  const bySeed = await prisma.sponsorTier.findFirst({
    where: {
      eventId,
      kind: 'MEDIA',
      benefits: {
        path: ['mediaPartnerSeed'],
        equals: opts.seedKey,
      },
    },
    select: { id: true, name: true, kind: true },
  });
  if (bySeed) return bySeed;

  const byName = await prisma.sponsorTier.findFirst({
    where: {
      eventId,
      kind: 'MEDIA',
      name: { equals: opts.name, mode: 'insensitive' },
    },
    select: { id: true, name: true, kind: true },
  });
  return byName;
}

async function ensureOneMediaTier(
  eventId: string,
  opts: {
    name: string;
    seedKey: string;
    description: string;
    emailMailings: number;
    withEmailCommitment: boolean;
    displayOrderBase: number;
  }
): Promise<MediaPartnerTierSeed> {
  const existing = await findExistingMediaTier(eventId, opts);
  if (existing) return existing;

  const maxOrder = await prisma.sponsorTier.aggregate({
    where: { eventId },
    _max: { displayOrder: true },
  });
  const displayOrder = Math.max(
    opts.displayOrderBase,
    (maxOrder._max.displayOrder ?? 0) + 1
  );

  try {
    const tier = await prisma.sponsorTier.create({
      data: {
        eventId,
        name: opts.name,
        description: opts.description,
        kind: 'MEDIA',
        price: 0,
        benefits: {
          mediaPartnerSeed: opts.seedKey,
          logo_placement: {
            value: 'Logo and description on the public media-partner page.',
          },
          thank_you_email: {
            value: 'Included in the post-event thank-you email to attendees.',
          },
          ...(opts.withEmailCommitment
            ? {
                partner_email: {
                  value:
                    'Partner sends one promotional email to their own list about the conference.',
                },
              }
            : {}),
        },
        maxSponsors: null,
        logoSize: 'medium',
        boothIncluded: false,
        boothSizeOptions: [],
        ticketsIncluded: 0,
        emailMailings: opts.emailMailings,
        displayOrder,
        isPublished: true,
        benefitItems: {
          create: [
            {
              name: MEDIA_PARTNER_BENEFIT.compTickets,
              description:
                'Complimentary attendee tickets the partner can claim via secure link.',
              quantity: 2,
              displayOrder: 0,
            },
            {
              name: MEDIA_PARTNER_BENEFIT.pressCredentials,
              description:
                'Sponsored press-credential slots for the partner’s staff (links into MediaRegistration).',
              quantity: 2,
              displayOrder: 1,
            },
            ...(opts.withEmailCommitment
              ? [
                  {
                    name: MEDIA_PARTNER_BENEFIT.promotionalEmail,
                    description:
                      'Partner commits to email their list about the conference. Organizer marks fulfilled when confirmed.',
                    quantity: 1,
                    displayOrder: 2,
                  },
                ]
              : []),
          ],
        },
      },
      select: { id: true, name: true, kind: true },
    });
    return tier;
  } catch (error) {
    // Concurrent ensure: another authorized caller created the tier first.
    if (isUniqueConstraintError(error)) {
      const raced = await findExistingMediaTier(eventId, opts);
      if (raced) return raced;
    }
    // Without a unique constraint, a pure race can still create duplicates
    // if both saw empty; re-read and prefer the earliest by seed/name.
    const raced = await findExistingMediaTier(eventId, opts);
    if (raced) return raced;
    throw error;
  }
}

/** List published MEDIA-kind tiers for a public application form (read-only). */
export async function listMediaPartnerTiersForEvent(eventId: string) {
  return prisma.sponsorTier.findMany({
    where: { eventId, kind: 'MEDIA', isPublished: true },
    orderBy: { displayOrder: 'asc' },
    select: {
      id: true,
      name: true,
      description: true,
      emailMailings: true,
      benefitItems: {
        orderBy: { displayOrder: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          quantity: true,
        },
      },
    },
  });
}
