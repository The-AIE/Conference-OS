/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep an onboarding invite tied to the event sponsorship that authorized it.
 * A delayed insert or redemption must not bind a sponsor after that event has
 * detached, and a provenance-only row must not count as a delivered invite.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isRetiredCommunityPartnerSponsor } from '@/lib/community-partner-retirement';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { withSerializableRetry } from '@/lib/prisma-retry';

type AttachmentDb = Pick<typeof prisma, 'eventSponsor' | 'affiliateOrganization'>;

export async function inviteAttachmentActive(
  db: AttachmentDb,
  eventSponsorId: string | null,
  sponsorId: string,
): Promise<boolean> {
  if (!eventSponsorId) return false;
  const eventSponsor = await db.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { id: true, eventId: true, sponsorId: true, notes: true },
  });
  if (!eventSponsor || eventSponsor.sponsorId !== sponsorId) return false;
  return !(await isRetiredCommunityPartnerSponsor(eventSponsor, db));
}

export function deliveredInviteWhere(email: string, since: Date) {
  return {
    email,
    createdAt: { gte: since },
    NOT: {
      status: 'REDEEMED' as const,
      completedAt: { not: null },
      clerkInvitationId: null,
      clerkSignInTokenId: null,
    },
  };
}

export async function createAttachedInvite(data: {
  sponsorId: string;
  eventSponsorId: string;
  email: string;
  clerkKind: 'INVITATION' | 'SIGN_IN_TOKEN';
  expiresAt: Date;
  issuedByUserId: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "EventSponsor" WHERE "id" = ${data.eventSponsorId} FOR UPDATE`);
    if (!(await inviteAttachmentActive(tx, data.eventSponsorId, data.sponsorId))) {
      throw new Error('Sponsorship not found for this event.');
    }
    return tx.partnerOnboardingInvite.create({
      data: {
        sponsorId: data.sponsorId,
        eventSponsorId: data.eventSponsorId,
        email: data.email,
        clerkKind: data.clerkKind,
        expiresAt: data.expiresAt,
        issuedByUserId: data.issuedByUserId,
      },
    });
  });
}

export async function redeemAttachedInvite(
  invite: { id: string; sponsorId: string; email: string },
  clerkUserId: string,
) {
  return withSerializableRetry(async (tx) => {
    const current = await tx.partnerOnboardingInvite.findUnique({
      where: { id: invite.id },
      include: { sponsor: { include: { contacts: true } } },
    });
    const now = new Date();
    if (
      !current ||
      current.revokedAt ||
      current.completedAt ||
      current.wizardStep === 'complete' ||
      !(current.expiresAt > now) ||
      current.sponsorId !== invite.sponsorId ||
      current.email !== invite.email ||
      !emailIsOnSponsorRecord(current.email, current.sponsor, current.sponsor.contacts) ||
      !(await inviteAttachmentActive(tx, current.eventSponsorId, current.sponsorId))
    ) {
      return false;
    }
    if (current.status === 'REDEEMED') {
      return current.clerkUserId === clerkUserId && current.sponsor.clerkUserId === clerkUserId
        ? ('resumed' as const)
        : false;
    }
    if (current.status !== 'PENDING') return false;
    const bound = await tx.sponsor.updateMany({
      where: { id: current.sponsorId, OR: [{ clerkUserId: null }, { clerkUserId }] },
      data: { clerkUserId },
    });
    if (bound.count !== 1) throw new Error('Sponsor binding unavailable');
    await tx.partnerOnboardingInvite.update({
      where: { id: current.id },
      data: { status: 'REDEEMED', redeemedAt: now, clerkUserId },
    });
    return true;
  });
}
