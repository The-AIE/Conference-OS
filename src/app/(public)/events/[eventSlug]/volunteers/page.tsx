/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { countActiveSignups } from '@/lib/volunteers-core';
import VolunteerSignupClient from './volunteer-signup-client';

interface VolunteersPublicPageProps {
  params: Promise<{ eventSlug: string }>;
}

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
    title: event ? `Volunteer — ${event.name}` : 'Volunteer',
  };
}

export default async function VolunteersPublicPage({
  params,
}: VolunteersPublicPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true, timezone: true },
  });

  if (!event) {
    notFound();
  }

  const needs = await prisma.volunteerNeed.findMany({
    where: { eventId: event.id, isPublished: true },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    include: {
      signups: {
        where: { status: { in: ['SIGNED_UP', 'CONFIRMED'] } },
        select: { status: true },
      },
    },
  });

  // Honest empty state: no published needs → no sign-up surface.
  if (needs.length === 0) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">
            Volunteers
          </h1>
          <p className="mt-4 text-slate-600 dark:text-slate-300">
            There are no open volunteer opportunities for {event.name} right
            now.
          </p>
          <Link
            href={`/events/${event.slug}`}
            className="mt-8 inline-block text-nebula-600 dark:text-nebula-400 font-medium hover:underline"
          >
            Back to event
          </Link>
        </div>
      </div>
    );
  }

  return (
    <VolunteerSignupClient
      eventSlug={event.slug}
      eventName={event.name}
      timezone={event.timezone}
      needs={needs.map((need) => ({
        id: need.id,
        title: need.title,
        description: need.description,
        slotsNeeded: need.slotsNeeded,
        location: need.location,
        startTime: need.startTime ? need.startTime.toISOString() : null,
        endTime: need.endTime ? need.endTime.toISOString() : null,
        activeCount: countActiveSignups(need.signups),
      }))}
    />
  );
}
