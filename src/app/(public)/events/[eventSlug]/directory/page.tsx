/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import {
  browsePublicDirectory,
  sanitizeCardForClient,
} from '@/lib/directory';
import type { DirectoryProfileDb } from '@/lib/directory-profile';
import { prisma } from '@/lib/db';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { AttendeeDirectoryClient } from './attendee-directory-client';

interface DirectoryBrowsePageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}

export async function generateMetadata({ params }: DirectoryBrowsePageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, features: true },
  });
  if (!event || !isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG)) {
    return { title: 'Directory' };
  }
  return {
    title: `Attendee directory · ${event.name}`,
    description: `Browse attendees who opted into the directory at ${event.name}.`,
    robots: { index: false, follow: false },
  };
}

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

export default async function AttendeeDirectoryBrowsePage({
  params,
  searchParams,
}: DirectoryBrowsePageProps) {
  const { eventSlug } = await params;
  const resolvedSearch = await searchParams;
  const q = firstString(resolvedSearch.q);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      features: true,
    },
  });

  if (!event) {
    notFound();
  }

  // Feature flag gates the browse surface. Off = 404, not a teaser.
  if (!isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG)) {
    notFound();
  }

  const db = prisma as unknown as DirectoryProfileDb;
  const { cards, totalVisible, query } = await browsePublicDirectory(
    event.id,
    db,
    { q }
  );

  const safeCards = cards.map(sanitizeCardForClient);

  // Optional: if the viewer is a confirmed registrant, surface settings CTA
  // more prominently (still public browse; settings always linked in empty state).
  let viewerIsRegistrant = false;
  try {
    const user = await getCurrentUser();
    if (user?.id) {
      const registration = await prisma.registration.findFirst({
        where: {
          eventId: event.id,
          clerkUserId: user.id,
          status: 'CONFIRMED',
        },
        select: { id: true },
      });
      viewerIsRegistrant = Boolean(registration);
    }
  } catch {
    viewerIsRegistrant = false;
  }

  const settingsHref = `/events/${eventSlug}/me/directory`;
  const scheduleHref = `/events/${eventSlug}/schedule`;

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-14">
        <nav className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <Link
            href={`/events/${eventSlug}`}
            className="font-medium text-nebula-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          >
            ← {event.name}
          </Link>
          <Link
            href={scheduleHref}
            className="text-gray-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          >
            Schedule
          </Link>
          {viewerIsRegistrant && (
            <Link
              href={settingsHref}
              className="text-gray-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
            >
              Your directory settings
            </Link>
          )}
        </nav>

        <header className="mb-8 text-center sm:text-left">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Privacy-first
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Attendee directory
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600 sm:text-lg">
            People at {event.name} who chose to appear. Only fields each person
            opted to share are shown — email and phone never are.
          </p>
        </header>

        <AttendeeDirectoryClient
          eventSlug={event.slug}
          eventName={event.name}
          cards={safeCards}
          totalVisible={totalVisible}
          initialQuery={query}
          settingsHref={settingsHref}
          viewerIsRegistrant={viewerIsRegistrant}
        />
      </div>
    </main>
  );
}
