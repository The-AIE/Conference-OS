/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Persist community partners through EventSponsor on a free tier plus AffiliateOrganization for
 * scholarship quotas.
 */

import { prisma } from '@/lib/db';
import { reinstateCommunityPartner } from '@/lib/community-partner-reinstate';
import { isPrismaSerializationConflict, withSerializableRetry } from '@/lib/prisma-retry';
import {
  COMMUNITY_PARTNER_TIER_NAME,
  PARTNER_KINDS,
  encodeCommunityPartnerNotes,
  isCommunityPartnerTier,
  parseCommunityPartnerNotes,
  isRetiredCommunityPartner,
  parseRetiredPartnerGrantIds,
  withRetiredCommunityPartnerMarker,
  withRetiredPartnerGrantIds,
  partnerKindForTier,
  syntheticPartnerContactEmail,
  type CommunityPartnerParsedInput,
  type PartnerKind,
} from '@/lib/community-partners-core';
import {
  ALL_CONTACTS_INCLUDE,
  ensurePrimaryFromEmbedded,
  revokeSponsorContactInvites,
  normalizeContactEmail,
  primaryFromPartner,
  type OrgPartnerContactView,
} from '@/lib/org-partner-contacts';
import { publicEventSponsorWhere } from '@/lib/public-sponsors';
import { readPartnerDiscountCodeId } from '@/lib/partner-discount-code';
import { readAffiliatePartnerPassBudgetsForEvent } from '@/lib/partner-pass-budget-event';
import {
  hidePartnerSponsorKeepingClaimedSeats,
  preserveClaimedPartnerRegistrations,
  preserveClaimedRegistrationsForSponsor,
} from '@/lib/community-partner-retirement';

export type CommunityPartnerRow = {
  /** AffiliateOrganization id — primary handle for quota. */
  id: string;
  eventSponsorId: string;
  sponsorId: string;
  name: string;
  logoUrl: string | null;
  website: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contacts: OrgPartnerContactView[];
  quota: number;
  used: number;
  remaining: number;
  notes: string | null;
  discountCodeId: string | null;
};

async function ensureCommunityPartnerTier(eventId: string) {
  const existing = await prisma.sponsorTier.findFirst({
    where: {
      eventId,
      price: 0,
      name: { equals: COMMUNITY_PARTNER_TIER_NAME, mode: 'insensitive' },
    },
  });
  if (existing) return existing;

  const maxOrder = await prisma.sponsorTier.aggregate({
    where: { eventId },
    _max: { displayOrder: true },
  });

  return prisma.sponsorTier.create({
    data: {
      eventId,
      name: COMMUNITY_PARTNER_TIER_NAME,
      description:
        'Free community partnerships: logo on the public event site and a scholarship free-pass quota.',
      kind: 'LEVEL',
      price: 0,
      benefits: {
        logo_placement: {
          value: 'Community Partner listing on the event site.',
        },
        free_pass_quota: {
          value: 'Scholarship free-pass quota via AffiliateOrganization.',
        },
      },
      maxSponsors: null,
      logoSize: 'small',
      boothIncluded: false,
      boothSizeOptions: [],
      ticketsIncluded: 0,
      emailMailings: 0,
      displayOrder: (maxOrder._max.displayOrder ?? 0) + 10,
      isPublished: true,
    },
  });
}

