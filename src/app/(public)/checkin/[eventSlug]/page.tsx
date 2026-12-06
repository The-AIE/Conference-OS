/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { isClerkConfigured } from '@/lib/auth';
import { requireEventCheckinAccess } from '@/lib/checkin-access';
import CheckInApp from '@/app/(admin)/organizer/events/[slug]/checkin/checkin-app';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Onsite Check-In',
  robots: { index: false, follow: false },
};

interface CheckinEventPageProps {
  params: Promise<{ eventSlug: string }>;
}

/**
 * Share the organizer CheckInApp with the onsite kiosk. Access is the
 * caller's CHECKIN, OWNER, or ADMIN membership on this event, or site admin.
 * A global checkin role with no membership on this event is denied.
 */
export default async function CheckinEventPage({ params }: CheckinEventPageProps) {
  if (!isClerkConfigured) {
    redirect('/setup-required');
  }

  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
    },
  });

  if (!event) {
    notFound();
  }

  await requireEventCheckinAccess(event.id, `/checkin/${eventSlug}`);

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-blue-400">
              Onsite check-in
            </p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight">
              {event.name}
            </h1>
            <p className="mt-1 text-sm text-gray-400">
              Search or scan an attendee to mark them checked in.
            </p>
          </div>
          <Link
            href="/checkin"
            className="rounded-lg border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800"
          >
            All events
          </Link>
        </div>
        <CheckInApp event={event} />
      </div>
    </div>
  );
}
