import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { RecapClient } from "./RecapClient";

export default async function RecapPage({
  params,
  searchParams,
}: {
  params: { eventSlug: string };
  searchParams: { highlights?: string };
}) {
  const event = await prisma.event.findUnique({
    where: { slug: params.eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      status: true,
      bannerUrl: true,
    },
  });

  if (!event || event.status !== "COMPLETED") notFound();

  const highlightsOnly = searchParams.highlights === "true";

  // Get sessions with reviews
  const sessions = await prisma.session.findMany({
    where: {
      eventId: event.id,
      isPublished: true,
    },
    include: {
      reviews: {
        where: {
          isApproved: true,
          ...(highlightsOnly ? { isHighlight: true } : {}),
        },
        select: {
          id: true,
          rating: true,
          comment: true,
          reviewerName: true,
          isHighlight: true,
        },
      },
      track: { select: { name: true, color: true } },
      room: { select: { name: true } },
    },
    orderBy: { startTime: "asc" },
  });

  // Filter to only sessions with content if highlights mode
  const filteredSessions = highlightsOnly
    ? sessions.filter(
        (s) => s.reviews.length > 0 || s.videoUrl || s.recordingUrl
      )
    : sessions;

  return (
    <RecapClient
      event={event}
      sessions={filteredSessions}
      highlightsOnly={highlightsOnly}
    />
  );
}