export async function listCommunityPartners(
  eventId: string
): Promise<CommunityPartnerRow[]> {
  const orgs = await prisma.affiliateOrganization.findMany({
    where: { eventId },
    orderBy: { name: 'asc' },
    include: {
      ...ALL_CONTACTS_INCLUDE,
    },
  });

  const communityOrgs = orgs.filter(
    (o) => parseCommunityPartnerNotes(o.notes).isCommunityPartner
  );
  if (communityOrgs.length === 0) return [];

  const eventSponsorIds = communityOrgs
    .map((o) => parseCommunityPartnerNotes(o.notes).eventSponsorId)
    .filter((id): id is string => Boolean(id));

  const eventSponsors =
    eventSponsorIds.length > 0
      ? await prisma.eventSponsor.findMany({
          where: { eventId, id: { in: eventSponsorIds } },
          include: { sponsor: true, tier: true },
        })
      : [];

  const esById = new Map(eventSponsors.map((es) => [es.id, es]));
  const budgets = await readAffiliatePartnerPassBudgetsForEvent(prisma, eventId);

  const rows: CommunityPartnerRow[] = [];
  for (const org of communityOrgs) {
    const meta = parseCommunityPartnerNotes(org.notes);
    const es = meta.eventSponsorId ? esById.get(meta.eventSponsorId) : undefined;
    const usage = budgets.get(org.id);
    if (!usage) continue;
    const primary = primaryFromPartner(org);
    rows.push({
      id: org.id,
      eventSponsorId: es?.id ?? meta.eventSponsorId ?? '',
      sponsorId: es?.sponsorId ?? '',
      name: org.name,
      logoUrl: es?.logoUrl || es?.sponsor.logoUrl || null,
      website: es?.sponsor.website ?? null,
      contactName: primary.name || org.contactName,
      contactEmail: primary.email || org.contactEmail,
      contacts: org.contacts.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        role: c.role,
        isPrimary: c.isPrimary,
        createdAt: c.createdAt,
      })),
      quota: org.quota,
      used: usage.used,
      remaining: usage.remaining,
      notes: meta.freeText || null,
      discountCodeId: readPartnerDiscountCodeId(es?.customBenefits),
    });
  }
  return rows;
}

/** Public logo listing: EventSponsors on the free Community Partner tier. */
export async function listPublicCommunityPartners(eventId: string): Promise<
  Array<{
    id: string;
    companyName: string;
    logoUrl: string | null;
    website: string | null;
  }>
> {
  const tiers = await prisma.sponsorTier.findMany({
    where: { eventId, price: 0 },
    select: { id: true, name: true, price: true, kind: true },
  });
  const cpTierIds = tiers.filter(isCommunityPartnerTier).map((t) => t.id);
  if (cpTierIds.length === 0) return [];

  const rows = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      tierId: { in: cpTierIds },
      // Exclude unpaid PROSPECT deals from public partner listings.
      ...publicEventSponsorWhere(),
    },
    include: { sponsor: true },
    orderBy: { createdAt: 'asc' },
  });

  return rows.map((es) => ({
    id: es.id,
    companyName: es.sponsor.companyName,
    logoUrl: es.logoUrl || es.sponsor.logoUrl || null,
    website: es.sponsor.website ?? null,
  }));
}

/**
 * Load all partner kinds with one tier query and one sponsor query. Group afterward so adding kinds
 * does not add database round trips.
 */
export async function listPublicPartnersByKind(eventId: string): Promise<
  Record<
    PartnerKind,
    Array<{
      id: string;
      companyName: string;
      logoUrl: string | null;
      website: string | null;
    }>
  >
> {
  const empty = Object.fromEntries(
    PARTNER_KINDS.map((kind) => [kind, []])
  ) as Record<PartnerKind, never[]>;

  const tiers = await prisma.sponsorTier.findMany({
    where: { eventId, price: 0 },
    select: { id: true, name: true, price: true, kind: true },
  });

  const kindByTierId = new Map<string, PartnerKind>();
  for (const tier of tiers) {
    const kind = partnerKindForTier(tier);
    if (kind) kindByTierId.set(tier.id, kind);
  }
  if (kindByTierId.size === 0) return empty;

  const rows = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      tierId: { in: [...kindByTierId.keys()] },
      // Exclude unpaid PROSPECT deals from public partner listings.
      ...publicEventSponsorWhere(),
    },
    include: { sponsor: true },
    orderBy: { createdAt: 'asc' },
  });

  const grouped = Object.fromEntries(
    PARTNER_KINDS.map((kind) => [kind, [] as Array<{
      id: string;
      companyName: string;
      logoUrl: string | null;
      website: string | null;
    }>])
  ) as Record<
    PartnerKind,
    Array<{
      id: string;
      companyName: string;
      logoUrl: string | null;
      website: string | null;
    }>
  >;

  for (const es of rows) {
    const kind = es.tierId ? kindByTierId.get(es.tierId) : undefined;
    if (!kind) continue;
    grouped[kind].push({
      id: es.id,
      companyName: es.sponsor.companyName,
      logoUrl: es.logoUrl || es.sponsor.logoUrl || null,
      website: es.sponsor.website ?? null,
    });
  }

  return grouped;
}

