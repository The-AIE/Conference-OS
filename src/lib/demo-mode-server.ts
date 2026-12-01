/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/**
 * Keep Prisma-backed demo queries server-only. Client components must use the pure types,
 * constants, projection, and validation in ./demo-mode instead.
 */

import { isPubliclyListedVisibility } from "@/lib/event-access";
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
      ...publicEventListingWhere(),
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
 * Checks whether a publicly listed event has Demo Mode enabled.
 * Used by event pages to decide whether to show the role selector.
 */
export async function isEventDemoEnabled(eventSlug: string): Promise<boolean> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { demoMode: true, visibility: true },
  });
  return event?.demoMode === true && isPubliclyListedVisibility(event.visibility);
}

/**
 * Choose a representative demo sponsor by preferring upcoming events and complete sponsorship
 * records. Scope to the supplied demo event, or search eligible future/recent demo events when no
 * slug is supplied.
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
    where: { ...eventWhere, ...publicEventListingWhere() },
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
 * True when this EventSponsor belongs to a publicly listed demoMode event (for demo portal
 * read access). Never use for mutations.
 */
export async function isDemoModeEventSponsor(
  eventSponsorId: string
): Promise<boolean> {
  const row = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: { event: { select: { demoMode: true, visibility: true } } },
  });
  return row?.event.demoMode === true && isPubliclyListedVisibility(row.event.visibility);
}
