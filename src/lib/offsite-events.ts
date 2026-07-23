/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Offsite / side events (#72) — Prisma data access for organizer + public.
 */

import { prisma } from '@/lib/db';
import type { ParsedOffsiteEvent } from '@/lib/offsite-events-core';

const sponsorSelect = {
  id: true,
  companyName: true,
  logoUrl: true,
  website: true,
} as const;

export type OffsiteEventSponsorSummary = {
  id: string;
  companyName: string;
  logoUrl: string | null;
  website: string | null;
};

export type OffsiteEventRow = {
  id: string;
  title: string;
  description: string | null;
  startTime: Date | null;
  endTime: Date | null;
  locationName: string | null;
  address: string | null;
  mapsUrl: string | null;
  sponsorId: string | null;
  capacity: number | null;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
  sponsor: OffsiteEventSponsorSummary | null;
};

export type EventSponsorOption = {
  sponsorId: string;
  companyName: string;
  logoUrl: string | null;
};

/** Sponsors attached to this event (for attribution picker). */
export async function listEventSponsorOptions(
  eventId: string
): Promise<EventSponsorOption[]> {
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: {
      sponsorId: true,
      logoUrl: true,
      sponsor: {
        select: { companyName: true, logoUrl: true },
      },
    },
    orderBy: { sponsor: { companyName: 'asc' } },
  });

  return rows.map((r) => ({
    sponsorId: r.sponsorId,
    companyName: r.sponsor.companyName,
    logoUrl: r.logoUrl ?? r.sponsor.logoUrl,
  }));
}

/** All offsite events for an event (organizer list). */
export async function listOffsiteEventsForEvent(
  eventId: string
): Promise<OffsiteEventRow[]> {
  return prisma.offsiteEvent.findMany({
    where: { eventId },
    orderBy: [
      { startTime: 'asc' },
      { createdAt: 'asc' },
    ],
    include: {
      sponsor: { select: sponsorSelect },
    },
  });
}

/** Published offsite events for the public listing. */
export async function listPublishedOffsiteEvents(
  eventId: string
): Promise<OffsiteEventRow[]> {
  return prisma.offsiteEvent.findMany({
    where: { eventId, isPublished: true },
    orderBy: [
      { startTime: 'asc' },
      { createdAt: 'asc' },
    ],
    include: {
      sponsor: { select: sponsorSelect },
    },
  });
}

export async function getOffsiteEventForEvent(
  eventId: string,
  offsiteId: string,
  opts?: { publishedOnly?: boolean }
): Promise<OffsiteEventRow | null> {
  return prisma.offsiteEvent.findFirst({
    where: {
      id: offsiteId,
      eventId,
      ...(opts?.publishedOnly ? { isPublished: true } : {}),
    },
    include: {
      sponsor: { select: sponsorSelect },
    },
  });
}

/**
 * Ensure sponsorId is either null or a sponsor on this event.
 * Prevents attributing an offsite to a sponsor from another conference.
 */
async function assertSponsorOnEvent(
  eventId: string,
  sponsorId: string | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!sponsorId) return { ok: true };
  const link = await prisma.eventSponsor.findFirst({
    where: { eventId, sponsorId },
    select: { id: true },
  });
  if (!link) {
    return {
      ok: false,
      error: 'Host sponsor must be a sponsor on this event',
    };
  }
  return { ok: true };
}

export async function createOffsiteEvent(
  eventId: string,
  data: ParsedOffsiteEvent
): Promise<{ id: string }> {
  const sponsorCheck = await assertSponsorOnEvent(eventId, data.sponsorId);
  if (!sponsorCheck.ok) {
    throw new Error(sponsorCheck.error);
  }

  return prisma.offsiteEvent.create({
    data: {
      eventId,
      title: data.title,
      description: data.description,
      startTime: data.startTime,
      endTime: data.endTime,
      locationName: data.locationName,
      address: data.address,
      mapsUrl: data.mapsUrl,
      sponsorId: data.sponsorId,
      capacity: data.capacity,
      isPublished: data.isPublished,
    },
    select: { id: true },
  });
}

export async function updateOffsiteEvent(
  eventId: string,
  offsiteId: string,
  data: ParsedOffsiteEvent
): Promise<void> {
  const existing = await prisma.offsiteEvent.findFirst({
    where: { id: offsiteId, eventId },
    select: { id: true },
  });
  if (!existing) {
    throw new Error('Offsite event not found for this event');
  }

  const sponsorCheck = await assertSponsorOnEvent(eventId, data.sponsorId);
  if (!sponsorCheck.ok) {
    throw new Error(sponsorCheck.error);
  }

  await prisma.offsiteEvent.update({
    where: { id: offsiteId },
    data: {
      title: data.title,
      description: data.description,
      startTime: data.startTime,
      endTime: data.endTime,
      locationName: data.locationName,
      address: data.address,
      mapsUrl: data.mapsUrl,
      sponsorId: data.sponsorId,
      capacity: data.capacity,
      isPublished: data.isPublished,
    },
  });
}

export async function deleteOffsiteEvent(
  eventId: string,
  offsiteId: string
): Promise<void> {
  const result = await prisma.offsiteEvent.deleteMany({
    where: { id: offsiteId, eventId },
  });
  if (result.count === 0) {
    throw new Error('Offsite event not found for this event');
  }
}
