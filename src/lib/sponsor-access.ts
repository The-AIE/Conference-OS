/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { normalizeEmailAddress } from '@/lib/identity/verified-emails';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';

export type SponsorAccess = { id: string; eventId: string; sponsorId: string };

export const activeSponsorAdmin = { isSponsorAdmin: true, removedAt: null } as const;

/**
 * A member administers only the sponsorship in their grant. Legacy company
 * access independently requires both account binding and a current contact.
 * Return one key per sponsorship, even when both paths apply. Never cache
 * across requests: each server action must resolve the current grants again.
 */
export async function sponsorAccessForUser(
  clerkUserId: string,
  email?: string | null,
  scope: { eventId?: string; id?: string; primaryContactOnly?: boolean } = {},
): Promise<SponsorAccess[]> {
  if (!clerkUserId) return [];
  const { primaryContactOnly, ...target } = scope;
  const membership = { ...activeSponsorAdmin, clerkUserId };
  const rows = await prisma.eventSponsor.findMany({
    where: {
      ...target,
      OR: [
        { reps: { some: membership } },
        ...(email ? [{ sponsor: { clerkUserId } }] : []),
      ],
    },
    select: {
      id: true, eventId: true, sponsorId: true,
      reps: { where: membership, select: { id: true } },
      sponsor: { select: {
        clerkUserId: true, contactEmail: true, contacts: { select: { email: true, isPrimary: true } },
      } },
    },
    orderBy: { id: 'asc' },
  });
  return rows.filter(({ reps, sponsor }) => {
    if (primaryContactOnly) {
      const primary = sponsor.contacts.length
        ? sponsor.contacts.find(contact => contact.isPrimary)?.email
        : sponsor.contactEmail;
      if (!email || normalizeEmailAddress(primary) !== normalizeEmailAddress(email)) return false;
    }
    return reps.length > 0 ||
      (email && sponsor.clerkUserId === clerkUserId && emailIsOnSponsorRecord(email, sponsor, sponsor.contacts));
  }).map(({ id, eventId, sponsorId }) => ({ id, eventId, sponsorId }));
}
