/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep claimed community-partner registrations on the affiliate budget when a
 * linked sponsor is removed and its pass rows cascade away. Claimed attendees
 * who never applied for a scholarship stay off scholarship read surfaces.
 */

import { prisma } from '@/lib/db';
import {
  isRetiredCommunityPartner,
  isRetiredPartnerTombstoneEmail,
  parseCommunityPartnerNotes,
  retiredPartnerTombstoneEmail,
  RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX,
} from '@/lib/community-partners-core';
import { sponsorshipPublicError } from '@/lib/services/sponsorship-public-errors';

type RetirementClient = {
  sponsorCompTicket: {
    findMany: typeof prisma.sponsorCompTicket.findMany;
  };
  scholarshipApplication: {
    findFirst: typeof prisma.scholarshipApplication.findFirst;
    update: typeof prisma.scholarshipApplication.update;
  };
  registration: {
    findFirst: typeof prisma.registration.findFirst;
  };
  affiliateOrganization: {
    findMany: typeof prisma.affiliateOrganization.findMany;
    findFirst: typeof prisma.affiliateOrganization.findFirst;
    update: typeof prisma.affiliateOrganization.update;
  };
  eventSponsor: {
    findFirst: typeof prisma.eventSponsor.findFirst;
    update: typeof prisma.eventSponsor.update;
    updateMany: typeof prisma.eventSponsor.updateMany;
  };
  sponsor: {
    create: typeof prisma.sponsor.create;
  };
  partnerOnboardingInvite: {
    updateMany: typeof prisma.partnerOnboardingInvite.updateMany;
  };
  boothStaffToken: {
    updateMany: typeof prisma.boothStaffToken.updateMany;
  };
  eventSponsorAddOn: {
    deleteMany: typeof prisma.eventSponsorAddOn.deleteMany;
  };
  boothSpace: {
    updateMany: typeof prisma.boothSpace.updateMany;
  };
  virtualBooth: {
    updateMany: typeof prisma.virtualBooth.updateMany;
  };
};

/** True when this sponsor still names an affiliate that is no longer an active partner. */
export async function isRetiredCommunityPartnerSponsor(
  eventSponsor: { id: string; eventId?: string; notes?: string | null },
  db: Pick<typeof prisma, 'eventSponsor' | 'affiliateOrganization'> = prisma,
): Promise<boolean> {
  const loaded = eventSponsor.eventId
    ? { eventId: eventSponsor.eventId, notes: eventSponsor.notes ?? null }
    : await db.eventSponsor.findUnique({
        where: { id: eventSponsor.id },
        select: { eventId: true, notes: true },
      });
  if (!loaded) return false;
  const affiliateOrgId = parseCommunityPartnerNotes(loaded.notes).affiliateOrgId;
  if (!affiliateOrgId) return false;
  const org = await db.affiliateOrganization.findFirst({
    where: { id: affiliateOrgId, eventId: loaded.eventId },
    select: { notes: true },
  });
  return Boolean(org && isRetiredCommunityPartner(org.notes));
}

/** Hide a partner sponsor without deleting claimed seats that still occupy the budget. */
export async function hidePartnerSponsorKeepingClaimedSeats(
  tx: RetirementClient & {
    sponsorCompTicket: RetirementClient['sponsorCompTicket'] & {
      deleteMany: typeof prisma.sponsorCompTicket.deleteMany;
    };
  },
  eventSponsorId: string,
  eventId: string,
): Promise<void> {
  await tx.sponsorCompTicket.deleteMany({
    where: { eventSponsorId, eventId, status: { not: 'CLAIMED' } },
  });
  const tombstone = await tx.sponsor.create({
    data: {
      companyName: 'Retired partner',
      contactName: 'Retired partner',
      contactEmail: retiredPartnerTombstoneEmail(eventSponsorId),
      clerkUserId: null,
    },
  });
  await tx.eventSponsor.updateMany({
    where: { id: eventSponsorId, eventId },
    data: {
      sponsorId: tombstone.id,
      paid: false,
      pipelineStage: 'PROSPECT',
      logoUrl: null,
      boothNumber: null,
      boothLocation: null,
    },
  });
  const revokedAt = new Date();
  await tx.partnerOnboardingInvite.updateMany({
    where: { eventSponsorId, status: { in: ['PENDING', 'REDEEMED'] } },
    data: { status: 'REVOKED', revokedAt },
  });
  await tx.boothStaffToken.updateMany({
    where: { eventSponsorId, revokedAt: null },
    data: { revokedAt },
  });
  await tx.eventSponsorAddOn.deleteMany({
    where: { eventSponsorId },
  });
  await tx.boothSpace.updateMany({
    where: { eventSponsorId, eventId, status: { in: ['HELD', 'ASSIGNED'] } },
    data: { status: 'AVAILABLE', eventSponsorId: null, heldUntil: null },
  });
  await tx.virtualBooth.updateMany({
    where: { eventSponsorId },
    data: { isPublished: false },
  });
}

