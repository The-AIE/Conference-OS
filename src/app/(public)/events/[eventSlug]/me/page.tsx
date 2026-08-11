/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { requireAuth, getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { buildOnboardingPassSummary } from '@/lib/attendee-onboarding';
import {
  isProfileCompleteEnough,
  karmaScore,
  listActiveKarmaActivities,
  tryAwardKarma,
} from '@/lib/karma';
import { KarmaDefinitions } from '@/components/karma-definitions';
import { Award, Sparkles } from 'lucide-react';
import {
  ACTIVE_SESSION_SIGNUP_STATUSES,
  resolveSessionCapacity,
} from '@/lib/session-signups';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';
import { loadMorningBriefForUser } from '@/lib/morning-brief-data';
import { buildAttendeeSuccessChecklist } from '@/lib/success-checklists';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import { OnboardingPassCard } from './onboarding-pass';
import { MorningBriefCard } from './morning-brief-card';
import { buildConfirmationUrl } from '@/lib/confirmation-token';

interface AttendeeHomePageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: AttendeeHomePageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Your home · ${event.name}` : 'Your event home',
    robots: { index: false, follow: false },
  };
}

export default async function AttendeeHomePage({
  params,
}: AttendeeHomePageProps) {
  const userId = await requireAuth();
  const user = await getCurrentUser();
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      features: true,
      venue: { select: { name: true, city: true, state: true } },
    },
  });

  if (!event) {
    notFound();
  }

  const directoryEnabled = isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG);

  // Ticket holders may be CONFIRMED or already CHECKED_IN (#73 has_ticket).
  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ['CONFIRMED', 'CHECKED_IN'] },
    },
    include: {
      ticketType: { select: { name: true } },
      directoryProfile: { select: { visible: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!registration) {
    // Signed in but no ticket for this event — send them to register rather
    // than 404 so the route is discoverable from marketing links.
    redirect(`/events/${eventSlug}/register`);
  }

  const [
    profile,
    activeSignupCount,
    capacitySessions,
    morningBrief,
    eventReview,
    eventUpdatesEmailPref,
    score,
    karmaActivities,
  ] = await Promise.all([
      prisma.userProfile.upsert({
        where: { clerkUserId: userId },
        update: {},
        create: { clerkUserId: userId },
      }),
      prisma.sessionSignup.count({
        where: {
          eventId: event.id,
          OR: [
            { clerkUserId: userId },
            { email: { equals: registration.email, mode: 'insensitive' } },
          ],
          status: { in: [...ACTIVE_SESSION_SIGNUP_STATUSES] },
        },
      }),
      prisma.session.findMany({
        where: { eventId: event.id },
        select: {
          capacityOverride: true,
          room: { select: { capacity: true } },
        },
        take: 200,
      }),
      // #68 / B27: role-aware morning brief (shown only on event days).
      loadMorningBriefForUser({
        eventSlug: event.slug,
        clerkUserId: userId,
        email: registration.email,
        name:
          [registration.firstName, registration.lastName]
            .filter(Boolean)
            .join(' ') ||
          user?.firstName ||
          null,
        siteRole: user?.role ?? null,
      }),
      prisma.eventReview.findFirst({
        where: {
          eventId: event.id,
          OR: [
            { registrationId: registration.id },
            { clerkUserId: userId },
          ],
        },
        select: { id: true },
      }),
      // Explicit opt-in row for event_updates on email (alert_prefs rule).
      prisma.commPreference.findFirst({
        where: {
          email: { equals: registration.email, mode: 'insensitive' },
          channel: 'email',
          category: 'event_updates',
          optedIn: true,
        },
        select: { id: true },
      }),
      karmaScore(userId),
      listActiveKarmaActivities(),
    ]);

  // Capacity-limited = at least one session with a positive resolved capacity.
  const hasCapacityLimitedSessions = capacitySessions.some(
    (s) => resolveSessionCapacity(s.capacityOverride, s.room?.capacity) != null
  );

  // Best-effort karma when profile already looks complete (e.g. filled before
  // this event). Never blocks the page.
  let displayScore = score;
  if (isProfileCompleteEnough(profile)) {
    const awarded = await tryAwardKarma(userId, 'profile_complete', {
      eventId: event.id,
      metadata: { source: 'attendee_home' },
    });
    // CodeRabbit review, #1134/#1297: `score` was queried before this
    // award, so a first-render profile_complete grant showed a stale
    // total until the next request. Re-fetch on award so the card
    // reflects it immediately.
    if (awarded?.awarded) {
      displayScore = await karmaScore(userId);
    }
  }

  // #73: supersedes #53 onboarding panel with before/during/after success list.
  const checklist = buildAttendeeSuccessChecklist({
    eventSlug: event.slug,
    registrationId: registration.id,
    profile: {
      bio: profile.bio,
      workplace: profile.workplace,
      jobTitle: profile.jobTitle,
      city: profile.city,
      state: profile.state,
    },
    registration: {
      status: registration.status,
      emailVerifiedAt: registration.emailVerifiedAt,
      phoneVerifiedAt: registration.phoneVerifiedAt,
      phone: registration.phone,
      smsConsent: registration.smsConsent,
      checkInAt: registration.checkInAt,
    },
    activeSessionSignupCount: activeSignupCount,
    hasCapacityLimitedSessions,
    directoryEnabled,
    directoryVisible: registration.directoryProfile?.visible ?? false,
    hasEventUpdatesEmailOptIn: eventUpdatesEmailPref != null,
    hasEventReview: eventReview != null,
  });

  const pass = buildOnboardingPassSummary({
    event: {
      name: event.name,
      slug: event.slug,
      startDate: event.startDate,
      endDate: event.endDate,
      venue: event.venue,
    },
    registration: {
      id: registration.id,
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      status: registration.status,
      qrCode: registration.qrCode,
      emailVerifiedAt: registration.emailVerifiedAt,
      phoneVerifiedAt: registration.phoneVerifiedAt,
    },
    ticketTypeName: registration.ticketType.name,
  });

  const firstName =
    registration.firstName?.trim() ||
    user?.firstName?.trim() ||
    'there';

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Attendee home
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Welcome, {firstName}
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600 sm:text-lg">
            You&apos;re registered for{' '}
            <span className="font-semibold text-gray-900">{event.name}</span>.
            Use your pass and checklist below to get ready for the event.
          </p>
        </header>

        <div className="space-y-6">
          {morningBrief ? <MorningBriefCard brief={morningBrief} /> : null}

          <section
            aria-labelledby="me-karma-heading"
            className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          >
            <h2
              id="me-karma-heading"
              className="flex items-center gap-2 text-lg font-semibold text-gray-900"
            >
              <Award className="h-5 w-5 text-amber-500" aria-hidden="true" />
              Your karma
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Points you earn across your events — profile, sessions,
              shares, referrals, and more. Open the ? next to each activity
              for the official point value.
            </p>
            <p className="mt-3 inline-flex items-center gap-1.5 text-2xl font-bold tabular-nums text-gray-900">
              <Sparkles className="h-5 w-5 text-amber-500" aria-hidden="true" />
              {displayScore}
              <span className="ml-1 text-sm font-medium text-gray-500">
                total
              </span>
            </p>
            <KarmaDefinitions activities={karmaActivities} className="mt-4" />
          </section>

          <OnboardingPassCard pass={pass} />

          {/* #421: personal agenda is a first-class surface off the #53 home. */}
          <section
            aria-labelledby="my-agenda-home-heading"
            className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2
                  id="my-agenda-home-heading"
                  className="text-lg font-semibold text-gray-900"
                >
                  My agenda
                </h2>
                <p className="mt-1 text-sm text-gray-600">
                  {activeSignupCount > 0
                    ? `You have ${activeSignupCount} session${
                        activeSignupCount === 1 ? '' : 's'
                      } reserved — view times, rooms, and speakers.`
                    : 'Build your day from the schedule. Reserved sessions show up on your personal agenda.'}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                <Link
                  href={`/events/${eventSlug}/me/agenda`}
                  className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
                >
                  {activeSignupCount > 0 ? 'Open my agenda' : 'View agenda'}
                </Link>
                <Link
                  href={`/events/${eventSlug}/schedule`}
                  className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
                >
                  Browse schedule
                </Link>
              </div>
            </div>
          </section>

          <SuccessChecklistPanel checklist={checklist} />
        </div>

        <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:justify-center sm:flex-wrap">
          <Link
            href={`/events/${eventSlug}`}
            className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
          >
            Event page
          </Link>
          {directoryEnabled && (
            <>
              <Link
                href={`/events/${eventSlug}/directory`}
                className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Browse directory
              </Link>
              <Link
                href={`/events/${eventSlug}/me/directory`}
                className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Directory settings
              </Link>
            </>
          )}
          <Link
            href={`/events/${eventSlug}/me/messages`}
            className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
          >
            Messages
          </Link>
          <Link
            href={`/events/${eventSlug}/privacy`}
            className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
          >
            Privacy &amp; sponsor sharing
          </Link>
          <Link
            href={buildConfirmationUrl(eventSlug, registration.id)}
            className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
          >
            View confirmation
          </Link>
        </div>
      </div>
    </main>
  );
}
