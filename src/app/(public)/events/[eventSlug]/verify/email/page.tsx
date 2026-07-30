/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { CheckCircle2, MailWarning, XCircle } from 'lucide-react';
import { prisma } from '@/lib/db';
import { verifyOutcomeMessage, type VerifyOutcome } from '@/lib/registration-verify';
import { applyEmailVerification } from '@/lib/registration-verify-server';
import { buildConfirmationUrl } from '@/lib/confirmation-token';

interface PageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ token?: string }>;
}

export default async function VerifyEmailPage({
  params,
  searchParams,
}: PageProps) {
  const { eventSlug } = await params;
  const { token } = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  let outcome: VerifyOutcome = 'invalid';
  let registrationId: string | undefined;

  if (event && token?.trim()) {
    const result = await applyEmailVerification({
      token: token.trim(),
      eventSlug,
    });
    outcome = result.outcome;
    registrationId = result.registrationId;
  }

  const success = outcome === 'ok' || outcome === 'already_verified';
  const message = verifyOutcomeMessage('email', outcome);
  const eventName = event?.name ?? 'this event';

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-nebula-50 to-rocket-50 px-4 py-12">
      <div className="w-full max-w-lg rounded-xl bg-white p-8 text-center shadow-lg">
        <div className="mb-6 flex justify-center">
          {success ? (
            <CheckCircle2 className="h-14 w-14 text-green-600" aria-hidden />
          ) : outcome === 'expired' ? (
            <MailWarning className="h-14 w-14 text-amber-600" aria-hidden />
          ) : (
            <XCircle className="h-14 w-14 text-red-600" aria-hidden />
          )}
        </div>
        <h1 className="text-2xl font-bold text-gray-900">
          {success ? 'Email verified' : 'Could not verify email'}
        </h1>
        <p className="mt-3 text-gray-600">{message}</p>
        <p className="mt-2 text-sm text-gray-500">{eventName}</p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          {registrationId && event && (
            <Link
              href={buildConfirmationUrl(event.slug, registrationId)}
              className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600"
            >
              Back to confirmation
            </Link>
          )}
          {event && (
            <Link
              href={`/events/${event.slug}`}
              className="inline-flex items-center justify-center rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50"
            >
              Event page
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
