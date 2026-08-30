/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import {
  loadPastEventsPage,
  loadPastSpeakerSessionsPreview,
  loadSitewideSponsorsPreview,
  loadUpcomingEventsPage,
} from "@/lib/public-preview-queries";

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
      upcomingPage,
      nextEvent,
      latestEventWithSessions,
      sponsorsPage,
      speakerCompanyRows,
    ] = await Promise.all([
      loadUpcomingEventsPage(),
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
      loadSitewideSponsorsPreview(),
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


    // Organization, past events, past speakers, and posts are deliberately
    // NOT in the batch above. Organization and Post ship in a migration that
    // may not be applied yet, and a shared Promise.all fails as a unit: one
    // missing table would blank the events, the speakers and the sponsors
    // along with it. Each of these now degrades on its own, so a
    // half-migrated database still renders everything it actually has.
    //
    // Organization is loaded first so curated speaker names can be passed
    // into the past-speakers preview. A featured speaker who sorts after
    // the alphabetical top-13 must still be in the homepage byName map.
    // The catch stays on this query so a missing Organization table cannot
    // blank past events, speakers, or posts.
    const organization = await prisma.organization
      .findFirst({ include: { featuredEvent: { include: { venue: true } } } })
      .catch((error: unknown) => {
        log.warn(`[homepage] organization unavailable (${databaseErrorCode(error)}); using defaults.`);
        return null;
      });

    const [pastEventsPage, pastSpeakerSessions, posts] = await Promise.all([
      loadPastEventsPage().catch(() => ({
        items: [],
        nextCursor: null,
        truncated: false,
      })),

      // Past speakers, from the database rather than a hardcoded roster.
      // Only speakers with a photo — a grid of blank tiles reads as broken.
      // Bound at 12/13 (#1698); the homepage consumer must not .slice() again.
      loadPastSpeakerSessionsPreview(
        organization?.featuredSpeakerNames ?? []
      ).catch(() => []),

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

    // TODO(#1698 follow-up): wire a load-more control on the homepage
    // upcoming/archive lists using upcomingPage.nextCursor / pastEventsPage.nextCursor.
    return {
      events: upcomingPage.items.map((event) =>
        isSchedulePublished(event.scheduleStatus)
          ? event
          : { ...event, _count: { ...event._count, sessions: 0 } }
      ),
      upcomingPage,
      nextEvent,
      latestEventWithSessions,
      sponsors: sponsorsPage.items,
      sponsorsTruncated: sponsorsPage.truncated,
      speakerCompanyRows,
      organization,
      pastEvents: pastEventsPage.items,
      pastEventsPage,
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
      upcomingPage: { items: [], nextCursor: null, truncated: false },
      nextEvent: null,
      latestEventWithSessions: null,
      sponsors: [],
      sponsorsTruncated: false,
      speakerCompanyRows: [],
      organization: null,
      pastEvents: [],
      pastEventsPage: { items: [], nextCursor: null, truncated: false },
      pastSpeakerSessions: [],
      posts: [],
    };
  }
}
