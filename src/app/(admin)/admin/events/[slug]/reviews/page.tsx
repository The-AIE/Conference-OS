import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { ReviewsClient } from "./reviews-client";

export default async function ReviewsPage({
  params,
}: {
  params: { slug: string };
}) {
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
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
