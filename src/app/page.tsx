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
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      {/* Hero */}
      <header className="relative overflow-hidden bg-gradient-to-br from-blue-600 via-blue-700 to-purple-700 text-white">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHZpZXdCb3g9IjAgMCA2MCA2MCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48Y2lyY2xlIGN4PSIzMCIgY3k9IjMwIiByPSIxIiBmaWxsPSJyZ2JhKDI1NSwyNTUsMjU1LDAuMSkiLz48L3N2Zz4=')] opacity-50" />
        <div className="relative mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="text-center">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-1.5 text-sm font-medium backdrop-blur-sm mb-6">
              <span className="h-2 w-2 rounded-full bg-green-400 animate-pulse" />
              Open Source Conference Platform
            </div>
            <h1 className="text-5xl font-bold tracking-tight sm:text-6xl">
              Conference<span className="text-blue-200">OS</span>
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-lg text-blue-100">
              The complete open-source platform for managing conferences, from CFP to check-in.
              Built with Next.js, Prisma, and Stripe.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <Link
                href="/admin/events"
                className="inline-flex items-center gap-2 rounded-lg bg-white px-6 py-3 text-sm font-semibold text-blue-700 shadow-lg hover:bg-blue-50 transition-colors"
              >
                <Settings className="h-4 w-4" />
                Admin Dashboard
              </Link>
              <a
                href="https://github.com/mrhinkle/conference-os"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-white/30 px-6 py-3 text-sm font-semibold text-white hover:bg-white/10 transition-colors"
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
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Upcoming Events</h2>
            <p className="text-gray-600 mb-8">Browse published conferences and events.</p>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {events.map((event) => (
                <Link
                  key={event.id}
                  href={`/${event.slug}`}
                  className="group relative flex flex-col rounded-xl border border-gray-200 bg-white p-6 shadow-sm hover:shadow-md hover:border-blue-300 transition-all"
                >
                  {event.bannerUrl && (
                    <div className="mb-4 h-40 w-full overflow-hidden rounded-lg bg-gray-100">
                      <img
                        src={event.bannerUrl}
                        alt={event.name}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  )}
                  <div className="flex-1">
                    <div className="mb-2 inline-flex rounded-full bg-green-50 px-2.5 py-0.5 text-xs font-medium text-green-700">
                      {event.status}
                    </div>
                    <h3 className="text-xl font-semibold text-gray-900 group-hover:text-blue-600 transition-colors">
                      {event.name}
                    </h3>
                    {event.description && (
                      <p className="mt-2 text-sm text-gray-600 line-clamp-2">
                        {event.description}
                      </p>
                    )}
                  </div>
                  <div className="mt-4 space-y-2 border-t border-gray-100 pt-4">
                    <div className="flex items-center gap-2 text-sm text-gray-500">
                      <Calendar className="h-4 w-4" />
                      {format(new Date(event.startDate), 'MMM d, yyyy')}
                      {' – '}
                      {format(new Date(event.endDate), 'MMM d, yyyy')}
                    </div>
                    {event.venue && (
                      <div className="flex items-center gap-2 text-sm text-gray-500">
                        <MapPin className="h-4 w-4" />
                        {event.venue.name}, {event.venue.city}, {event.venue.state}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-sm text-gray-500">
                      <Users className="h-4 w-4" />
                      {event._count.registrations} registered · {event._count.sessions} sessions · {event._count.tracks} tracks
                    </div>
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-blue-600 group-hover:gap-2 transition-all">
                    View Event <ArrowRight className="h-4 w-4" />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ) : (
          <section className="text-center py-16">
            <div className="mx-auto h-16 w-16 rounded-full bg-blue-50 flex items-center justify-center mb-4">
              <Calendar className="h-8 w-8 text-blue-600" />
            </div>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">No Published Events Yet</h2>
            <p className="text-gray-600 mb-6">
              Create your first event from the admin dashboard.
            </p>
            <Link
              href="/admin/events/new"
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white hover:bg-blue-700 transition-colors"
            >
              Create Event
            </Link>
          </section>
        )}

        {/* Platform Features */}
        <section className="mt-20">
          <h2 className="text-2xl font-bold text-gray-900 mb-8 text-center">Platform Features</h2>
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
              <div key={feature.title} className="rounded-lg border border-gray-200 bg-white p-5">
                <h3 className="font-semibold text-gray-900">{feature.title}</h3>
                <p className="mt-1 text-sm text-gray-600">{feature.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Stats */}
        <section className="mt-16 rounded-xl bg-gradient-to-r from-blue-50 to-purple-50 p-8">
          <div className="grid gap-8 sm:grid-cols-4 text-center">
            <div>
              <div className="text-3xl font-bold text-blue-700">{allEvents.length}</div>
              <div className="text-sm text-gray-600">Events</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-blue-700">
                {allEvents.reduce((sum, e) => sum + e._count.registrations, 0)}
              </div>
              <div className="text-sm text-gray-600">Registrations</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-blue-700">34</div>
              <div className="text-sm text-gray-600">API Routes</div>
            </div>
            <div>
              <div className="text-3xl font-bold text-blue-700">22+</div>
              <div className="text-sm text-gray-600">Database Models</div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-gray-200 bg-gray-50 py-8">
        <div className="mx-auto max-w-6xl px-4 text-center text-sm text-gray-500">
          ConferenceOS — Open Source Conference Management Platform · Built by{' '}
          <a href="https://github.com/mrhinkle" className="text-blue-600 hover:underline">
            Mark Hinkle
          </a>
        </div>
      </footer>
    </div>
  );
}
