/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from '@/lib/db';
import { isRetiredCommunityPartnerSponsor } from '@/lib/community-partner-retirement';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { Prisma } from '@prisma/client';

export type PortalSponsorActor = {
  sponsorId: string;
  clerkUserId: string;
  email: string;
};

type ActorDb = {
  sponsor: {
    findUnique: typeof prisma.sponsor.findUnique;
  };
};

/** True when this Clerk account is still the bound contact on the sponsor. */
export async function portalActorStillBound(
  db: ActorDb,
  actor: PortalSponsorActor,
): Promise<boolean> {
  const sponsor = await db.sponsor.findUnique({
    where: { id: actor.sponsorId },
    select: { clerkUserId: true, contactEmail: true, contacts: { select: { email: true } } },
  });
  return Boolean(
    sponsor &&
      sponsor.clerkUserId === actor.clerkUserId &&
      emailIsOnSponsorRecord(actor.email, sponsor, sponsor.contacts),
  );
}

export async function assertPortalBoothWrite(
  tx: Prisma.TransactionClient,
  es: { id: string; eventId: string; sponsorId: string; notes: string | null },
  authorized?: string | PortalSponsorActor,
) {
  const authorizedSponsorId = typeof authorized === 'string' ? authorized : authorized?.sponsorId;
  if (!authorizedSponsorId) return;
  // Hold the sponsorship row until this writer commits, then re-read it. A
  // retirement that commits after an earlier check cannot slip in before the write.
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "EventSponsor" WHERE "id" = ${es.id} AND "eventId" = ${es.eventId} FOR UPDATE`);
  const current = await tx.eventSponsor.findFirst({
    where: { id: es.id, eventId: es.eventId },
    select: { id: true, eventId: true, sponsorId: true, notes: true },
  });
  if (!current || current.sponsorId !== authorizedSponsorId) {
    throw new Error('Sponsorship not found for this event.');
  }
  if (authorized && typeof authorized !== 'string' && !(await portalActorStillBound(tx, authorized))) {
    throw new Error('Sponsorship not found for this event.');
  }
  if (await isRetiredCommunityPartnerSponsor({ id: current.id, eventId: current.eventId, notes: current.notes }, tx)) {
    throw new Error('Sponsorship not found for this event.');
  }
}

export async function recheckPortalSponsorWrite(
  tx: Prisma.TransactionClient,
  eventId: string,
  eventSponsorId: string,
  portal?: string | PortalSponsorActor,
) {
  if (!portal) return;
  const es = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { id: true, eventId: true, sponsorId: true, notes: true },
  });
  if (!es) throw new Error('Sponsorship not found for this event.');
  await assertPortalBoothWrite(tx, es, portal);
}

/** Sponsor bound to this account on one event, or null when the event has no match. */
export async function sponsorForEventUser(
  eventId: string,
  clerkUserId: string,
  email?: string | null,
) {
  if (!clerkUserId || !email) return null;
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId, sponsor: { clerkUserId } },
    select: {
      sponsor: {
        select: {
          id: true,
          clerkUserId: true,
          companyName: true,
          contactName: true,
          contactEmail: true,
          contacts: true,
        },
      },
    },
  });
  const match = rows.find((row) => emailIsOnSponsorRecord(email, row.sponsor, row.sponsor.contacts));
  return match?.sponsor ?? null;
}
