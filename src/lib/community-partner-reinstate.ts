/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Restore a retained affiliate as a community partner so Add Partner can reuse
 * the same event and name, including claimed seats left on a hidden sponsor.
 */

import type { Prisma } from '@prisma/client';
import {
  encodeCommunityPartnerNotes,
  parseCommunityPartnerNotes,
} from '@/lib/community-partners-core';

export async function reinstateCommunityPartner(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    org: { id: string; notes: string | null };
    tierId: string;
    name: string;
    contactName: string;
    contactEmail: string;
    quota: number;
    notes: string | null | undefined;
    logoUrl: string | null;
    website: string | null;
  },
): Promise<{ id: string }> {
  const sponsors = await tx.eventSponsor.findMany({
    where: { eventId: input.eventId },
    select: { id: true, sponsorId: true, notes: true },
  });
  const retained = sponsors.find(
    (sponsor) => parseCommunityPartnerNotes(sponsor.notes).affiliateOrgId === input.org.id,
  );
  let eventSponsorId = retained?.id ?? null;
  if (retained) {
    await tx.sponsor.update({
      where: { id: retained.sponsorId },
      data: {
        companyName: input.name,
        website: input.website,
        logoUrl: input.logoUrl,
        contactName: input.contactName,
        contactEmail: input.contactEmail,
      },
    });
    await tx.eventSponsor.update({
      where: { id: retained.id },
      data: {
        tierId: input.tierId,
        logoUrl: input.logoUrl,
        paid: true,
        pipelineStage: null,
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: input.org.id,
          eventSponsorId: retained.id,
          freeText: input.notes,
        }),
      },
    });
  } else {
    const sponsor = await tx.sponsor.create({
      data: {
        companyName: input.name,
        website: input.website,
        logoUrl: input.logoUrl,
        contactName: input.contactName,
        contactEmail: input.contactEmail,
      },
    });
    const eventSponsor = await tx.eventSponsor.create({
      data: {
        eventId: input.eventId,
        sponsorId: sponsor.id,
        tierId: input.tierId,
        logoUrl: input.logoUrl,
        paid: true,
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: input.org.id,
          freeText: input.notes,
        }),
      },
    });
    eventSponsorId = eventSponsor.id;
    await tx.eventSponsor.update({
      where: { id: eventSponsor.id },
      data: {
        notes: encodeCommunityPartnerNotes({
          affiliateOrgId: input.org.id,
          eventSponsorId: eventSponsor.id,
          freeText: input.notes,
        }),
      },
    });
  }

  await tx.affiliateOrganization.update({
    where: { id: input.org.id },
    data: {
      contactName: input.contactName,
      contactEmail: input.contactEmail,
      quota: input.quota,
      notes: encodeCommunityPartnerNotes({
        affiliateOrgId: input.org.id,
        eventSponsorId,
        freeText: input.notes,
      }),
    },
  });
  return { id: input.org.id };
}
