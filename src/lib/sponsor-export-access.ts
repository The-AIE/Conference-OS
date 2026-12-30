/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import type { IdentityActor } from '@/lib/identity/types';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import type { SponsorAccess } from '@/lib/sponsor-access';

// Recheck the exact portal grant after entering the transaction. Hold the
// sponsorship, demo flag and granting rows through the audit commit.
export async function lockSponsorExportAccess(tx: Prisma.TransactionClient, id: string, user: IdentityActor, grant?: SponsorAccess) {
  const [scope] = await tx.$queryRaw<SponsorAccess[]>`
    SELECT s.id, s."eventId", s."sponsorId"
    FROM "EventSponsor" s JOIN "Event" e ON e.id = s."eventId"
    WHERE s.id = ${id} AND e."demoMode" = false FOR SHARE OF s, e`;
  if (!scope || user.role === 'admin') return scope;
  if (!grant || grant.eventId !== scope.eventId || grant.sponsorId !== scope.sponsorId) return null;
  const members = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "EventSponsorRep" WHERE "eventSponsorId" = ${id}
      AND "clerkUserId" = ${user.id} AND "isSponsorAdmin" AND "removedAt" IS NULL FOR SHARE`;
  if (members.length) return scope;
  if (!user.email) return null;
  // FOR UPDATE also prevents insertion of a first contact (which would
  // replace the legacy embedded email as the authoritative contact list).
  const [sponsor] = await tx.$queryRaw<{ contactEmail: string }[]>`
    SELECT "contactEmail" FROM "Sponsor" WHERE id = ${scope.sponsorId}
      AND "clerkUserId" = ${user.id} FOR UPDATE`;
  if (!sponsor) return null;
  const contacts = await tx.$queryRaw<{ email: string }[]>`
    SELECT email FROM "OrgPartnerContact" WHERE "sponsorId" = ${scope.sponsorId} FOR SHARE`;
  return emailIsOnSponsorRecord(user.email, sponsor, contacts) ? scope : null;
}
