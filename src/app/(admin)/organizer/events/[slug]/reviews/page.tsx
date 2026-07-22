/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { ReviewsClient } from "./reviews-client";

export default async function ReviewsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const reviews = await prisma.sessionReview.findMany({
    where: { session: { eventId: event.id } },
    include: {
      session: { select: { id: true, title: true, speakerName: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return <ReviewsClient event={event} reviews={reviews} />;
}
