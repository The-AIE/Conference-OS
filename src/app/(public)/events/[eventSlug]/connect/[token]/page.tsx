/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export const dynamic = 'force-dynamic';

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentSubject, IdentityUnknownError } from '@/lib/auth';
import { normalizeReturnPath } from '@/lib/auth-redirect';
import {
  areMutualConnections,
  hasDirectedConnection,
  resolveDirectoryConnectToken,
  type DirectoryConnectDb,
} from '@/lib/directory-connect';
import { prisma } from '@/lib/db';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { ConnectClient } from './connect-client';

interface ConnectPageProps {
  params: Promise<{ eventSlug: string; token: string }>;
}

export async function generateMetadata({ params }: ConnectPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Connect · ${event.name}` : 'Connect',
    robots: { index: false, follow: false },
  };
}

export default async function ConnectPage({ params }: ConnectPageProps) {
  const { eventSlug, token: rawTokenParam } = await params;
  const token = decodeURIComponent(rawTokenParam ?? '').trim();

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true, features: true },
  });

  if (!event) {
    notFound();
  }

  // Gate the entire attendee connect surface on the directory feature flag.
  if (!isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG)) {
    notFound();
  }

  let userId: string | null = null;
  try {
    userId = await getCurrentSubject();
  } catch (err) {
    if (err instanceof IdentityUnknownError) {
      const returnPath = `/events/${event.slug}/connect/${encodeURIComponent(token)}`;
      const safeReturnPath = normalizeReturnPath(returnPath);
      redirect(
        safeReturnPath
          ? `/auth-retry?returnPath=${encodeURIComponent(safeReturnPath)}`
          : '/auth-retry'
      );
    }
    throw err;
  }
  const db = prisma as unknown as DirectoryConnectDb;

  let viewerRegistrationId: string | null = null;
  if (userId) {
    const reg = await prisma.registration.findFirst({
      where: {
        eventId: event.id,
        clerkUserId: userId,
        status: { in: ACTIVE_ATTENDEE_STATUSES },
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    viewerRegistrationId = reg?.id ?? null;
  }

  const projectCard = Boolean(viewerRegistrationId);
  const resolved = await resolveDirectoryConnectToken(db, {
    eventId: event.id,
    rawToken: token,
    viewerRegistrationId,
    projectCard,
  });

  if (!resolved.ok) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
        <div className="mx-auto w-full max-w-lg px-4 py-16 sm:px-6">
          <div className="rounded-2xl border border-red-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-xl font-bold text-gray-900">
              Connect link unavailable
            </h1>
            <p className="mt-2 text-sm text-gray-600">{resolved.error}</p>
            <Link
              href={`/events/${event.slug}`}
              className="mt-6 inline-flex items-center justify-center rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50"
            >
              Back to event
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const returnPath = `/events/${event.slug}/connect/${encodeURIComponent(token)}`;
  let viewer:
    | { kind: 'anonymous'; signInUrl: string }
    | { kind: 'no_registration'; registerUrl: string }
    | {
        kind: 'registered';
        isSelf: boolean;
        alreadyConnected: boolean;
        mutual: boolean;
        contactAllowed: boolean;
        messageUrl: string;
      };

  if (!userId) {
    viewer = {
      kind: 'anonymous',
      signInUrl: `/sign-in?redirect_url=${encodeURIComponent(returnPath)}`,
    };
  } else if (!viewerRegistrationId) {
    viewer = {
      kind: 'no_registration',
      registerUrl: `/events/${event.slug}/register`,
    };
  } else {
    const isSelf = viewerRegistrationId === resolved.ownerRegistrationId;
    const [alreadyConnected, mutual] = isSelf
      ? [false, false]
      : await Promise.all([
          hasDirectedConnection(db, {
            eventId: event.id,
            fromRegistrationId: viewerRegistrationId,
            toRegistrationId: resolved.ownerRegistrationId,
          }),
          areMutualConnections(db, {
            eventId: event.id,
            aRegistrationId: viewerRegistrationId,
            bRegistrationId: resolved.ownerRegistrationId,
          }),
        ]);

    viewer = {
      kind: 'registered',
      isSelf,
      alreadyConnected,
      mutual,
      contactAllowed: resolved.card?.contactAllowed === true,
      messageUrl: `/events/${event.slug}/me/messages?to=${encodeURIComponent(resolved.ownerRegistrationId)}`,
    };
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-lg px-4 py-10 sm:px-6 sm:py-14">
        <nav className="mb-6 text-sm">
          <Link
            href={`/events/${event.slug}`}
            className="font-medium text-nebula-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          >
            ← {event.name}
          </Link>
        </nav>

        <header className="mb-6 text-center sm:text-left">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Contact exchange
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
            Connect at {event.name}
          </h1>
        </header>

        <ConnectClient
          eventSlug={event.slug}
          eventName={event.name}
          token={token}
          ownerRegistrationId={
            viewer.kind === 'registered'
              ? resolved.ownerRegistrationId
              : undefined
          }
          card={viewer.kind === 'registered' ? resolved.card : null}
          profileVisible={
            viewer.kind === 'registered' ? resolved.profileVisible : undefined
          }
          viewer={viewer}
        />
      </div>
    </main>
  );
}
