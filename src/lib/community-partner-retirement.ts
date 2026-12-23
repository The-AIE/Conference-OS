/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep claimed community-partner registrations on the affiliate budget when a
 * linked sponsor is removed and its pass rows cascade away.
 */

import { prisma } from '@/lib/db';
import { parseCommunityPartnerNotes } from '@/lib/community-partners-core';

type RetirementClient = {
  sponsorCompTicket: {
    findMany: typeof prisma.sponsorCompTicket.findMany;
  };
  scholarshipApplication: {
    findFirst: typeof prisma.scholarshipApplication.findFirst;
    update: typeof prisma.scholarshipApplication.update;
    create: typeof prisma.scholarshipApplication.create;
  };
  registration: {
    findFirst: typeof prisma.registration.findFirst;
  };
  affiliateOrganization: {
    findMany: typeof prisma.affiliateOrganization.findMany;
  };
};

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
    select: { claimedByRegistrationId: true, ticketTypeId: true },
  });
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
      select: {
        firstName: true,
        lastName: true,
        email: true,
        ticketTypeId: true,
        status: true,
      },
    });
    if (!registration || registration.status === 'CANCELLED') continue;
    await tx.scholarshipApplication.create({
      data: {
        eventId,
        firstName: registration.firstName,
        lastName: registration.lastName,
        email: registration.email,
        category: 'NONPROFIT_PARTNER',
        careerSituation: 'Community partner pass',
        whyAttending: 'Claimed community partner pass',
        status: 'APPROVED',
        affiliateOrganizationId,
        approvedTicketTypeId: seat.ticketTypeId ?? registration.ticketTypeId,
        registrationId,
      },
    });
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
