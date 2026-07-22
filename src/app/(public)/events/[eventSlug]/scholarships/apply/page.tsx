/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import ScholarshipApplyForm from './scholarship-apply-form';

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
    title: event ? `Apply for Scholarship — ${event.name}` : 'Scholarship Application',
  };
}

export default async function ScholarshipApplicationPage({
  params,
}: ApplyPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      scholarshipOpen: true,
    },
  });

  if (!event) {
    notFound();
  }

  if (!event.scholarshipOpen) {
    return (
      <main className="flex min-h-[70vh] items-center bg-gradient-to-b from-slate-50 to-white px-4 py-16 dark:from-slate-950 dark:to-slate-900 sm:px-6">
        <section
          aria-labelledby="scholarship-closed-heading"
          className="mx-auto w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-12"
          data-testid="scholarship-apply-closed"
        >
          <p className="text-sm font-semibold uppercase tracking-wider text-nebula-700 dark:text-nebula-400">
            {event.name}
          </p>
          <h1
            id="scholarship-closed-heading"
            className="mt-2 text-3xl font-bold text-slate-900 dark:text-white"
          >
            Scholarship applications are closed
          </h1>
          <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-slate-600 dark:text-slate-300">
            This event is not accepting scholarship applications right now. Check
            the scholarships page for updates, or return to the event overview.
          </p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              href={`/events/${eventSlug}/scholarships`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 font-semibold text-white transition-colors hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800"
            >
              Back to scholarships
            </Link>
            <Link
              href={`/events/${eventSlug}`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-5 py-2.5 font-semibold text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 dark:border-slate-600 dark:bg-slate-700 dark:text-white dark:hover:bg-slate-600 dark:focus-visible:ring-offset-slate-800"
            >
              View event overview
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return <ScholarshipApplyForm eventSlug={eventSlug} />;
}
