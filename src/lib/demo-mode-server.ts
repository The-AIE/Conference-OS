/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Demo Mode — server-only query functions (issue #236).
 *
 * These functions touch Prisma and must never be imported from a client
 * component. The pure types, constants, projection, and validation live in
 * `./demo-mode` (client-safe, no Prisma import).
 */

import { prisma } from '@/lib/db';

/**
 * Returns only events with `demoMode = true`. Used by the `/?demo` discovery
 * page — never lists non-demo events.
 */
export async function getDemoEnabledEvents(): Promise<{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  startDate: Date;
  endDate: Date;
}[]> {
  return prisma.event.findMany({
    where: {
      demoMode: true,
      status: { in: ['PUBLISHED', 'COMING_SOON'] },
    },
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      startDate: true,
      endDate: true,
    },
    orderBy: { startDate: 'asc' },
  });
}

/**
 * Checks whether a specific event has Demo Mode enabled.
 * Used by event pages to decide whether to show the role selector.
 */
export async function isEventDemoEnabled(eventSlug: string): Promise<boolean> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { demoMode: true },
  });
  return event?.demoMode ?? false;
}
