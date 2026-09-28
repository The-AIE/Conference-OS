/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { eventPageTitle } from '@/lib/page-title';
import {
  eventCalendarDays,
  eventCalendarLinks,
  formatCalendarDaysLabel,
} from '@/lib/event-calendar';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { AddToCalendar } from '@/components/add-to-calendar';
import { SaveTheDateClient } from './save-the-date-client';

interface Props {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? eventPageTitle('Save the date', event.name) : 'Save the date',
    description: event
      ? `Get notified when ${event.name} tickets and updates go live.`
      : 'Save the date for this event.',
  };
}

export default async function SaveTheDatePage({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
      description: true,
      timezone: true,
      updatedAt: true,
      venue: {
        select: { name: true, address: true, city: true, state: true, zip: true },
      },
    },
  });

  if (!event) notFound();

  if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-3xl font-bold text-gray-900">Save the date</h1>
        <p className="mt-4 text-gray-600">
          {event.name} is no longer accepting interest signups.
        </p>
        <Link
          href={`/events/${event.slug}`}
          className="mt-8 inline-block font-medium text-nebula-600 hover:underline"
        >
          Back to event
        </Link>
      </div>
    );
  }

  // Exact days as the rest of the site renders them (UTC calendar days, see
  // src/lib/event-calendar.ts) — the same span the calendar file and links
  // below carry, so the page and the calendar cannot disagree.
  const dateLabel = formatCalendarDaysLabel(eventCalendarDays(event));
  const calendarLinks =
    event.status === 'DRAFT' ? null : eventCalendarLinks(event, resolvePublicAppOrigin());
  const venueLabel = event.venue
    ? [event.venue.name, [event.venue.city, event.venue.state].filter(Boolean).join(', ')]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <div className="min-h-screen bg-gradient-to-b from-nebula-50/80 via-white to-gray-50">
      <div className="mx-auto max-w-lg px-4 py-12 sm:px-6 lg:py-16">
        <nav className="mb-8 text-sm text-gray-500">
          <Link href={`/events/${event.slug}`} className="hover:text-nebula-600 hover:underline">
            ← {event.name}
          </Link>
        </nav>

        <header className="mb-8 text-center sm:text-left">
          <p className="font-mono text-xs uppercase tracking-wider text-nebula-600">
            Coming soon
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Save the date for {event.name}
          </h1>
          {dateLabel && (
            <p className="mt-2 text-lg text-gray-600">{dateLabel}</p>
          )}
          {event.description && (
            <p className="mt-4 text-sm leading-relaxed text-gray-600 line-clamp-4">
              {event.description}
            </p>
          )}
        </header>

        {calendarLinks && (
          <section
            id="add-to-calendar"
            aria-labelledby="add-to-calendar-heading"
            className="mb-6 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8"
          >
            <h2 id="add-to-calendar-heading" className="text-xl font-bold text-gray-900">
              Add it to your calendar
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              {dateLabel}
              {venueLabel ? ` · ${venueLabel}` : ''}
            </p>
            <AddToCalendar links={calendarLinks} eventName={event.name} className="mt-4" />
          </section>
        )}

        <SaveTheDateClient
          eventSlug={event.slug}
          eventName={event.name}
          dateLabel={dateLabel}
          speakHref={`/events/${event.slug}/speak`}
        />
      </div>
    </div>
  );
}
