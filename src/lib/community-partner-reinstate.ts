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
  isRetiredPartnerTombstoneEmail,
  parseRetiredPartnerSponsorId,
} from '@/lib/community-partners-core';
import {
  ensurePrimaryFromEmbedded,
  normalizeContactEmail,
  revokeSponsorContactInvites,
} from '@/lib/org-partner-contacts';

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
    const storedSponsorId = parseRetiredPartnerSponsorId(input.org.notes);
    const currentSponsor = await tx.sponsor.findUnique({
      where: { id: retained.sponsorId },
      select: { contactEmail: true },
    });
    const originalSponsorId =
      storedSponsorId &&
      (retained.sponsorId !== storedSponsorId ||
        isRetiredPartnerTombstoneEmail(currentSponsor?.contactEmail))
        ? storedSponsorId
        : retained.sponsorId;
    if (isRetiredPartnerTombstoneEmail(currentSponsor?.contactEmail) && !storedSponsorId) {
      throw new Error('Community partner sponsor is missing');
    }
    if (retained.sponsorId !== originalSponsorId) {
      const original = await tx.sponsor.findUnique({
        where: { id: originalSponsorId },
        select: { contactEmail: true, clerkUserId: true },
      });
      if (!original || isRetiredPartnerTombstoneEmail(original.contactEmail)) {
        throw new Error('Community partner sponsor is missing');
      }
      const alreadyAttached = await tx.eventSponsor.findFirst({
        where: {
          eventId: input.eventId,
          sponsorId: originalSponsorId,
          id: { not: retained.id },
        },
        select: { id: true },
      });
      if (alreadyAttached) {
        throw new Error('That sponsor is already on this event.');
      }
      const sharedElsewhere = await tx.eventSponsor.count({
        where: { sponsorId: originalSponsorId, eventId: { not: input.eventId } },
      });
      if (sharedElsewhere > 0) {
        const copiedClerkUserId =
          original.clerkUserId &&
          normalizeContactEmail(original.contactEmail) === normalizeContactEmail(input.contactEmail) &&
          (await primaryContactOwnsBinding(tx, originalSponsorId, original.clerkUserId, input.contactEmail))
            ? original.clerkUserId
            : null;
        const replacement = await tx.sponsor.create({
          data: {
            companyName: input.name,
            website: input.website,
            logoUrl: input.logoUrl,
            contactName: input.contactName,
            contactEmail: input.contactEmail,
            clerkUserId: copiedClerkUserId,
          },
        });
        await tx.eventSponsor.update({
          where: { id: retained.id },
          data: { sponsorId: replacement.id },
        });
        if (copiedClerkUserId) {
          await recordCopiedBinding(tx, replacement.id, retained.id, input.contactEmail, copiedClerkUserId);
        }
        retained.sponsorId = replacement.id;
      } else {
        await tx.eventSponsor.update({
          where: { id: retained.id },
          data: { sponsorId: originalSponsorId },
        });
        retained.sponsorId = originalSponsorId;
      }
    }
    const sponsor = await tx.sponsor.findUnique({
      where: { id: retained.sponsorId },
      select: { contactEmail: true },
    });
    if (
      sponsor &&
      normalizeContactEmail(sponsor.contactEmail) !== normalizeContactEmail(input.contactEmail)
    ) {
      await revokeSponsorContactInvites(tx, retained.sponsorId, sponsor.contactEmail ?? '');
    }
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
    await tx.virtualBooth.updateMany({
      where: { eventSponsorId: retained.id },
      data: { isPublished: false },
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
    const retainedSponsorId = parseRetiredPartnerSponsorId(input.org.notes);
    const retainedSponsor = retainedSponsorId
      ? await tx.sponsor.findUnique({
          where: { id: retainedSponsorId },
          select: { id: true, contactEmail: true, clerkUserId: true },
        })
      : null;
    if (retainedSponsor && isRetiredPartnerTombstoneEmail(retainedSponsor.contactEmail)) {
      throw new Error('Community partner sponsor is missing');
    }
    const alreadyOnEvent = retainedSponsor
      ? await tx.eventSponsor.findFirst({
          where: { eventId: input.eventId, sponsorId: retainedSponsor.id },
          select: { id: true },
        })
      : null;
    if (alreadyOnEvent) {
      throw new Error('That sponsor is already on this event.');
    }
    const sharedElsewhere = retainedSponsor
      ? await tx.eventSponsor.count({
          where: { sponsorId: retainedSponsor.id, eventId: { not: input.eventId } },
        })
      : 0;
    if (
      retainedSponsor &&
      sharedElsewhere === 0 &&
      normalizeContactEmail(retainedSponsor.contactEmail) !== normalizeContactEmail(input.contactEmail)
    ) {
      await revokeSponsorContactInvites(tx, retainedSponsor.id, retainedSponsor.contactEmail ?? '');
    }
    const copiedClerkUserId =
      retainedSponsor?.clerkUserId &&
      sharedElsewhere > 0 &&
      normalizeContactEmail(retainedSponsor.contactEmail) === normalizeContactEmail(input.contactEmail) &&
      (await primaryContactOwnsBinding(tx, retainedSponsor.id, retainedSponsor.clerkUserId, input.contactEmail))
        ? retainedSponsor.clerkUserId
        : null;
    const sponsor = retainedSponsor && sharedElsewhere === 0
      ? await tx.sponsor.update({
          where: { id: retainedSponsor.id },
          data: {
            companyName: input.name,
            website: input.website,
            logoUrl: input.logoUrl,
            contactName: input.contactName,
            contactEmail: input.contactEmail,
          },
        })
      : await tx.sponsor.create({
          data: {
            companyName: input.name,
            website: input.website,
            logoUrl: input.logoUrl,
            contactName: input.contactName,
            contactEmail: input.contactEmail,
            clerkUserId: copiedClerkUserId,
          },
        });
    const existingForSponsor = await tx.eventSponsor.findFirst({
      where: { eventId: input.eventId, sponsorId: sponsor.id },
      select: { id: true, notes: true },
    });
    if (existingForSponsor) {
      throw new Error('That sponsor is already on this event.');
    } else {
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
    if (copiedClerkUserId) {
      await recordCopiedBinding(tx, sponsor.id, eventSponsor.id, input.contactEmail, copiedClerkUserId);
    }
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
  await syncPrimaryContact(tx, { kind: 'partner', id: input.org.id }, input);
  if (retained) {
    await syncPrimaryContact(tx, { kind: 'sponsor', id: retained.sponsorId }, input);
  } else if (eventSponsorId) {
    const created = await tx.eventSponsor.findUnique({
      where: { id: eventSponsorId },
      select: { sponsorId: true },
    });
    if (created) {
      await syncPrimaryContact(
        tx,
        { kind: 'sponsor', id: created.sponsorId },
        input,
      );
    }
  }
  return { id: input.org.id };
}

async function recordCopiedBinding(
  tx: Prisma.TransactionClient,
  sponsorId: string,
  eventSponsorId: string | null,
  email: string,
  clerkUserId: string,
) {
  await tx.partnerOnboardingInvite.create({
    data: {
      sponsorId,
      eventSponsorId,
      email: normalizeContactEmail(email) ?? email,
      clerkKind: 'INVITATION',
      clerkUserId,
      status: 'REDEEMED',
      wizardStep: 'complete',
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      redeemedAt: new Date(),
      completedAt: new Date(),
      issuedByUserId: clerkUserId,
    },
  });
}

async function primaryContactOwnsBinding(
  tx: Prisma.TransactionClient,
  sponsorId: string,
  clerkUserId: string | null,
  contactEmail: string,
) {
  if (!clerkUserId) return false;
  const grants = await tx.partnerOnboardingInvite.findMany({
    where: { sponsorId, clerkUserId },
    select: { email: true },
  });
  if (grants.length === 0) return true;
  return grants.every((grant) => normalizeContactEmail(grant.email) === normalizeContactEmail(contactEmail));
}

async function syncPrimaryContact(
  tx: Prisma.TransactionClient,
  parent: { kind: 'partner' | 'sponsor'; id: string },
  input: { contactName: string; contactEmail: string },
) {
  const primary = await ensurePrimaryFromEmbedded(
    parent,
    { name: input.contactName, email: input.contactEmail },
    tx,
  );
  if (!primary) return;
  if (primary.name === input.contactName && primary.email === input.contactEmail) return;
  if (
    parent.kind === 'sponsor' &&
    normalizeContactEmail(primary.email) !== normalizeContactEmail(input.contactEmail)
  ) {
    await revokeSponsorContactInvites(tx, parent.id, primary.email);
  }
  await tx.orgPartnerContact.update({
    where: { id: primary.id },
    data: { name: input.contactName, email: input.contactEmail },
  });
}
