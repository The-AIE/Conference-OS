/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * DB fixtures for the authz route-guard matrix (#588 / #690).
 *
 * Follows the same Prisma + local-only mutation pattern as
 * `tests/e2e/ticketing-lists.spec.ts`: create an ephemeral event +
 * EventMember rows, tear down in finally. Never touches Production.
 *
 * Cross-event coverage (#690): create a second event so EventMember rows
 * scoped to event A cannot gain privileged access on event B.
 */

import { type EventMemberRole } from '@prisma/client';
import { createPrismaClient } from "@/lib/prisma-factory";

export const authzPrisma = createPrismaClient();

/** Only mutate ephemeral local CI / developer databases. */
export function isLocalDatabaseUrl(databaseUrl: string | undefined): boolean {
  if (!databaseUrl) return false;
  try {
    const host = new URL(databaseUrl).hostname;
    return host === 'localhost' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

export function localDatabaseSkipReason(): string {
  return 'EventMember fixture mutations require DATABASE_URL on localhost/127.0.0.1 (same safety rail as ticketing e2e)';
}

export type AuthzEventFixture = {
  eventId: string;
  slug: string;
  name: string;
};

/**
 * Create a non-demo event for EventMember matrix rows. `demoMode` stays
 * false so requireAdminOrDemoEvent never admits via the demo path.
 *
 * @param unique — disambiguator for slug/name
 * @param label — optional short label (e.g. `a` / `b`) for multi-event fixtures
 */
export async function createAuthzEventFixture(
  unique: string,
  label = 'primary'
): Promise<AuthzEventFixture> {
  const slug = `authz-matrix-${label}-${unique}`.slice(0, 80);
  const event = await authzPrisma.event.create({
    data: {
      name: `Authz matrix ${label} ${unique}`,
      slug,
      startDate: new Date('2027-06-01T14:00:00.000Z'),
      endDate: new Date('2027-06-01T22:00:00.000Z'),
      demoMode: false,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
    },
    select: { id: true, slug: true, name: true },
  });
  return { eventId: event.id, slug: event.slug, name: event.name };
}

export async function upsertEventMember(opts: {
  eventId: string;
  email: string;
  userId: string;
  role: EventMemberRole;
}): Promise<void> {
  const email = opts.email.trim().toLowerCase();
  await authzPrisma.eventMember.upsert({
    where: {
      eventId_email: {
        eventId: opts.eventId,
        email,
      },
    },
    create: {
      eventId: opts.eventId,
      email,
      userId: opts.userId,
      role: opts.role,
      status: 'ACTIVE',
    },
    update: {
      userId: opts.userId,
      role: opts.role,
      status: 'ACTIVE',
    },
  });
}

export type AuthzPartnerInviteFixture = {
  sponsorId: string;
  eventSponsorId: string;
  inviteId: string;
  wizardPath: string;
};

/**
 * Seed a redeemed PartnerOnboardingInvite (#1358) bound to an ephemeral
 * Sponsor + EventSponsor on `eventId`. Local-only, same safety rail as
 * EventMember fixtures. Caller deletes the Sponsor after the Event
 * (EventSponsor restricts Sponsor delete while the event still exists).
 */
export async function createAuthzPartnerOnboardingFixture(opts: {
  eventId: string;
  email: string;
  clerkUserId?: string | null;
  /** Explicit invalid legacy fixture for the fail-closed guard assertion. */
  omitMembership?: boolean;
  label: string;
}): Promise<AuthzPartnerInviteFixture> {
  const email = opts.email.trim().toLowerCase();
  const suffix = `${opts.label}-${Date.now().toString(36)}`;
  return authzPrisma.$transaction(async (tx) => {
    const sponsor = await tx.sponsor.create({
      data: {
        companyName: `Authz Partner ${suffix}`,
        contactName: `Contact ${opts.label}`,
        contactEmail: email,
      },
      select: { id: true },
    });
    const tier = await tx.sponsorTier.create({
      data: {
        eventId: opts.eventId,
        name: `Authz Tier ${suffix}`,
        price: 0,
        logoSize: 'small',
        benefits: [],
      },
      select: { id: true },
    });
    const eventSponsor = await tx.eventSponsor.create({
      data: {
        eventId: opts.eventId,
        sponsorId: sponsor.id,
        tierId: tier.id,
      },
      select: { id: true },
    });
    const now = new Date();
    const created = await tx.partnerOnboardingInvite.create({
      data: {
        sponsorId: sponsor.id,
        eventSponsorId: eventSponsor.id,
        email,
        clerkKind: 'SIGN_IN_TOKEN',
        clerkUserId: opts.clerkUserId ?? null,
        status: 'REDEEMED',
        wizardStep: 'profile',
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        redeemedAt: now,
        issuedByUserId: 'authz-matrix-issuer',
      },
      select: { id: true },
    });
    // Match the persisted scoped grant from claimSponsorMembership for a fresh
    // redemption. Never set the legacy company-wide account binding for this.
    // Playwright's fixture process cannot import the server-only writer.
    if (opts.clerkUserId && !opts.omitMembership) {
      const rep = await tx.eventSponsorRep.create({
        data: {
          eventSponsorId: eventSponsor.id,
          clerkUserId: opts.clerkUserId,
          isSponsorAdmin: true,
          addedByUserId: null,
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          actorId: 'partner-onboarding',
          actorType: 'SYSTEM',
          action: 'sponsor.invitation_granted',
          entityType: 'PartnerOnboardingInvite',
          entityId: created.id,
          diff: {
            repId: rep.id, previous: 'none', removedThrough: 0,
            staffAdded: false, boothOperator: null,
          },
        },
      });
    }
    return {
      sponsorId: sponsor.id,
      eventSponsorId: eventSponsor.id,
      inviteId: created.id,
      wizardPath: `/sponsor/onboarding/${created.id}`,
    };
  });
}

/** Best-effort teardown of fixture event (cascades EventMember). */
export async function destroyAuthzEventFixture(
  eventId: string | undefined
): Promise<void> {
  if (!eventId) return;
  try {
    await authzPrisma.event.delete({ where: { id: eventId } });
  } catch {
    // Already removed or never created.
  }
}

/** Best-effort teardown of Sponsors created for partner-onboarding rows. */
export async function destroyAuthzSponsors(
  sponsorIds: Array<string | undefined>
): Promise<void> {
  for (const id of sponsorIds) {
    if (!id) continue;
    try {
      await authzPrisma.sponsor.delete({ where: { id } });
    } catch {
      // Already removed or never created.
    }
  }
}

/** Receipts are deliberately not FK-cascaded. Remove only these test invites. */
export async function destroyAuthzPartnerInviteReceipts(inviteIds: Array<string | undefined>): Promise<void> {
  const ids = inviteIds.filter((id): id is string => Boolean(id));
  if (!ids.length) return;
  await authzPrisma.auditLog.deleteMany({
    where: {
      actorId: 'partner-onboarding', actorType: 'SYSTEM',
      action: 'sponsor.invitation_granted', entityType: 'PartnerOnboardingInvite',
      entityId: { in: ids },
    },
  });
}

export async function disconnectAuthzPrisma(): Promise<void> {
  await authzPrisma.$disconnect();
}
