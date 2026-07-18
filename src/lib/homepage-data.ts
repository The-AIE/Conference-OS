/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";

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
        where: { status: "PUBLISHED" },
        include: {
          venue: true,
          _count: {
            select: { registrations: true, sessions: true, tracks: true },
          },
        },
        orderBy: { startDate: "asc" },
      }),
      prisma.event.findFirst({
        where: { status: "PUBLISHED", startDate: { gt: new Date() } },
        orderBy: { startDate: "asc" },
        include: { venue: true },
      }),
      prisma.event.findFirst({
        where: {
          status: { in: ["PUBLISHED", "COMPLETED"] },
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
        where: { isPublished: true, speakerCompany: { not: null } },
        select: { speakerCompany: true },
        distinct: ["speakerCompany"],
      }),
    ]);

    const speakerSessions = nextEvent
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
      events,
      nextEvent,
      latestEventWithSessions,
      sponsors,
      speakerCompanyRows,
      speakerSessions,
    };
  } catch (error) {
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
    };
  }
}