export async function createCommunityPartner(
  eventId: string,
  input: CommunityPartnerParsedInput & { logoUrl: string | null }
): Promise<{ id: string }> {
  const tier = await ensureCommunityPartnerTier(eventId);
  const name = input.name.trim();
  const contactName = input.contactName?.trim() || name;
  const contactEmail =
    input.contactEmail?.trim() || syntheticPartnerContactEmail(name, eventId);

  return withSerializableRetry(async (tx) => {
    const existing = await tx.affiliateOrganization.findFirst({
      where: { eventId, name },
    });
    if (existing) {
      const existingMeta = parseCommunityPartnerNotes(existing.notes);
      if (existingMeta.isCommunityPartner) {
        throw new Error('A community partner with this name already exists.');
      }
      if (!isRetiredCommunityPartner(existing.notes)) {
        throw new Error('An affiliate organization with this name already exists.');
      }
      return reinstateCommunityPartner(tx, {
        eventId,
        org: existing,
        tierId: tier.id,
        name,
        contactName,
        contactEmail,
        quota: input.quota,
        notes: input.notes,
        logoUrl: input.logoUrl,
        website: input.website ?? null,
      });
    }

    const org = await tx.affiliateOrganization.create({
      data: {
        eventId,
        name,
        contactName,
        contactEmail,
        quota: input.quota,
        notes: encodeCommunityPartnerNotes({ freeText: input.notes }),
      },
    });

    const sponsor = await tx.sponsor.create({
      data: {
        companyName: name,
        website: input.website ?? null,
        logoUrl: input.logoUrl ?? null,
        contactName,
        contactEmail,
      },
    });

    const eventSponsor = await tx.eventSponsor.create({
      data: {
        eventId,
        sponsorId: sponsor.id,
        tierId: tier.id,
        logoUrl: input.logoUrl ?? null,
        paid: true, // free tier — no payment owed
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: org.id,
          freeText: input.notes,
        }),
      },
    });

    await tx.affiliateOrganization.update({
      where: { id: org.id },
      data: {
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: org.id,
          eventSponsorId: eventSponsor.id,
          freeText: input.notes,
        }),
      },
    });

    await tx.eventSponsor.update({
      where: { id: eventSponsor.id },
      data: {
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: org.id,
          eventSponsorId: eventSponsor.id,
          freeText: input.notes,
        }),
      },
    });

    await ensurePrimaryFromEmbedded(
      { kind: 'partner', id: org.id },
      { name: contactName, email: contactEmail },
      tx
    );
    await ensurePrimaryFromEmbedded(
      { kind: 'sponsor', id: sponsor.id },
      { name: contactName, email: contactEmail },
      tx
    );

    return { id: org.id };
  });
}

