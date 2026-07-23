/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { prisma } from '@/lib/db';
import {
  resolveScholarshipConfirmState,
  scholarshipEventHref,
} from '@/lib/scholarship-confirm';

interface ConfirmPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
  searchParams?: Promise<{
    id?: string | string[];
  }>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export default async function ConfirmationPage({
  params,
  searchParams,
}: ConfirmPageProps) {
  const { eventSlug } = await params;
  const resolvedSearch = searchParams ? await searchParams : undefined;
  const applicationId = firstParam(resolvedSearch?.id);

  const gate = resolveScholarshipConfirmState({
    eventSlug,
    applicationId,
  });

  // Verify the application exists for this event before celebrating.
  let verified = false;
  if (gate.kind === 'success') {
    const application = await prisma.scholarshipApplication.findFirst({
      where: {
        id: gate.applicationId,
        event: { slug: gate.eventSlug },
      },
      select: { id: true },
    });
    verified = Boolean(application);
  }

  const showSuccess = gate.kind === 'success' && verified;
  const slug = gate.eventSlug;

  if (!showSuccess) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700 text-center">
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-4">
              No application found
            </h1>
            <p className="text-lg text-slate-600 dark:text-slate-300 mb-6">
              We couldn&apos;t find a scholarship application for this page.
              Submit a new application to continue.
            </p>
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              {slug ? (
                <>
                  <Link
                    href={scholarshipEventHref(slug, '/scholarships/apply')}
                    className="inline-block bg-nebula-500 hover:bg-nebula-600 text-white font-semibold py-3 px-8 rounded-lg transition-colors"
                  >
                    Apply here
                  </Link>
                  <Link
                    href={scholarshipEventHref(slug)}
                    className="inline-block bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-900 dark:text-white font-semibold py-3 px-8 rounded-lg transition-colors"
                  >
                    Back to Event
                  </Link>
                </>
              ) : (
                <Link
                  href="/"
                  className="inline-block bg-nebula-500 hover:bg-nebula-600 text-white font-semibold py-3 px-8 rounded-lg transition-colors"
                >
                  Go home
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-2xl mx-auto">
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700 text-center">
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center">
              <svg
                className="w-8 h-8 text-green-600 dark:text-green-400"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            </div>
          </div>

          <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-4">
            Application Submitted!
          </h1>

          <p className="text-lg text-slate-600 dark:text-slate-300 mb-6">
            Thank you for your scholarship application. We&apos;ve received it
            and will review it carefully.
          </p>

          <div className="bg-nebula-50 dark:bg-blue-900/20 border border-nebula-200 dark:border-blue-900 rounded-lg p-6 mb-8">
            <p className="text-slate-700 dark:text-slate-300 font-medium mb-2">
              What happens next?
            </p>
            <p className="text-slate-600 dark:text-slate-400 text-sm">
              We review applications on a rolling basis and typically respond
              within 5 business days. You&apos;ll receive an email update at the
              address you provided with our decision.
            </p>
          </div>

          <div className="space-y-3 mb-8">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              In the meantime, you can:
            </p>
            <ul className="text-sm text-slate-600 dark:text-slate-400 space-y-2">
              <li>• Check out the conference schedule and agenda</li>
              <li>• Follow us on social media for updates</li>
              <li>• Reach out if you have any questions</li>
            </ul>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href={scholarshipEventHref(slug)}
              className="inline-block bg-nebula-500 hover:bg-nebula-600 dark:bg-nebula-500 dark:hover:bg-nebula-500 text-white font-semibold py-3 px-8 rounded-lg transition-colors"
            >
              Back to Event
            </Link>
            <Link
              href={scholarshipEventHref(slug, '/scholarships')}
              className="inline-block bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-900 dark:text-white font-semibold py-3 px-8 rounded-lg transition-colors"
            >
              View All Scholarships
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
