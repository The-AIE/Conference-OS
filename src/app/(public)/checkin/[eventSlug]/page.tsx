/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { isClerkConfigured, requireCheckinOrAdmin } from '@/lib/auth';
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
 * Kiosk-friendly onsite check-in for CHECKIN role (+ admin) (#5).
 * Reuses the organizer CheckInApp; page gate is checkin/admin only —
 * not requireAdmin, so general /organizer stays closed to checkin staff.
 */
export default async function CheckinEventPage({ params }: CheckinEventPageProps) {
  if (!isClerkConfigured) {
    redirect('/setup-required');
  }

  const { eventSlug } = await params;
  await requireCheckinOrAdmin(`/checkin/${eventSlug}`);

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
