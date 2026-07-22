/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { EventWrapper } from '../event-wrapper';
import { ConferenceReviewForm } from './review-form';

export default async function EventReviewPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      reviewIcon: true,
      agentName: true,
      agentEnabled: true,
      agentGreeting: true,
      agentAvatarUrl: true,
      supportEmail: true,
    },
  });
  if (!event) notFound();

  const user = await getCurrentUser();
  let existing: {
    rating: number;
    npsScore: number | null;
    comment: string | null;
    attendeeName: string | null;
  } | null = null;

  if (user) {
    const row = await prisma.eventReview.findFirst({
      where: { eventId: event.id, clerkUserId: user.id },
      select: {
        rating: true,
        npsScore: true,
        comment: true,
        attendeeName: true,
      },
    });
    if (row) existing = row;
  }

  const signInUrl = `/sign-in?redirect_url=${encodeURIComponent(
    `/events/${event.slug}/review`
  )}`;

  return (
    <EventWrapper
      eventSlug={event.slug}
      agentName={event.agentName}
      agentEnabled={event.agentEnabled}
      agentGreeting={event.agentGreeting}
      agentAvatarUrl={event.agentAvatarUrl}
      supportEmail={event.supportEmail}
    >
      <div className="ata-theme mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <nav className="mb-6 text-sm text-gray-500">
          <Link
            href={`/events/${event.slug}`}
            className="font-medium text-nebula-600 hover:text-nebula-700"
          >
            ← {event.name}
          </Link>
        </nav>
        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-gray-900">
            Leave a conference review
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            Rate the overall event experience for {event.name}. Session-level
            feedback is separate. Reviews are moderated before they appear
            publicly.
          </p>
        </header>
        <ConferenceReviewForm
          eventSlug={event.slug}
          eventName={event.name}
          reviewIcon={event.reviewIcon}
          isSignedIn={Boolean(user)}
          signInUrl={signInUrl}
          existing={existing}
        />
      </div>
    </EventWrapper>
  );
}
