/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import MediaApplyForm from './media-apply-form';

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
      ? `Media credentials — ${event.name}`
      : 'Media credentials application',
  };
}

export default async function MediaApplicationPage({ params }: ApplyPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, demoMode: true },
  });

  if (!event) {
    notFound();
  }

  // actions.ts's assertNotDemoEventBySlug() categorically rejects
  // submission for a demo event outside the form's normal validation-error
  // flow — an applicant could previously fill out the entire form only to
  // hit a generic failure on submit. Show an explicit read-only notice
  // instead of the live form for a demo event (#791 round 2 MEDIUM
  // finding).
  if (event.demoMode) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700">
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">
              Media credentials application
            </h1>
            <p className="text-slate-600 dark:text-slate-400">
              This event is running in demo mode. Media credential
              applications cannot be submitted here — check back once the
              event is live, or contact the organizer directly.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return <MediaApplyForm eventSlug={eventSlug} />;
}
