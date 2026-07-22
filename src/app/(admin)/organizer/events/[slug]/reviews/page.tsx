/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { ReviewsClient } from './reviews-client';

export default async function ReviewsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true, reviewIcon: true },
  });
  if (!event) notFound();

  const [sessionRows, conferenceRows] = await Promise.all([
    prisma.sessionReview.findMany({
      where: { session: { eventId: event.id } },
      include: {
        session: { select: { id: true, title: true, speakerName: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.eventReview.findMany({
      where: { eventId: event.id },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const sessionReviews = sessionRows.map((r) => ({
    id: r.id,
    rating: r.rating,
    comment: r.comment,
    attendeeName: r.attendeeName,
    isHighlighted: r.isHighlighted,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    session: r.session,
  }));

  const conferenceReviews = conferenceRows.map((r) => ({
    id: r.id,
    rating: r.rating,
    npsScore: r.npsScore,
    comment: r.comment,
    attendeeName: r.attendeeName,
    isHighlighted: r.isHighlighted,
    status: r.status,
    source: r.source,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <ReviewsClient
      event={event}
      sessionReviews={sessionReviews}
      conferenceReviews={conferenceReviews}
    />
  );
}
