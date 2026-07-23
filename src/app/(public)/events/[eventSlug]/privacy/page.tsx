/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentUser, requireAuth } from '@/lib/auth';
import { buildSignInUrl } from '@/lib/auth-redirect';
import { prisma } from '@/lib/db';
import {
  buildSponsorConsentText,
  getSponsorConsentStatus,
  SPONSOR_CONSENT_VERSION,
} from '@/lib/sponsor-consent';
import { PrivacyControls } from './privacy-controls';

interface PrivacyPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: PrivacyPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Privacy · ${event.name}` : 'Privacy',
    robots: { index: false, follow: false },
  };
}

export default async function EventPrivacyPage({ params }: PrivacyPageProps) {
  const { eventSlug } = await params;
  const returnPath = `/events/${eventSlug}/privacy`;
  await requireAuth(returnPath);
  const user = await getCurrentUser();
  if (!user) redirect(buildSignInUrl(returnPath));
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      OR: [
        { clerkUserId: user.id },
        ...(user.email
          ? [{ email: { equals: user.email, mode: 'insensitive' as const } }]
          : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      email: true,
      clerkUserId: true,
      firstName: true,
      status: true,
    },
  });

  const consentText = buildSponsorConsentText(event.name);
  const status = registration
    ? await getSponsorConsentStatus(prisma, {
        eventId: event.id,
        attendeeEmail: registration.email,
        clerkUserId: registration.clerkUserId ?? user.id,
      })
    : { active: false, latest: null, status: 'none' as const };

  return (
    <main className="mx-auto max-w-2xl px-4 py-12 text-gray-900">
      <p className="text-sm text-gray-500">
        <Link
          href={`/events/${event.slug}`}
          className="underline hover:text-gray-800"
        >
          {event.name}
        </Link>
        {' · '}
        Privacy choices
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight">
        Your data &amp; sponsor sharing
      </h1>
      <p className="mt-3 text-gray-600">
        Manage whether this event may share your registration details with
        sponsors. Choices are recorded with the exact disclosure text and
        version for your records.
      </p>

      {!registration ? (
        <div className="mt-8 rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          <p className="font-medium">No registration found</p>
          <p className="mt-2">
            Sign in with the account you registered with, or{' '}
            <Link
              href={`/events/${event.slug}/register`}
              className="underline"
            >
              register for {event.name}
            </Link>{' '}
            first. Historical attendees are not opted in automatically.
          </p>
        </div>
      ) : (
        <div className="mt-8 space-y-4">
          <p className="text-sm text-gray-600">
            Managing choices for{' '}
            <span className="font-medium text-gray-900">
              {registration.email}
            </span>
            {registration.firstName ? ` (${registration.firstName})` : ''}.
          </p>
          <PrivacyControls
            eventSlug={event.slug}
            eventName={event.name}
            consentText={consentText}
            consentVersion={SPONSOR_CONSENT_VERSION}
            status={status.status}
            grantedAt={status.latest?.grantedAt?.toISOString() ?? null}
            withdrawnAt={status.latest?.withdrawnAt?.toISOString() ?? null}
          />
        </div>
      )}

      <p className="mt-8 text-sm text-gray-500">
        <Link href={`/events/${event.slug}/me`} className="underline">
          Back to your event home
        </Link>
        {' · '}
        <Link href={`/events/${event.slug}/policies`} className="underline">
          Event policies
        </Link>
      </p>
    </main>
  );
}
