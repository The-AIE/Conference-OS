/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import {
  getCurrentUser,
  isClerkConfigured,
  requireCheckinOrAdmin,
} from '@/lib/auth';
import { buildSignInUrl } from '@/lib/auth-redirect';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Onsite Check-In',
  robots: { index: false, follow: false },
};

/**
 * CHECKIN-role event picker (#5). Admins may also use this kiosk entry.
 * Does not open the general organizer workspace.
 */
export default async function CheckinIndexPage() {
  if (!isClerkConfigured) {
    redirect('/setup-required');
  }

  await requireCheckinOrAdmin('/checkin');
  const user = await getCurrentUser();
  if (!user) {
    redirect(buildSignInUrl('/checkin'));
  }

  // Upcoming + recent events only — kiosk should not dump the full catalog.
  const now = new Date();
  const windowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const windowEnd = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const events = await prisma.event.findMany({
    where: {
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
    },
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

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <header className="mb-8">
          <p className="text-sm font-medium uppercase tracking-wide text-blue-400">
            Onsite staff
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">Check-in</h1>
          <p className="mt-2 text-sm text-gray-400">
            Search or scan attendees for check-in only. This surface does not
            include organizer tools.
          </p>
        </header>

        {events.length === 0 ? (
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-gray-300">
            No events in the current check-in window. Ask an organizer if you
            expected an event here.
          </div>
        ) : (
          <ul className="space-y-3">
            {events.map((event) => {
              const place =
                event.venue?.city || event.venue?.name || null;
              return (
                <li key={event.id}>
                  <Link
                    href={`/checkin/${encodeURIComponent(event.slug)}`}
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
