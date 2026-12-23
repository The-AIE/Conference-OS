/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import CheckInApp from './checkin-app';
import AssignmentControl from './assignment-control';

interface CheckInPageProps {
  params: Promise<{ slug: string }>;
}

export default async function CheckInPage({ params }: CheckInPageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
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
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight">Event Check-In</h1>
          <p className="text-gray-400 mt-2">{event.name}</p>
        </div>
        {!access.readOnly && <AssignmentControl slug={event.slug} />}
        <CheckInApp event={event}/>
      </div>
    </div>
  );
}
