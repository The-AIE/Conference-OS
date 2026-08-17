/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { loadPastTalkExamples } from '@/lib/cfp-past-talks';
import { resolveCfpPublicCopy } from '@/lib/cfp-public-copy';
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

  const copy = resolveCfpPublicCopy({
    cfpOpen: event.cfpOpen,
    cfpCloseDate: event.cfpCloseDate,
    now: new Date(),
  });

  if (copy.state !== 'open') {
    return (
      <div className="min-h-screen bg-gray-50 py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-8 text-center">
            <AlertCircle className="mx-auto mb-4 h-12 w-12 text-yellow-600" />
            <h1 className="text-2xl font-bold text-yellow-900 mb-2">
              {copy.heading}
            </h1>
            {copy.showInterestList && (
              <p className="text-yellow-800">
                Want a heads-up when it opens?{' '}
                <Link
                  href={`/events/${event.slug}/speak`}
                  className="font-semibold text-nebula-700 underline hover:text-nebula-800"
                >
                  Join the speaker interest list
                </Link>
                .
              </p>
            )}
            <p
              className={
                copy.showInterestList
                  ? 'text-sm text-yellow-700 mt-2'
                  : 'text-yellow-800'
              }
            >
              {copy.body}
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
      statusLine={copy.body}
    />
  );
}
