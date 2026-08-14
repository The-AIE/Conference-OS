/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { isSchedulePublished } from "@/lib/schedule-visibility";

const log = createLogger("lib-homepage-data");

function databaseErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return "unknown";
  }

  return String(error.code);
}

export async function loadHomepageData() {
  try {
    const [
      events,
      nextEvent,
      latestEventWithSessions,
      sponsors,
      speakerCompanyRows,
    ] = await Promise.all([
      prisma.event.findMany({
        where: {
          status: "PUBLISHED",
          // #116: private events are unlisted.
          OR: [{ visibility: null }, { visibility: "PUBLIC" }],
        },
        include: {
          venue: true,
          _count: {
            select: { registrations: true, sessions: true, tracks: true },
          },
        },
        orderBy: { startDate: "asc" },
      }),
      prisma.event.findFirst({
        where: {
          status: "PUBLISHED",
          startDate: { gt: new Date() },
          OR: [{ visibility: null }, { visibility: "PUBLIC" }],
        },
        orderBy: { startDate: "asc" },
        include: { venue: true },
      }),
      prisma.event.findFirst({
        where: {
          status: { in: ["PUBLISHED", "COMPLETED"] },
          AND: [
            { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] },
            { OR: [{ visibility: null }, { visibility: "PUBLIC" }] },
          ],
          sessions: {
            some: { isPublished: true, speakerName: { not: null } },
          },
        },
        orderBy: { startDate: "desc" },
      }),
      prisma.sponsor.findMany({
        select: { companyName: true, logoUrl: true },
      }),
      prisma.session.findMany({
        where: {
          isPublished: true,
          speakerCompany: { not: null },
          event: { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] },
        },
        select: { speakerCompany: true },
        distinct: ["speakerCompany"],
      }),

    ]);


    // The four queries below are deliberately NOT in the batch above.
    //
    // Organization and Post ship in a migration that may not be applied yet,
    // and a shared Promise.all fails as a unit: one missing table would blank
    // the events, the speakers and the sponsors along with it. Each of these
    // now degrades on its own, so a half-migrated database still renders
    // everything it actually has.
    const [organization, pastEvents, pastSpeakerSessions, posts] = await Promise.all([
      prisma.organization
        .findFirst({ include: { featuredEvent: { include: { venue: true } } } })
        .catch((error: unknown) => {
          log.warn(`[homepage] organization unavailable (${databaseErrorCode(error)}); using defaults.`);
          return null;
        }),

      prisma.event
        .findMany({
          where: { status: "COMPLETED" },
          include: {
            venue: true,
            _count: { select: { sessions: true, registrations: true } },
          },
          orderBy: { startDate: "desc" },
          take: 12,
        })
        .catch(() => []),

      // Past speakers, from the database rather than a hardcoded roster.
      // Only speakers with a photo — a grid of blank tiles reads as broken.
      prisma.session
        .findMany({
          where: {
            isPublished: true,
            speakerName: { not: null },
            speakerPhoto: { not: null },
            event: { status: "COMPLETED" },
          },
          select: {
            id: true,
            speakerName: true,
            speakerTitle: true,
            speakerCompany: true,
            speakerPhoto: true,
            event: { select: { slug: true } },
          },
          distinct: ["speakerName"],
          // Wide enough that a curated pick is not silently missing because it
          // fell outside the default window.
          take: 500,
        })
        .catch(() => []),

      prisma.post
        .findMany({
          where: { status: "PUBLISHED", publishedAt: { not: null } },
          orderBy: { publishedAt: "desc" },
          take: 3,
        })
        .catch((error: unknown) => {
          log.warn(`[homepage] posts unavailable (${databaseErrorCode(error)}); hiding the news section.`);
          return [];
        }),
    ]);

    const speakerSessions = nextEvent && isSchedulePublished(nextEvent.scheduleStatus)
      ? await prisma.session.findMany({
          where: {
            eventId: nextEvent.id,
            isPublished: true,
            speakerName: { not: null },
          },
          select: {
            speakerName: true,
            speakerTitle: true,
            speakerCompany: true,
            speakerPhoto: true,
            sessionType: true,
          },
        })
      : [];

    return {
      events: events.map((event) =>
        isSchedulePublished(event.scheduleStatus)
          ? event
          : { ...event, _count: { ...event._count, sessions: 0 } }
      ),
      nextEvent,
      latestEventWithSessions,
      sponsors,
      speakerCompanyRows,
      speakerSessions,
      organization,
      pastEvents,
      pastSpeakerSessions,
      posts,
    };
  } catch (error) {
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.error(
      `[homepage] Database query failed (${databaseErrorCode(error)}); rendering static fallback.`
    );

    return {
      events: [],
      nextEvent: null,
      latestEventWithSessions: null,
      sponsors: [],
      speakerCompanyRows: [],
      speakerSessions: [],
      organization: null,
      pastEvents: [],
      pastSpeakerSessions: [],
      posts: [],
    };
  }
}