export async function preserveClaimedPartnerRegistrations(
  tx: RetirementClient,
  eventId: string,
  eventSponsorId: string,
  affiliateOrganizationId: string,
): Promise<number> {
  const seats = await tx.sponsorCompTicket.findMany({
    where: {
      eventSponsorId,
      status: 'CLAIMED',
      claimedByRegistrationId: { not: null },
    },
    select: { claimedByRegistrationId: true },
  });
  const org = await tx.affiliateOrganization.findFirst({
    where: { id: affiliateOrganizationId, eventId },
    select: { id: true, notes: true },
  });
  if (!org) return 0;

  let preserved = 0;
  for (const seat of seats) {
    const registrationId = seat.claimedByRegistrationId;
    if (!registrationId) continue;
    const existing = await tx.scholarshipApplication.findFirst({
      where: { registrationId },
      select: { id: true, affiliateOrganizationId: true },
    });
    if (existing) {
      if (!existing.affiliateOrganizationId) {
        await tx.scholarshipApplication.update({
          where: { id: existing.id },
          data: { affiliateOrganizationId },
        });
      }
      preserved += 1;
      continue;
    }
    const registration = await tx.registration.findFirst({
      where: { id: registrationId, eventId },
      select: { status: true },
    });
    if (!registration || registration.status === 'CANCELLED') continue;
    preserved += 1;
  }
  return preserved;
}

export async function preserveClaimedRegistrationsForSponsor(
  tx: RetirementClient,
  eventId: string,
  eventSponsorId: string,
): Promise<void> {
  const orgs = await tx.affiliateOrganization.findMany({
    where: { eventId },
    select: { id: true, notes: true },
  });
  for (const org of orgs) {
    const orgMeta = parseCommunityPartnerNotes(org.notes);
    if (orgMeta.eventSponsorId !== eventSponsorId) continue;
    await preserveClaimedPartnerRegistrations(
      tx,
      eventId,
      eventSponsorId,
      org.id,
    );
  }
}

export function visibleEventSponsorWhere() {
  return {
    sponsor: { NOT: { contactEmail: { endsWith: RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX } } },
  };
}

export function visibleTierCapacityWhere(eventId: string, tierId: string) {
  return {
    eventId,
    tierId,
    ...visibleEventSponsorWhere(),
  };
}

export async function releaseRetiredTierTombstones(
  tx: {
    eventSponsor: {
      findMany: typeof prisma.eventSponsor.findMany;
      updateMany: typeof prisma.eventSponsor.updateMany;
    };
    sponsorTier: { findFirst: typeof prisma.sponsorTier.findFirst };
  },
  eventId: string,
  tierId: string,
): Promise<void> {
  const rows = await tx.eventSponsor.findMany({
    where: { tierId },
    select: { id: true, eventId: true, sponsor: { select: { contactEmail: true } } },
  });
  const blocking = rows.filter(
    (row) => row.eventId !== eventId || !isRetiredPartnerTombstoneEmail(row.sponsor.contactEmail),
  );
  if (blocking.length > 0) throw sponsorshipPublicError.tierAssigned(blocking.length);
  if (rows.length === 0) return;
  const replacement = await tx.sponsorTier.findFirst({
    where: { eventId, id: { not: tierId } },
    orderBy: { displayOrder: 'asc' },
    select: { id: true },
  });
  if (!replacement) throw sponsorshipPublicError.tierAssigned(rows.length);
  const moved = await tx.eventSponsor.updateMany({
    where: {
      id: { in: rows.map((row) => row.id) },
      eventId,
      tierId,
      sponsor: { contactEmail: { endsWith: RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX } },
    },
    data: { tierId: replacement.id },
  });
  if (moved.count !== rows.length) throw sponsorshipPublicError.tierAssigned(rows.length);
}
