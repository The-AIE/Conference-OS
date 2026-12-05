/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentUser, requireAuth } from '@/lib/auth';
import {
  getOrCreateDisplayableConnectToken,
  type DirectoryConnectDb,
} from '@/lib/directory-connect';
import {
  getOrCreateDirectoryOwnerView,
  type DirectoryProfileDb,
} from '@/lib/directory-profile';
import { prisma } from '@/lib/db';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { qrCodeSvg } from '@/lib/qr-svg';
import { DirectorySettingsClient } from './directory-settings-client';
import { DirectoryQrCard } from './qr-card';

interface DirectorySettingsPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: DirectorySettingsPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Directory settings · ${event.name}` : 'Directory settings',
    robots: { index: false, follow: false },
  };
}

export default async function DirectorySettingsPage({
  params,
}: DirectorySettingsPageProps) {
  const userId = await requireAuth();
  const user = await getCurrentUser();
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      features: true,
    },
  });

  if (!event) {
    notFound();
  }

  // Return 404 for directory settings when the feature is disabled; do not expose a teaser surface.
  if (!isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG)) {
    notFound();
  }

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });

  if (!registration) {
    redirect(`/events/${eventSlug}/register`);
  }

  const db = prisma as unknown as DirectoryProfileDb;
  const profile = await getOrCreateDirectoryOwnerView(registration.id, db, {
    oauthAvatarUrl: user?.imageUrl ?? null,
  });

  if (!profile) {
    notFound();
  }

  const connect = await getOrCreateDisplayableConnectToken(
    prisma as unknown as DirectoryConnectDb,
    {
      eventId: event.id,
      eventSlug: event.slug,
      registrationId: registration.id,
    }
  );
  const qrSvg = qrCodeSvg(connect.connectUrl, { size: 200 });

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <nav className="mb-6 text-sm">
          <Link
            href={`/events/${eventSlug}/me`}
            className="font-medium text-nebula-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          >
            ← Attendee home
          </Link>
        </nav>

        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Privacy-first directory
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Directory settings
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600 sm:text-lg">
            Control whether you appear at {event.name}, which fields show, and
            who may contact you. Nothing is public until you opt in.
          </p>
        </header>

        <div className="space-y-8">
          <DirectoryQrCard
            eventSlug={event.slug}
            connectUrl={connect.connectUrl}
            qrSvg={qrSvg}
            profileVisible={profile.visible}
          />

          <DirectorySettingsClient
            eventSlug={event.slug}
            eventName={event.name}
            profile={profile}
            oauthAvatarUrl={user?.imageUrl ?? null}
          />
        </div>
      </div>
    </main>
  );
}
