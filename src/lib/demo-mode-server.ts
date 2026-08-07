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
import { scoreDemoEventSponsorCompleteness } from '@/lib/demo-mode';

export { scoreDemoEventSponsorCompleteness };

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

/**
 * Pick the representative EventSponsor for a demo event's sponsor-role home
 * (#1116). Prefers an upcoming event's most complete sponsorship row.
 * When `eventSlug` is provided, scopes to that event (must be demoMode).
 * When omitted, chooses across all demoMode events with a future/recent end.
 */
export async function resolveRepresentativeDemoEventSponsor(
  eventSlug?: string | null
): Promise<{
  eventSponsorId: string;
  eventSlug: string;
  companyName: string;
} | null> {
  const now = new Date();
  const eventWhere = eventSlug
    ? { slug: eventSlug, demoMode: true as const }
    : {
        demoMode: true as const,
        status: { in: ['PUBLISHED', 'COMING_SOON'] as ('PUBLISHED' | 'COMING_SOON')[] },
      };

  const events = await prisma.event.findMany({
    where: eventWhere,
    select: {
      id: true,
      slug: true,
      startDate: true,
      endDate: true,
      sponsors: {
        select: {
          id: true,
          paid: true,
          boothNumber: true,
          sponsor: { select: { companyName: true } },
          tier: { select: { name: true, displayOrder: true } },
          _count: { select: { benefitStatuses: true } },
        },
      },
    },
  });

  let best: {
    eventSponsorId: string;
    eventSlug: string;
    companyName: string;
    score: number;
  } | null = null;

  for (const event of events) {
    for (const es of event.sponsors) {
      const score = scoreDemoEventSponsorCompleteness({
        paid: es.paid === true,
        boothNumber: es.boothNumber,
        benefitStatusCount: es._count.benefitStatuses,
        tierDisplayOrder: es.tier?.displayOrder ?? null,
        tierName: es.tier?.name ?? null,
        eventStartDate: event.startDate,
        eventEndDate: event.endDate,
        now,
      });
      if (!best || score > best.score) {
        best = {
          eventSponsorId: es.id,
          eventSlug: event.slug,
          companyName: es.sponsor.companyName,
          score,
        };
      }
    }
  }

  if (!best) return null;
  return {
    eventSponsorId: best.eventSponsorId,
    eventSlug: best.eventSlug,
    companyName: best.companyName,
  };
}

/**
 * True when this EventSponsor belongs to a demoMode event (for demo portal
 * read access). Never use for mutations.
 */
export async function isDemoModeEventSponsor(
  eventSponsorId: string
): Promise<boolean> {
  const row = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { event: { select: { demoMode: true } } },
  });
  return row?.event.demoMode === true;
}
