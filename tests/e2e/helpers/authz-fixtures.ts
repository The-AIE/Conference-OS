/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

export async function disconnectAuthzPrisma(): Promise<void> {
  await authzPrisma.$disconnect();
}
