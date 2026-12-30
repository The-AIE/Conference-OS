/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import type { IdentityActor } from '@/lib/identity/types';
import type { SponsorAccess } from '@/lib/sponsor-access';
import { lockSponsorExportAccess } from '@/lib/sponsor-export-access';
import { loadSponsorEntitlements, sponsorAttendeeReportAllowed } from '@/lib/sponsor-entitlements';

/** The portal calls this only after its own sponsorship check. */
export async function sponsorReportAvailable(db: Prisma.TransactionClient, scope: SponsorAccess) {
  const resolved = await loadSponsorEntitlements(db, { eventId: scope.eventId, eventSponsorId: scope.id });
  return resolved !== null && sponsorAttendeeReportAllowed(resolved) === true;
}

/** Call after taking the event consent lock. Keep the grants stable through audit commit. */
export async function lockSponsorReportAccess(
  tx: Prisma.TransactionClient, user: IdentityActor, requested: SponsorAccess,
) {
  const { id, eventId } = requested;
  // Lock FK parents against new purchases and new sources, including denial
  // exceptions. Hold existing rows against payment or decision changes too.
  const deals = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "EventSponsor" WHERE id = ${id} AND "eventId" = ${eventId}
      AND "sponsorId" = ${requested.sponsorId} FOR UPDATE`;
  if (!deals.length) return false;
  const scope = await lockSponsorExportAccess(tx, id, user, requested);
  if (!scope || scope.eventId !== eventId || scope.sponsorId !== requested.sponsorId) return false;
  const policy = await tx.$queryRaw<{ eventId: string }[]>`
    SELECT "eventId" FROM "SponsorEntitlementPolicy"
      WHERE "eventId" = ${eventId} AND "reportsConfigured" FOR UPDATE`;
  if (!policy.length) return false;
  await tx.$queryRaw`
    SELECT id FROM "EventSponsorAddOn" WHERE "eventSponsorId" = ${id} ORDER BY id FOR SHARE`;
  await tx.$queryRaw`
    SELECT id FROM "SponsorEntitlementSource" WHERE "eventId" = ${eventId} ORDER BY id FOR SHARE`;
  return sponsorReportAvailable(tx, scope);
}
