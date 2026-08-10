/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';

interface ConfirmPageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ id?: string; emailSent?: string }>;
}

export default async function MediaPartnerConfirmPage({
  params,
  searchParams,
}: ConfirmPageProps) {
  const { eventSlug } = await params;
  const { emailSent } = await searchParams;
  const emailFailed = emailSent === '0';

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-xl mx-auto">
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700 text-center">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-3">
            Application received
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mb-6">
            Thanks for applying to be a media partner. Our team will review
            your request
            {emailFailed
              ? '. We could not send a confirmation email right now — please check your spam folder later or contact the organizer if you need a status update.'
              : ' and email you with a decision.'}
          </p>
          <Link
            href={`/events/${eventSlug}`}
            className="inline-flex items-center justify-center rounded-lg bg-nebula-600 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-700"
          >
            Back to event
          </Link>
        </div>
      </div>
    </div>
  );
}
