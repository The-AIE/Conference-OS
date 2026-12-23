/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { isContentOnlyPrincipal, type McpAuthContext } from "../../mcp-acl";
import { reqStr } from "../_shared";
import { RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX } from "../../community-partners-core";

/**
 * The caller's own identity and how long the connection has left, so an agent
 * can say "your sign-in expires in 3 hours" instead of failing at the cliff.
 * Returns nothing secret: no key hash, prefix or token.
 */
export async function whoami(
  _params: Record<string, unknown>,
  ctx: McpAuthContext
) {
  const base = {
    principal: ctx.principalType ?? "API_KEY",
    role: ctx.role,
    eventId: ctx.eventId,
    scopes: ctx.scopes,
  };
  if (isContentOnlyPrincipal(ctx)) {
    // Clerk session/JWT: the session lifetime is owned by Clerk, not by us.
    return {
      ...base,
      userId: ctx.clerkUserId ?? null,
      expiresAt: null,
      secondsRemaining: null,
      note: "Signed in through Clerk; the session lifetime is managed by Clerk.",
    };
  }
  const key = await prisma.apiKey.findUnique({
    where: { id: ctx.keyId },
    select: { name: true, createdAt: true, expiresAt: true },
  });
  const expiresAt = key?.expiresAt ?? null;
  return {
    ...base,
    keyId: ctx.keyId,
    name: key?.name ?? null,
    issuedAt: key?.createdAt.toISOString() ?? null,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    secondsRemaining: expiresAt
      ? Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
      : null,
    note: expiresAt ? null : "This key does not expire.",
  };
}

export async function getEventInfo(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const event = await prisma.event.findUnique({
    where: { id: (eventId ?? reqStr(params, "eventId")) },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      startDate: true,
      endDate: true,
      status: true,
      eventFormat: true,
      totalCapacity: true,
      websiteUrl: true,
      hashtag: true,
      xHandle: true,
      linkedinUrl: true,
    },
  });
  if (!event) throw new Error("Event not found");
  return event;
}

export async function listSessions(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const where: Record<string, unknown> = {
    eventId: eventId ?? reqStr(params, "eventId"),
    isPublished: true,
  };
  if (params.trackId) where.trackId = params.trackId;
  if (params.date) {
    const day = new Date(params.date as string);
    const nextDay = new Date(day);
    nextDay.setDate(nextDay.getDate() + 1);
    where.startTime = { gte: day, lt: nextDay };
  }

  return prisma.session.findMany({
    where,
    select: {
      id: true,
      title: true,
      description: true,
      speakerName: true,
      startTime: true,
      endTime: true,
      sessionType: true,
      room: { select: { name: true, floor: true } },
      track: { select: { name: true, color: true } },
    },
    orderBy: { startTime: "asc" },
  });
}

export async function listSpeakers(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const sessions = await prisma.session.findMany({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      isPublished: true,
      speakerName: { not: null },
    },
    select: {
      speakerName: true,
      speakerBio: true,
      speakerPhoto: true,
      speakerXHandle: true,
      speakerLinkedin: true,
      title: true,
      sessionType: true,
    },
  });

  const speakerMap = new Map<
    string,
    {
      name: string;
      bio: string | null;
      photo: string | null;
      xHandle: string | null;
      linkedin: string | null;
      sessions: { title: string; type: string }[];
    }
  >();

  for (const s of sessions) {
    if (!s.speakerName) continue;
    const existing = speakerMap.get(s.speakerName);
    if (existing) {
      existing.sessions.push({ title: s.title, type: s.sessionType });
    } else {
      speakerMap.set(s.speakerName, {
        name: s.speakerName,
        bio: s.speakerBio,
        photo: s.speakerPhoto,
        xHandle: s.speakerXHandle,
        linkedin: s.speakerLinkedin,
        sessions: [{ title: s.title, type: s.sessionType }],
      });
    }
  }

  return Array.from(speakerMap.values());
}

export async function getRegistrationStatus(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const reg = await prisma.registration.findFirst({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      email: reqStr(params, "email"),
    },
    select: {
      id: true,
      status: true,
      firstName: true,
      lastName: true,
      ticketType: { select: { name: true } },
      checkInAt: true,
      createdAt: true,
    },
  });

  if (!reg) return { registered: false };
  return {
    registered: true,
    status: reg.status,
    name: `${reg.firstName} ${reg.lastName}`,
    ticketType: reg.ticketType.name,
    checkedIn: !!reg.checkInAt,
    registeredAt: reg.createdAt,
  };
}

export async function searchFaq(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const query = (params.query as string) || "";
  const items = await prisma.faqItem.findMany({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      isPublished: true,
      OR: query
        ? [
            { question: { contains: query, mode: "insensitive" } },
            { answer: { contains: query, mode: "insensitive" } },
          ]
        : undefined,
    },
    select: {
      question: true,
      answer: true,
      category: true,
    },
    orderBy: { displayOrder: "asc" },
  });
  return items;
}

export async function getVenueInfo(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const event = await prisma.event.findUnique({
    where: { id: eventId ?? reqStr(params, "eventId") },
    select: {
      venue: {
        select: {
          name: true,
          address: true,
          city: true,
          state: true,
          zip: true,
          country: true,
          website: true,
          mapUrl: true,
          parkingInfo: true,
          accessibilityInfo: true,
          wifiNetwork: true,
          wifiPassword: true,
          emergencyContact: true,
          floorPlanUrl: true,
          rooms: {
            where: { isActive: true },
            select: {
              name: true,
              capacity: true,
              roomType: true,
              floor: true,
              accessibleEntrance: true,
            },
          },
        },
      },
    },
  });

  if (!event?.venue) throw new Error("No venue configured for this event");
  return event.venue;
}

export async function listSponsors(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId: eventId ?? reqStr(params, "eventId"), sponsor: { NOT: { contactEmail: { endsWith: RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX } } } },
    select: {
      sponsor: {
        select: {
          companyName: true,
          website: true,
          logoUrl: true,
          description: true,
        },
      },
      tier: {
        select: {
          name: true,
          displayOrder: true,
        },
      },
      logoUrl: true,
    },
    orderBy: { tier: { displayOrder: "asc" } },
  });

  return sponsors.map((es) => ({
    company: es.sponsor.companyName,
    website: es.sponsor.website,
    logo: es.logoUrl || es.sponsor.logoUrl,
    description: es.sponsor.description,
    tier: es.tier.name,
  }));
}
