/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Search — Organizer',
  robots: { index: false, follow: false },
};

/**
 * Sitewide organizer search entry: pick an event, then use event-scoped search.
 * Keeps PII and drafts strictly inside an event workspace.
 */
export default async function OrganizerSearchIndexPage() {
  await requireAdmin();

  const events = await prisma.event.findMany({
    select: { id: true, name: true, slug: true, status: true, startDate: true },
    orderBy: { startDate: 'desc' },
    take: 50,
  });

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-bold text-white">Organizer search</h1>
      <p className="mt-2 text-sm text-gray-400">
        Choose an event to search sessions, registrations, sponsors, CFP
        submissions, expenses, and vendors. Results never cross event
        boundaries.
      </p>

      {events.length === 0 ? (
        <p className="mt-8 text-gray-400">No events yet.</p>
      ) : (
        <ul className="mt-8 space-y-2">
          {events.map((event) => (
            <li key={event.id}>
              <Link
                href={`/organizer/events/${event.slug}/search`}
                className="flex items-center justify-between rounded-lg border border-gray-700 bg-gray-800/60 px-4 py-3 text-sm transition-colors hover:border-blue-500/50 hover:bg-gray-800"
              >
                <span className="font-medium text-white">{event.name}</span>
                <span className="text-xs text-gray-500">{event.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