export async function updateCommunityPartner(
  eventId: string,
  affiliateOrgId: string,
  input: CommunityPartnerParsedInput & { logoUrl: string | null }
): Promise<void> {
  const org = await prisma.affiliateOrganization.findFirst({
    where: { id: affiliateOrgId, eventId },
  });
  if (!org) {
    throw new Error('Community partner not found for this event');
  }
  const meta = parseCommunityPartnerNotes(org.notes);
  if (!meta.isCommunityPartner) {
    throw new Error('Not a community partner organization');
  }
  if (!meta.eventSponsorId) {
    throw new Error('Community partner is missing logo placement link');
  }

  const eventSponsor = await prisma.eventSponsor.findFirst({
    where: { id: meta.eventSponsorId, eventId },
    include: { sponsor: true },
  });
  if (!eventSponsor) {
    throw new Error('Community partner logo record not found for this event');
  }

  const name = input.name.trim();
  const contactName = input.contactName?.trim() || name;
  const contactEmail =
    input.contactEmail?.trim() || org.contactEmail || syntheticPartnerContactEmail(name, eventId);
  const notes = encodeCommunityPartnerNotes({
    affiliateOrgId: org.id,
    eventSponsorId: eventSponsor.id,
    freeText: input.notes,
  });

  await prisma.$transaction(async (tx) => {
    await tx.affiliateOrganization.update({
      where: { id: org.id },
      data: {
        name,
        contactName,
        contactEmail,
        quota: input.quota,
        notes,
      },
    });
    if (normalizeContactEmail(eventSponsor.sponsor.contactEmail) !== normalizeContactEmail(contactEmail)) {
      await revokeSponsorContactInvites(tx, eventSponsor.sponsorId, eventSponsor.sponsor.contactEmail);
    }
    await tx.sponsor.update({
      where: { id: eventSponsor.sponsorId },
      data: {
        companyName: name,
        website: input.website ?? null,
        logoUrl: input.logoUrl ?? null,
        contactName,
        contactEmail,
      },
    });
    await tx.eventSponsor.update({
      where: { id: eventSponsor.id },
      data: {
        logoUrl: input.logoUrl ?? null,
        notes,
      },
    });
    const partnerPrimary = await ensurePrimaryFromEmbedded(
      { kind: 'partner', id: org.id },
      { name: contactName, email: contactEmail },
      tx
    );
    if (partnerPrimary && (
      partnerPrimary.name !== contactName ||
      partnerPrimary.email !== contactEmail
    )) {
      await tx.orgPartnerContact.update({
        where: { id: partnerPrimary.id },
        data: { name: contactName, email: contactEmail },
      });
    }
    const sponsorPrimary = await ensurePrimaryFromEmbedded(
      { kind: 'sponsor', id: eventSponsor.sponsorId },
      { name: contactName, email: contactEmail },
      tx
    );
    if (sponsorPrimary && (
      sponsorPrimary.name !== contactName ||
      sponsorPrimary.email !== contactEmail
    )) {
      if (normalizeContactEmail(sponsorPrimary.email) !== normalizeContactEmail(contactEmail)) {
        await revokeSponsorContactInvites(tx, eventSponsor.sponsorId, sponsorPrimary.email);
      }
      await tx.orgPartnerContact.update({
        where: { id: sponsorPrimary.id },
        data: { name: contactName, email: contactEmail },
      });
    }
  });
}

export async function retireCommunityPartnerLinkForSponsor(
  client: {
    affiliateOrganization: {
      findMany: typeof prisma.affiliateOrganization.findMany;
      update: typeof prisma.affiliateOrganization.update;
    };
  },
  eventId: string,
  eventSponsorId: string,
  sponsorId?: string | null,
): Promise<void> {
  const orgs = await client.affiliateOrganization.findMany({
    where: { eventId },
    select: { id: true, notes: true },
  });
  for (const org of orgs) {
    const orgMeta = parseCommunityPartnerNotes(org.notes);
    if (!orgMeta.isCommunityPartner) continue;
    if (orgMeta.eventSponsorId !== eventSponsorId) {
      continue;
    }
    await client.affiliateOrganization.update({
      where: { id: org.id },
      data: {
        notes: withRetiredCommunityPartnerMarker(withRetiredPartnerGrantIds(orgMeta.freeText, parseRetiredPartnerGrantIds(org.notes)), sponsorId),
      },
    });
  }
}

