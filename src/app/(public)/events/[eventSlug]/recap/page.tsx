/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { RecapClient } from "./RecapClient";
import { isSchedulePublished } from "@/lib/schedule-visibility";

export default async function RecapPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ highlights?: string }>;
}) {
  const { eventSlug } = await params;
  const { highlights } = await searchParams;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      status: true,
      scheduleStatus: true,
      bannerUrl: true,
    },
  });

  if (
    !event ||
    event.status !== "COMPLETED" ||
    !isSchedulePublished(event.scheduleStatus)
  ) {
    notFound();
  }

  const highlightsOnly = highlights === "true";

  // Get sessions with reviews
  const sessions = await prisma.session.findMany({
    where: {
      eventId: event.id,
      isPublished: true,
    },
    include: {
      reviews: {
        where: {
          status: "APPROVED",
          ...(highlightsOnly ? { isHighlighted: true } : {}),
        },
        select: {
          id: true,
          rating: true,
          comment: true,
          attendeeName: true,
          isHighlighted: true,
        },
      },
      track: { select: { name: true, color: true } },
      room: { select: { name: true } },
    },
    orderBy: { startTime: "asc" },
  });

  // Filter to only sessions with content if highlights mode
  const filteredSessions = highlightsOnly
    ? sessions.filter((s) => s.reviews.length > 0 || s.recordingUrl)
    : sessions;

  return (
    <RecapClient
      event={event}
      sessions={filteredSessions}
      highlightsOnly={highlightsOnly}
    />
  );
}
