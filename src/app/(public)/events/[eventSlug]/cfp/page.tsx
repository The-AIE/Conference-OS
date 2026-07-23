/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { format } from 'date-fns';
import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { loadPastTalkExamples } from '@/lib/cfp-past-talks';
import CfpForm from './cfp-form';

interface CfpPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export default async function CfpPage({ params }: CfpPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      cfpOpen: true,
      cfpCloseDate: true,
      tracks: {
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      },
    },
  });

  if (!event) notFound();

  if (!event.cfpOpen) {
    return (
      <div className="min-h-screen bg-gray-50 py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-8 text-center">
            <AlertCircle className="mx-auto mb-4 h-12 w-12 text-yellow-600" />
            <h1 className="text-2xl font-bold text-yellow-900 mb-2">
              CFP Currently Closed
            </h1>
            <p className="text-yellow-800">
              The call for proposals for {event.name} is not currently open.
            </p>
            {event.cfpCloseDate && (
              <p className="text-sm text-yellow-700 mt-2">
                CFP closed on {format(event.cfpCloseDate, 'MMMM d, yyyy')}
              </p>
            )}
            <p className="mt-4 text-sm text-yellow-800">
              Want a heads-up when it opens?{' '}
              <Link
                href={`/events/${event.slug}/speak`}
                className="font-semibold text-nebula-700 underline hover:text-nebula-800"
              >
                Join the speaker interest list
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    );
  }

  const pastTalkExamples = await loadPastTalkExamples({
    eventId: event.id,
    limit: 5,
  });

  return (
    <CfpForm
      event={{
        ...event,
        cfpCloseDate: event.cfpCloseDate?.toISOString() ?? null,
      }}
      pastTalkExamples={pastTalkExamples}
    />
  );
}
