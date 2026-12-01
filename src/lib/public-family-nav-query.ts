/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/**
 * Load parent-site and featured-event navigation on the server. Keep Prisma out of the client-safe
 * helpers in public-header-nav.ts.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

/** Bound the identity seed to the newest few public conferences. */
export const PAST_EVENTS_NAV_LIMIT = 6;

/**
 * Public conferences that have ended, excluding the featured event. The
 * visibility predicate is the one `src/lib/homepage-data.ts` uses: a null
 * visibility predates the gate and stays public.
 */
export function pastEventsNavWhere(
  now: Date,
  featuredEventId: string | null
): Prisma.EventWhereInput {
  return {
    AND: [publicEventListingWhere(), {
      status: { in: ['PUBLISHED', 'COMPLETED'] },
      eventType: 'CONFERENCE',
      endDate: { lt: now },
      ...(featuredEventId ? { id: { not: featuredEventId } } : {}),
    }],
  };
}

export async function loadPastEventsNav(
  featuredEventId: string | null,
  now: Date = new Date()
): Promise<Array<{ slug: string; name: string; logoUrl?: string | null }>> {
  try {
    return await prisma.event.findMany({
      where: pastEventsNavWhere(now, featuredEventId),
      select: { slug: true, name: true, logoUrl: true },
      orderBy: [{ endDate: 'desc' }, { id: 'desc' }],
      take: PAST_EVENTS_NAV_LIMIT,
    });
  } catch {
    // A failed read drops fallback identities; it must never fail the page.
    return [];
  }
}
