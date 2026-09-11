/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { karmaScore } from '@/lib/karma';
import {
  hasSignupKarmaStep,
  listSignupKarmaActivities,
} from '@/lib/karma-signup';
import {
  readMeetupLinkForUser,
  toMeetupLinkPublicView,
} from '@/lib/meetup-member-link';
import { isMeetupProConfigured } from '@/lib/meetup';
import { buildConfirmationUrl } from '@/lib/confirmation-token';
import { confirmationPathForToken } from '@/lib/registration-next-path';
import type { MeetupLinkCardInitial } from '@/components/meetup-link-card';
import { KarmaGrowStepClient } from './karma-step-client';

interface KarmaStepPageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{
    token?: string;
    registrationId?: string;
  }>;
}

export async function generateMetadata({ params }: KarmaStepPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Grow your karma · ${event.name}` : 'Grow your karma',
    robots: { index: false, follow: false },
  };
}

export default async function KarmaSignupStepPage({
  params,
  searchParams,
}: KarmaStepPageProps) {
  const { eventSlug } = await params;
  const { token, registrationId } = await searchParams;

  const [event, organization] = await Promise.all([
    prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true, slug: true },
    }),
    prisma.organization.findFirst({
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  if (!event) notFound();

  const confirmationHref = token
    ? confirmationPathForToken(event.slug, token)
    : registrationId
      ? buildConfirmationUrl(event.slug, registrationId)
      : `/events/${event.slug}/confirmation`;

  // Anonymous registrants have no karma account to grow (score, activities,
  // and the Meetup link are all account-scoped) and public event
  // registration must never require a Clerk login. Skip straight to
  // confirmation instead of gating registration behind a sign-in wall.
  const user = await getCurrentUser();
  if (!user) {
    redirect(confirmationHref);
  }
  const clerkUserId = user.id;

  // Zero enabled actions ⇒ skip the empty page entirely.
  const showStep = await hasSignupKarmaStep({
    organizationId: organization?.id ?? null,
  });
  if (!showStep) {
    redirect(confirmationHref);
  }

  const [activities, score, meetupLinkState] = await Promise.all([
    listSignupKarmaActivities({
      clerkUserId,
      organizationId: organization?.id ?? null,
    }),
    karmaScore(clerkUserId),
    readMeetupLinkForUser(clerkUserId),
  ]);

  if (activities.length === 0) {
    redirect(confirmationHref);
  }

  const meetupView = toMeetupLinkPublicView(
    meetupLinkState,
    isMeetupProConfigured()
  );
  const meetupInitial: MeetupLinkCardInitial = {
    proConfigured: meetupView.proConfigured,
    displayConsent: meetupView.displayConsent,
    profileUrlInput: meetupView.profileUrlInput,
    showOnProfile: meetupView.showOnProfile,
    isGroupMember: meetupView.isGroupMember,
    profileUrl: meetupView.profileUrl,
    meetupsAttended: meetupView.meetupsAttended,
    lastSyncedAt: meetupView.lastSyncedAt,
  };

  return (
    <div className="min-h-screen bg-gray-50 px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-nebula-600">
          {event.name}
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
          You&apos;re registered — grow your karma
        </h1>
        <p className="mt-2 text-sm text-gray-600">
          Optional community actions. Skip anytime — you can finish these later
          from{' '}
          <Link
            href="/profile"
            className="font-medium text-nebula-700 underline-offset-2 hover:underline"
          >
            your profile
          </Link>
          .
        </p>

        <div className="mt-8">
          <KarmaGrowStepClient
            activities={activities}
            initialScore={score}
            meetupInitial={meetupInitial}
            email={user?.email ?? null}
            eventId={event.id}
            eventSlug={event.slug}
            continueHref={confirmationHref}
            profileHref="/profile"
          />
        </div>
      </div>
    </div>
  );
}
