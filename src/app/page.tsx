/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, ArrowRight, Settings } from 'lucide-react';

export default async function Home() {
  const events = await prisma.event.findMany({
    where: { status: 'PUBLISHED' },
    include: {
      venue: true,
      _count: {
        select: {
          registrations: true,
          sessions: true,
          tracks: true,
        },
      },
    },
    orderBy: { startDate: 'asc' },
  });

  const allEvents = await prisma.event.findMany({
    include: {
      _count: {
        select: { registrations: true },
      },
    },
    orderBy: { startDate: 'asc' },
  });

  return (
    <div className="min-h-screen bg-space-900">
      {/* Hero */}
      <header className="starfield relative overflow-hidden bg-space-900 text-white">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-nebula-900/30 via-transparent to-space-900" />
        <div className="relative mx-auto max-w-6xl px-4 py-24 sm:px-6 lg:px-8">
          <div className="text-center">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-rocket-400/40 bg-rocket-400/10 px-4 py-1.5 text-sm font-medium text-rocket-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-rocket-400" />
              Agent-Native Conference Platform
            </div>
            <h1 className="text-5xl font-bold tracking-tight sm:text-6xl">
              Conference<span className="text-nebula-400">OS</span>
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-lg text-gray-300">
              Your launchpad for running conferences — CFP to check-in.
              Built with Next.js, Prisma, and Stripe.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <Link
                href="/organizer/events"
                className="inline-flex items-center gap-2 rounded-full bg-nebula-600 px-6 py-3 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-nebula-700"
              >
                <Settings className="h-4 w-4" />
                Admin Dashboard
              </Link>
              <a
                href="https://github.com/mrhinkle/conference-os"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-full border border-white/25 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
              >
                View on GitHub
                <ArrowRight className="h-4 w-4" />
              </a>
            </div>
          </div>
        </div>
      </header>

      {/* Published Events */}
      <main className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        {events.length > 0 ? (
          <section>
            <h2 className="mb-2 text-2xl font-bold text-white">Upcoming Events</h2>
            <p className="mb-8 text-gray-400">Browse published conferences and events.</p>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {events.map((event) => (
                <Link
                  key={event.id}
                  href={`/${event.slug}`}
                  className="group relative flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40"
                >
                  {event.bannerUrl && (
                    <div className="mb-4 h-40 w-full overflow-hidden rounded-lg bg-space-700">
                      <img
                        src={event.bannerUrl}
                        alt={event.name}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  )}
                  <div className="flex-1">
                    <div className="mb-2 inline-flex rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-xs font-medium text-rocket-300">
                      {event.status}
                    </div>
                    <h3 className="text-xl font-semibold text-white transition-colors group-hover:text-nebula-300">
                      {event.name}
                    </h3>
                    {event.description && (
                      <p className="mt-2 line-clamp-2 text-sm text-gray-400">
                        {event.description}
                      </p>
                    )}
                  </div>
                  <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
                    <div className="flex items-center gap-2 text-sm text-gray-400">
                      <Calendar className="h-4 w-4 text-nebula-400" />
                      {format(new Date(event.startDate), 'MMM d, yyyy')}
                      {' – '}
                      {format(new Date(event.endDate), 'MMM d, yyyy')}
                    </div>
                    {event.venue && (
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <MapPin className="h-4 w-4 text-nebula-400" />
                        {event.venue.name}, {event.venue.city}, {event.venue.state}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-sm text-gray-400">
                      <Users className="h-4 w-4 text-nebula-400" />
                      {event._count.registrations} registered · {event._count.sessions} sessions · {event._count.tracks} tracks
                    </div>
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-nebula-300 transition-all group-hover:gap-2">
                    View Event <ArrowRight className="h-4 w-4" />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ) : (
          <section className="py-16 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-nebula-500/15">
              <Calendar className="h-8 w-8 text-nebula-400" />
            </div>
            <h2 className="mb-2 text-2xl font-bold text-white">No Published Events Yet</h2>
            <p className="mb-6 text-gray-400">
              Create your first event from the admin dashboard.
            </p>
            <Link
              href="/organizer/events/new"
              className="inline-flex items-center gap-2 rounded-full bg-nebula-600 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-nebula-700"
            >
              Create Event
            </Link>
          </section>
        )}

        {/* Platform Features */}
        <section className="mt-20">
          <h2 className="mb-8 text-center text-2xl font-bold text-white">Platform Features</h2>
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { title: 'Event Management', desc: 'Venues, rooms, tracks, sessions, and multi-day scheduling' },
              { title: 'Ticketing & Registration', desc: 'Stripe checkout, discount codes, and attendee management' },
              { title: 'Call for Papers', desc: 'Submission forms, blind review, scoring, and speaker comms' },
              { title: 'Scholarships', desc: 'Application processing, category-based awards, and code distribution' },
              { title: 'Check-in System', desc: 'QR code scanning, real-time stats, and badge printing support' },
              { title: 'Analytics Dashboard', desc: 'Revenue, registrations, ticket sales, and conversion metrics' },
              { title: 'ESP Integrations', desc: 'Sync with Beehiiv, Kit, Mailchimp, and more' },
              { title: 'AI Support Agent', desc: 'Claude-powered chat widget for attendee questions' },
            ].map((feature) => (
              <div key={feature.title} className="rounded-lg border border-white/10 bg-space-800 p-5">
                <h3 className="font-semibold text-white">{feature.title}</h3>
                <p className="mt-1 text-sm text-gray-400">{feature.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Stats */}
        <section className="mt-16 rounded-xl border border-white/10 bg-gradient-to-r from-nebula-900/60 to-space-800 p-8">
          <div className="grid gap-8 text-center sm:grid-cols-4">
            <div>
              <div className="text-3xl font-bold text-nebula-300">{allEvents.length}</div>
              <div className="text-sm text-gray-400">Events</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-nebula-300">
                {allEvents.reduce((sum, e) => sum + e._count.registrations, 0)}
              </div>
              <div className="text-sm text-gray-400">Registrations</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-nebula-300">34</div>
              <div className="text-sm text-gray-400">API Routes</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-nebula-300">22+</div>
              <div className="text-sm text-gray-400">Database Models</div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-white/10 py-8">
        <div className="mx-auto max-w-6xl px-4 text-center text-sm text-gray-400">
          &copy; 2026 Mark R. Hinkle. All Rights Reserved. · Built by{' '}
          <a href="https://github.com/mrhinkle" className="text-nebula-400 underline underline-offset-2 hover:text-nebula-300">
            Mark Hinkle
          </a>
        </div>
      </footer>
    </div>
  );
}
