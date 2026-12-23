/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep a community partner's sponsor-side primary contact in step with the
 * partner-side primary. Portal invites are authorized against the Sponsor
 * record (embedded contact plus sponsor contacts), while the Community
 * Partners contact panel edits the AffiliateOrganization's contacts. Without
 * this mirror the two drift apart and "Invite to portal" is refused or
 * targets a stale address.
 */

import { prisma } from '@/lib/db';
import { parseCommunityPartnerNotes } from '@/lib/community-partners-core';
import {
  ALL_CONTACTS_INCLUDE,
  ensurePrimaryFromEmbedded,
  normalizeContactEmail,
  primaryFromPartner,
  revokeSponsorContactInvites,
} from '@/lib/org-partner-contacts';

export async function mirrorCommunityPartnerPrimaryToSponsor(
  eventId: string,
  partnerId: string,
): Promise<void> {
  const org = await prisma.affiliateOrganization.findFirst({
    where: { id: partnerId, eventId },
    include: ALL_CONTACTS_INCLUDE,
  });
  if (!org) return;
  const meta = parseCommunityPartnerNotes(org.notes);
  if (!meta.isCommunityPartner || !meta.eventSponsorId) return;

  const eventSponsor = await prisma.eventSponsor.findFirst({
    where: { id: meta.eventSponsorId, eventId },
    include: { sponsor: { include: ALL_CONTACTS_INCLUDE } },
  });
  if (!eventSponsor) return;

  const primary = primaryFromPartner(org);
  const email = primary.email?.trim();
  if (!email) return;
  const name = primary.name?.trim() || org.name;
  const sponsorId = eventSponsor.sponsorId;

  await prisma.$transaction(async (tx) => {
    if (
      normalizeContactEmail(eventSponsor.sponsor.contactEmail) !==
      normalizeContactEmail(email)
    ) {
      await revokeSponsorContactInvites(
        tx,
        sponsorId,
        eventSponsor.sponsor.contactEmail ?? '',
      );
    }
    await tx.sponsor.update({
      where: { id: sponsorId },
      data: { contactName: name, contactEmail: email },
    });
    const sponsorPrimary = await ensurePrimaryFromEmbedded(
      { kind: 'sponsor', id: sponsorId },
      { name, email },
      tx,
    );
    if (
      sponsorPrimary &&
      (sponsorPrimary.name !== name || sponsorPrimary.email !== email)
    ) {
      if (
        normalizeContactEmail(sponsorPrimary.email) !==
        normalizeContactEmail(email)
      ) {
        await revokeSponsorContactInvites(tx, sponsorId, sponsorPrimary.email);
      }
      await tx.orgPartnerContact.update({
        where: { id: sponsorPrimary.id },
        data: { name, email },
      });
    }
  });
}
