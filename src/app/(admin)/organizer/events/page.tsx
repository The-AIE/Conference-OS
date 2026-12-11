/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';

export const dynamic = 'force-dynamic';

import { requireAdminOrDemoSessionForOrganizerHome } from '@/lib/auth';
import { prisma } from '@/lib/db';
import Link from 'next/link';
import { ExternalLink, Plus } from 'lucide-react';
import type { EventStatus } from '@prisma/client';
import {
  getEventTypeBadgeClassName,
  getEventTypeLabel,
} from '@/lib/event-type';

const statusColors: Record<EventStatus, string> = {
  DRAFT: 'bg-yellow-900 text-yellow-200',
  COMING_SOON: 'bg-purple-900 text-purple-200',
  PUBLISHED: 'bg-green-900 text-green-200',
  CANCELLED: 'bg-red-900 text-red-200',
  COMPLETED: 'bg-blue-900 text-blue-200',
};

const statusLabels: Record<EventStatus, string> = {
  DRAFT: 'Draft',
  COMING_SOON: 'Coming Soon',
  PUBLISHED: 'Published',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
};

export default async function EventsPage({ searchParams }: { searchParams?: Promise<{ deleted?: string }> } = {}) {
  const deleted = (await searchParams)?.deleted === "1";
  // Demo role previews can land on the cross-event home. Restrict demo visitors to demoMode events
  // and hide Create Event.
  const access = await requireAdminOrDemoSessionForOrganizerHome();
  const demoOnly = access.mode === 'demo';

  const events = await prisma.event.findMany({
    where: demoOnly ? { AND: [publicEventListingWhere(), { demoMode: true }] } : undefined,
    orderBy: { createdAt: 'desc' },
    select: {
      name: true,
      slug: true,
      startDate: true,
      status: true,
      eventType: true,
    },
  });

  const formatDate = (date: Date) => {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
  };

  return (
    <div>
      {deleted && <p role="status">Event deleted successfully</p>}
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">Events</h1>
          <p className="mt-2 text-gray-400">
            {demoOnly
              ? 'Demo Mode — sample events only (read-only)'
              : 'Manage conference events'}
            {' · '}
            <Link
              href="/organizer/support/sponsors"
              className="text-blue-400 hover:text-blue-300"
            >
              All events — Sponsors
            </Link>
          </p>
        </div>
        {!demoOnly ? (
          <Link
            href="/organizer/events/new"
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <Plus className="h-5 w-5" />
            Create Event
          </Link>
        ) : null}
      </div>

      {events.length === 0 ? (
        <div className="rounded-lg border border-gray-700 bg-gray-800 px-6 py-12 text-center">
          <p className="text-gray-400">
            {demoOnly
              ? 'No demo events are enabled. An admin can enable Demo Mode from Site Administration.'
              : 'No events yet. Create one to get started!'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-700">
          <table className="w-full">
            <thead className="border-b border-gray-700 bg-gray-800">
              <tr>
                <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">Name</th>
                <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">Type</th>
                <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">Start Date</th>
                <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">Status</th>
                <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {events.map((event) => (
                <tr key={event.slug} className="hover:bg-gray-800 transition-colors">
                  <td className="px-6 py-4 text-sm">
                    <Link
                      href={`/events/${event.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      prefetch={false}
                      aria-label={`Open the ${event.name} public event page in a new tab`}
                      title={`Open the ${event.name} public event page in a new tab`}
                      className="group inline-flex items-center gap-1.5 font-medium text-white transition-colors hover:text-blue-300"
                    >
                      {event.name}
                      <ExternalLink
                        aria-hidden="true"
                        className="h-3.5 w-3.5 opacity-50 transition-opacity group-hover:opacity-100"
                      />
                    </Link>
                  </td>
                  <td className="px-6 py-4 text-sm">
                    <span
                      className={`inline-block rounded-full px-3 py-1 text-xs font-medium ${getEventTypeBadgeClassName(
                        event.eventType
                      )}`}
                    >
                      {getEventTypeLabel(event.eventType)}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-400">
                    {formatDate(event.startDate)}
                  </td>
                  <td className="px-6 py-4 text-sm">
                    <span
                      className={`inline-block rounded-full px-3 py-1 text-xs font-medium ${
                        statusColors[event.status]
                      }`}
                    >
                      {statusLabels[event.status]}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Link
                        href={`/organizer/events/${event.slug}`}
                        className="font-medium text-blue-400 hover:text-blue-300 transition-colors"
                      >
                        Manage
                      </Link>
                      <Link
                        href={`/organizer/events/${event.slug}/settings`}
                        className="text-gray-400 hover:text-gray-200 transition-colors"
                      >
                        Settings
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
