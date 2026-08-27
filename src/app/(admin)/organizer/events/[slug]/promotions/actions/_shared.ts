/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { type SkillEventContext } from "@/lib/promotions";
import type { AdChannelId } from "@/lib/promotions/channels/types";

export const ADS_CHANNELS: readonly AdChannelId[] = ['meta', 'linkedin', 'google'];

export function isAdChannelId(value: string): value is AdChannelId {
  return (ADS_CHANNELS as readonly string[]).includes(value);
}

/**
 * Organizer gate shared by promotions mutations: admin role + the event
 * slug/id pair must resolve. Never trusts a bare eventId from the client.
 */

export async function requireOrganizerEventAccess(input: {
  eventId: string;
  slug: string;
}): Promise<
  | { ok: true; userId: string; event: { id: string; slug: string } }
  | { ok: false; error: string }
> {
  const userId = await requireAdmin().catch(() => null);
  if (!userId) {
    return { ok: false, error: 'Unauthorized' };
  }
  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { ok: false, error: 'Event not found.' };
  }
  return { ok: true, userId, event };
}

export async function loadEventContext(
  eventId: string
): Promise<SkillEventContext | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      startDate: true,
      endDate: true,
      timezone: true,
      hashtag: true,
      websiteUrl: true,
      ticketSaleOpen: true,
      cfpOpen: true,
      themePrimaryColor: true,
      themeAccentColor: true,
      themeDarkBg: true,
      venue: {
        select: { city: true, state: true },
      },
      sessions: {
        where: { speakerName: { not: null } },
        select: { speakerName: true, title: true },
        take: 8,
        orderBy: { startTime: 'asc' },
      },
      ticketTypes: {
        where: { isScholarship: false },
        select: { name: true, price: true },
        take: 5,
        orderBy: { price: 'asc' },
      },
      tracks: {
        select: { name: true, description: true },
        take: 12,
        orderBy: { name: 'asc' },
      },
      sponsors: {
        select: {
          sponsor: { select: { companyName: true } },
          tier: { select: { name: true } },
        },
        take: 12,
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!event) return null;

  const ticketSummary =
    event.ticketTypes.length > 0
      ? event.ticketTypes
          .map((t) => {
            const dollars = (t.price / 100).toFixed(0);
            return `${t.name} ($${dollars})`;
          })
          .join(', ')
      : null;

  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    startDate: event.startDate,
    endDate: event.endDate,
    timezone: event.timezone,
    hashtag: event.hashtag,
    websiteUrl: event.websiteUrl,
    ticketSaleOpen: event.ticketSaleOpen,
    cfpOpen: event.cfpOpen,
    themePrimaryColor: event.themePrimaryColor,
    themeAccentColor: event.themeAccentColor,
    themeDarkBg: event.themeDarkBg,
    venueCity: event.venue?.city ?? null,
    venueState: event.venue?.state ?? null,
    speakers: event.sessions
      .filter((s) => s.speakerName)
      .map((s) => ({ name: s.speakerName!, title: s.title })),
    ticketSummary,
    tracks: event.tracks.map((t) => ({
      name: t.name,
      description: t.description,
    })),
    sponsors: event.sponsors.map((s) => ({
      companyName: s.sponsor.companyName,
      tierName: s.tier?.name ?? null,
    })),
  };
}
