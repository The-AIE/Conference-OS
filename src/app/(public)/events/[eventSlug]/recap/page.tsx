/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { RecapClient } from './RecapClient';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { eventPageTitle } from '@/lib/page-title';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? eventPageTitle('Recap', event.name) : 'Recap',
  };
}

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

  if (!event) {
    notFound();
  }

  // Known route — show a graceful empty state when the event is not yet
  // completed or the schedule is unpublished, instead of a generic 404.
  if (event.status !== 'COMPLETED' || !isSchedulePublished(event.scheduleStatus)) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-3xl font-bold text-slate-900 dark:text-white">
          Event recap
        </h1>
        <p className="mt-4 text-slate-600 dark:text-slate-300">
          The recap for {event.name} will appear here after the event wraps —
          session highlights, recordings, and attendee notes.
        </p>
        <Link
          href={`/events/${event.slug}`}
          className="mt-8 inline-block font-medium text-primary hover:underline"
        >
          Back to event
        </Link>
      </div>
    );
  }

  const highlightsOnly = highlights === 'true';

  const sessions = await prisma.session.findMany({
    where: {
      eventId: event.id,
      isPublished: true,
    },
    select: {
      id: true,
      title: true,
      description: true,
      speakerName: true,
      speakerPhoto: true,
      startTime: true,
      endTime: true,
      sessionType: true,
      recordingUrl: true,
      slidesUrl: true,
      // #166 — only published recaps surface publicly
      recapSummary: true,
      recapPublished: true,
      reviews: {
        where: {
          status: 'APPROVED',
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
      // #167: only organizer-published pull quotes surface on the recap.
      pullQuotes: {
        where: { status: 'PUBLISHED' },
        orderBy: [{ displayOrder: 'asc' }, { publishedAt: 'asc' }],
        select: {
          id: true,
          quoteText: true,
          speakerName: true,
        },
      },
      track: { select: { name: true, color: true } },
      room: { select: { name: true } },
    },
    orderBy: { startTime: 'asc' },
  });

  const filteredSessions = highlightsOnly
    ? sessions.filter(
        (s) =>
          s.reviews.length > 0 ||
          s.recordingUrl ||
          (s.recapPublished && s.recapSummary) ||
          s.pullQuotes.length > 0,
      )
    : sessions;

  const { buildPullQuoteCardUrls, pullQuotePublicOrigin } = await import(
    '@/lib/pull-quotes'
  );
  const origin = pullQuotePublicOrigin();

  const sessionsForClient = filteredSessions.map((s) => ({
    ...s,
    pullQuotes: s.pullQuotes.map((q) => ({
      id: q.id,
      quoteText: q.quoteText,
      speakerName: q.speakerName,
      cardImageUrl: buildPullQuoteCardUrls(origin, event.slug, q.id).cardImage,
    })),
  }));

  return (
    <RecapClient
      event={event}
      sessions={sessionsForClient}
      highlightsOnly={highlightsOnly}
    />
  );
}
