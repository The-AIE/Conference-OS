/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { format } from 'date-fns';
import { AlertCircle } from 'lucide-react';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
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
          </div>
        </div>
      </div>
    );
  }

  return (
    <CfpForm
      event={{
        ...event,
        cfpCloseDate: event.cfpCloseDate?.toISOString() ?? null,
      }}
    />
  );
}
