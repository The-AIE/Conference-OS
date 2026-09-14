/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1983: server-only read of recent public event identities for the header.
 * Kept for event names during soft navigation, not automatic archive links.
 * Kept apart from `public-header-nav.ts` so the client shell never pulls
 * Prisma into the browser bundle.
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
    status: { in: ['PUBLISHED', 'COMPLETED'] },
    eventType: 'CONFERENCE',
    endDate: { lt: now },
    OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
    ...(featuredEventId ? { id: { not: featuredEventId } } : {}),
  };
}

export async function loadPastEventsNav(
  featuredEventId: string | null,
  now: Date = new Date()
): Promise<Array<{ slug: string; name: string }>> {
  try {
    return await prisma.event.findMany({
      where: pastEventsNavWhere(now, featuredEventId),
      select: { slug: true, name: true },
      orderBy: [{ endDate: 'desc' }, { id: 'desc' }],
      take: PAST_EVENTS_NAV_LIMIT,
    });
  } catch {
    // A failed read drops fallback identities; it must never fail the page.
    return [];
  }
}
