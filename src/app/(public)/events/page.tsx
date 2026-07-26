/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, ArrowRight, Archive, ExternalLink } from 'lucide-react';
import { fetchDisplayMeetupEvents, MEETUP_GROUP_URL } from '@/lib/meetup';
import { formatEventCardStatsLine } from '@/lib/public-availability-messaging';

export const metadata = {
  title: 'Events — ConferenceOS',
  description: 'Upcoming and past events run on ConferenceOS.',
};

export default async function EventsIndexPage() {
  const events = await prisma.event.findMany({
    where: {
      status: { in: ['PUBLISHED', 'COMPLETED'] },
      // #116: private events are unlisted (link-only).
      OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
    },
    include: {
      venue: true,
      _count: { select: { registrations: true, sessions: true, tracks: true } },
    },
    orderBy: { startDate: 'desc' },
  });

  const meetupEvents = await fetchDisplayMeetupEvents();

  const now = new Date();
  const upcoming = events
    .filter((e) => e.status === 'PUBLISHED' && e.startDate >= now)
    .sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const past = events
    .filter((e) => e.status === 'COMPLETED' || (e.status === 'PUBLISHED' && e.startDate < now))
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime());

  function EventCard({ event }: { event: (typeof events)[number] }) {
    // Events imported from before ConferenceOS existed (see
    // scripts/import-past-events.mjs) have no sessions/registrations of
    // their own — send those to the original recap/listing instead of an
    // empty in-app event page. Native ConferenceOS events always link in.
    const isPreplatformImport =
      event._count.sessions === 0 && event._count.registrations === 0 && !!event.websiteUrl;
    const href = isPreplatformImport ? event.websiteUrl! : `/events/${event.slug}`;
    const linkProps = isPreplatformImport
      ? { target: '_blank', rel: 'noopener noreferrer' }
      : {};

    const actionLabel = isPreplatformImport ? `View recap of ${event.name}` : `View ${event.name}`;

    return (
      <Link
        href={href}
        {...linkProps}
        aria-label={actionLabel}
        className="group relative flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40"
      >
        <div className="mb-4 h-40 w-full overflow-hidden rounded-lg bg-space-700">
          {event.bannerUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={event.bannerUrl} alt={event.name} className="h-full w-full object-cover" />
          ) : (
            /*
             * Banner fallback. This was the All Things AI wordmark, which put one
             * conference's brand on every bannerless event card — including other
             * organizers' events and the demo. A typographic placeholder names the
             * event it stands in for instead, and cannot go stale when branding
             * changes. aria-hidden because the card's own <h3> already carries the
             * name to assistive tech.
             */
            <div
              aria-hidden={true}
              className="flex h-full w-full items-center justify-center bg-[#0B1426] px-6 text-center"
            >
              <span className="line-clamp-3 text-sm font-semibold tracking-wide text-white/40 uppercase">
                {event.name}
              </span>
            </div>
          )}
        </div>
        <div className="flex-1">
          <div className="mb-2 inline-flex rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-xs font-medium text-rocket-300">
            {event.status}
          </div>
          <h3 className="text-xl font-semibold text-white transition-colors group-hover:text-nebula-300">
            {event.name}
          </h3>
          {event.description && <p className="mt-2 line-clamp-2 text-sm text-gray-400">{event.description}</p>}
        </div>
        <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
          <div className="flex items-center gap-2 text-sm text-gray-400">
            <Calendar className="h-4 w-4 text-nebula-400" />
            {format(new Date(event.startDate), 'MMM d, yyyy')} – {format(new Date(event.endDate), 'MMM d, yyyy')}
          </div>
          {event.venue && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <MapPin className="h-4 w-4 text-nebula-400" />
              {event.venue.name}, {event.venue.city}, {event.venue.state}
            </div>
          )}
          {!isPreplatformImport && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <Users className="h-4 w-4 text-nebula-400" />
              {formatEventCardStatsLine({
                registered: event._count.registrations,
                sessions: event._count.sessions,
                tracks: event._count.tracks,
              })}
            </div>
          )}
        </div>
        <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-nebula-300 transition-all group-hover:gap-2">
          {isPreplatformImport ? 'View Recap' : 'View Event'} <ArrowRight className="h-4 w-4" />
        </div>
      </Link>
    );
  }

  return (
    <div className="ata-theme min-h-screen bg-space-900">
      <header className="starfield relative overflow-hidden bg-space-900 text-white">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-nebula-900/30 via-transparent to-space-900" />
        <div className="relative mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <h1 className="text-4xl font-bold sm:text-5xl">Events</h1>
          <p className="mt-3 max-w-xl text-gray-300">Upcoming conferences you can register for, and the archive of what came before.</p>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        <section>
          <h2 className="mb-6 text-2xl font-bold text-white">Upcoming</h2>
          {upcoming.length > 0 ? (
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {upcoming.map((event) => (
                <EventCard key={event.id} event={event} />
              ))}
            </div>
          ) : (
            <p className="text-gray-400">No upcoming events published right now — check back soon.</p>
          )}
        </section>

        {meetupEvents.length > 0 && (
          <section className="mt-16">
            <div className="mb-6 flex items-center justify-between gap-2">
              <h2 className="text-2xl font-bold text-white">Community Meetups</h2>
              <a
                href={MEETUP_GROUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-nebula-300 hover:text-nebula-200"
              >
                See all on Meetup <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {meetupEvents.map((meetup) => (
                <a
                  key={meetup.id}
                  href={meetup.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-rocket-400/60 hover:shadow-lg hover:shadow-rocket-900/40"
                >
                  <div className="mb-2 inline-flex w-fit items-center gap-1 rounded-full bg-nebula-400/15 px-2.5 py-0.5 text-xs font-medium text-nebula-300">
                    Community Meetup
                  </div>
                  <h3 className="text-lg font-semibold text-white transition-colors group-hover:text-rocket-300">
                    {meetup.title}
                  </h3>
                  <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
                    <div className="flex items-center gap-2 text-sm text-gray-400">
                      <Calendar className="h-4 w-4 text-rocket-400" />
                      {format(new Date(meetup.dateTime), 'MMM d, yyyy · h:mm a')}
                    </div>
                    {meetup.location && (
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <MapPin className="h-4 w-4 text-rocket-400" />
                        {meetup.location}
                      </div>
                    )}
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-rocket-300 transition-all group-hover:gap-2">
                    View on Meetup <ExternalLink className="h-3.5 w-3.5" />
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}

        {past.length > 0 && (
          <section className="mt-16">
            <div className="mb-6 flex items-center gap-2">
              <Archive className="h-5 w-5 text-gray-500" />
              <h2 className="text-2xl font-bold text-white">Archive</h2>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {past.map((event) => (
                <EventCard key={event.id} event={event} />
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
