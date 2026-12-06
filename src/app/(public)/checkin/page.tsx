/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';

import Link from 'next/link';
import { prisma } from '@/lib/db';
import { resolveCheckinIndexAccess } from '@/lib/checkin-access';
import { checkinPickerEventIds } from '@/lib/checkin-event-role';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Onsite Check-In',
  robots: { index: false, follow: false },
};

/**
 * Provide a check-in event picker for CHECKIN staff, administrators, and demo staff previews
 * without opening the general organizer workspace.
 */
export default async function CheckinIndexPage() {
  const access = await resolveCheckinIndexAccess('/checkin');
  const demoOnly = access.mode === 'demo';

  // Upcoming + recent events only — kiosk should not dump the full catalog.
  // Demo preview lists demoMode events regardless of the narrow window so
  // sample summits (e.g. AI Space Jam 2027) remain reachable.
  const now = new Date();
  const windowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const windowEnd = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const windowWhere = {
    OR: [
      { startDate: { gte: windowStart, lte: windowEnd } },
      { endDate: { gte: windowStart, lte: windowEnd } },
      {
        AND: [
          { startDate: { lte: windowStart } },
          { endDate: { gte: windowEnd } },
        ],
      },
    ],
  };
  const listed = await prisma.event.findMany({
    where: demoOnly
      ? { AND: [publicEventListingWhere(), { demoMode: true, status: { in: ['PUBLISHED', 'COMING_SOON'] } }] }
      : access.mode === 'staff'
        ? { AND: [windowWhere, { id: { in: access.eventIds } }] }
        : windowWhere,
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      venue: { select: { name: true, city: true } },
    },
    orderBy: { startDate: 'asc' },
    take: 50,
  });
  const visibleIds = checkinPickerEventIds({
    mode: access.mode,
    assignedEventIds: access.mode === 'staff' ? access.eventIds : [],
    windowEventIds: listed.map((event) => event.id),
  });
  const events = listed.filter((event) => visibleIds.includes(event.id));

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <header className="mb-8">
          <p className="text-sm font-medium uppercase tracking-wide text-blue-400">
            Onsite staff
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">Check-in</h1>
          <p className="mt-2 text-sm text-gray-400">
            {demoOnly
              ? 'Demo Mode staff home — pick a sample event to open the read-only check-in desk.'
              : 'Search or scan attendees for check-in only. This surface does not include organizer tools.'}
          </p>
        </header>

        {events.length === 0 ? (
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-gray-300">
            {demoOnly
              ? 'No demo events are enabled for staff preview.'
              : access.mode === 'staff' && access.eventIds.length === 0
                ? 'You are not assigned to check in any event. Ask an organizer for an event assignment.'
                : 'No events in the current check-in window. Ask an organizer if you expected an event here.'}
          </div>
        ) : (
          <ul className="space-y-3">
            {events.map((event) => {
              const place =
                event.venue?.city || event.venue?.name || null;
              // Demo Mode uses the organizer check-in desk path which already
              // supports requireAdminOrDemoEvent; live staff keep /checkin/:slug.
              const href = demoOnly
                ? `/organizer/events/${encodeURIComponent(event.slug)}/checkin`
                : `/checkin/${encodeURIComponent(event.slug)}`;
              return (
                <li key={event.id}>
                  <Link
                    href={href}
                    className="block rounded-lg border border-gray-800 bg-gray-900 p-5 transition hover:border-blue-500 hover:bg-gray-900/80 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <span className="text-lg font-semibold text-white">
                      {event.name}
                    </span>
                    <span className="mt-1 block text-sm text-gray-400">
                      {place ? `${place} · ` : ''}
                      {new Date(event.startDate).toLocaleDateString()}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