export async function removeEventSponsorAndRetirePartnerLink(
  eventId: string,
  eventSponsorId: string,
) {
  return withSerializableRetry(async (tx) => {
    const existing = await tx.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId },
      select: { id: true, notes: true, sponsorId: true },
    });
    if (!existing) throw new Error('Sponsorship not found for this event.');
    await preserveClaimedRegistrationsForSponsor(tx, eventId, eventSponsorId);
    const claimedSeatCount = await tx.sponsorCompTicket.count({
      where: { eventSponsorId, status: 'CLAIMED', claimedByRegistrationId: { not: null } },
    });
    if (parseCommunityPartnerNotes(existing.notes).isCommunityPartner && claimedSeatCount > 0) {
      await hidePartnerSponsorKeepingClaimedSeats(tx, eventSponsorId, eventId);
    } else {
      const deleted = await tx.eventSponsor.deleteMany({
        where: { id: eventSponsorId, eventId },
      });
      if (deleted.count !== 1) {
        throw new Error('Sponsorship not found for this event.');
      }
    }
    await retireCommunityPartnerLinkForSponsor(tx, eventId, eventSponsorId, existing.sponsorId);
    return { id: existing.id };
  });
}

export async function deleteCommunityPartner(
  eventId: string,
  affiliateOrgId: string
): Promise<void> {
  await withSerializableRetry(async (tx) => {
    const org = await tx.affiliateOrganization.findFirst({
      where: { id: affiliateOrgId, eventId },
      include: {
        _count: {
          select: { scholarshipApplications: true },
        },
      },
    });
    if (!org) {
      throw new Error('Community partner not found for this event');
    }
    const meta = parseCommunityPartnerNotes(org.notes);
    if (!meta.isCommunityPartner) {
      throw new Error('Not a community partner organization');
    }

    const linkedSponsor = meta.eventSponsorId
      ? await tx.eventSponsor.findFirst({
          where: { id: meta.eventSponsorId, eventId },
          select: { id: true, notes: true, sponsorId: true },
        })
      : null;
    const linkedSponsorId =
      linkedSponsor &&
      parseCommunityPartnerNotes(linkedSponsor.notes).affiliateOrgId === org.id
        ? linkedSponsor.id
        : null;
    const claimedSeatCount = linkedSponsorId
      ? await tx.sponsorCompTicket.count({
          where: {
            eventSponsorId: linkedSponsorId,
            eventId,
            status: 'CLAIMED',
            claimedByRegistrationId: { not: null },
          },
        })
      : 0;

    if (org._count.scholarshipApplications > 0 || claimedSeatCount > 0) {
      // Keep the affiliate org so historical scholarship refs stay valid; only
      // remove public logo placement. Clear the community-partner marker so it
      // no longer appears in the partner manager as an active partner.
      if (linkedSponsorId) {
        await preserveClaimedPartnerRegistrations(
          tx,
          eventId,
          linkedSponsorId,
          org.id,
        );
        if (claimedSeatCount > 0) {
          await hidePartnerSponsorKeepingClaimedSeats(tx, linkedSponsorId, eventId);
        } else {
          await tx.eventSponsor.deleteMany({
            where: { id: linkedSponsorId, eventId },
          });
        }
      }
      const current = await tx.affiliateOrganization.findFirst({
        where: { id: org.id, eventId },
        select: { notes: true },
      });
      const currentMeta = parseCommunityPartnerNotes(current?.notes);
      await tx.affiliateOrganization.update({
        where: { id: org.id },
        data: {
          notes: withRetiredCommunityPartnerMarker(
            withRetiredPartnerGrantIds(
              currentMeta.freeText,
              parseRetiredPartnerGrantIds(current?.notes),
            ),
            claimedSeatCount > 0 ? null : linkedSponsor?.sponsorId,
          ),
        },
      });
      return;
    }

    if (linkedSponsorId) {
      const es = await tx.eventSponsor.findFirst({
        where: { id: linkedSponsorId, eventId },
        select: { id: true, sponsorId: true },
      });
      if (es) {
        await tx.eventSponsor.delete({ where: { id: es.id } });
        const other = await tx.eventSponsor.count({
          where: { sponsorId: es.sponsorId },
        });
        if (other === 0) {
          try {
            await tx.sponsor.delete({ where: { id: es.sponsorId } });
          } catch (error) {
            if (isPrismaSerializationConflict(error)) throw error;
            // Sponsor may be referenced elsewhere; ignore cleanup failure.
          }
        }
      }
    }
    await tx.affiliateOrganization.delete({ where: { id: org.id } });
  });
}
