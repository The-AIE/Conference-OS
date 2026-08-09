/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { listMediaPartnerTiersForEvent } from '@/lib/media-partner-tiers';
import MediaPartnerApplyForm from './media-partner-apply-form';

interface ApplyPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event
      ? `Become a media partner — ${event.name}`
      : 'Media partner application',
  };
}

export default async function MediaPartnerApplicationPage({
  params,
}: ApplyPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, demoMode: true },
  });

  if (!event) {
    notFound();
  }

  if (event.demoMode) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700">
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">
              Become a media partner
            </h1>
            <p className="text-slate-600 dark:text-slate-400">
              This event is running in demo mode. Media partner applications
              cannot be submitted here — check back once the event is live, or
              contact the organizer directly.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Read-only: never seed tiers on public GET (spam/contention vector).
  // Organizers seed via the admin media-partners queue or ensure action.
  const tiers = await listMediaPartnerTiersForEvent(event.id);

  if (tiers.length === 0) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700">
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">
              Become a media partner
            </h1>
            <p className="text-slate-600 dark:text-slate-400">
              Media partner applications are not open for this event yet.
              Please check back later or contact the organizer.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <MediaPartnerApplyForm
      eventSlug={eventSlug}
      eventName={event.name}
      tiers={tiers.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
      }))}
    />
  );
}
