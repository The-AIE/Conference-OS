/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import {
  CalendarDays,
  Clock,
  MapPin,
  UserRound,
} from 'lucide-react';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { allTimesInZoneLabel, tzTimeWithZone } from '@/lib/format-time';
import {
  AGENDA_SIGNUP_STATUSES,
  groupAgendaByDay,
  projectAgendaItems,
  type AgendaSessionInput,
} from '@/lib/my-agenda';

interface MyAgendaPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: MyAgendaPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `My agenda · ${event.name}` : 'My agenda',
    robots: { index: false, follow: false },
  };
}

export default async function MyAgendaPage({ params }: MyAgendaPageProps) {
  const userId = await requireAuth();
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      startDate: true,
    },
  });

  if (!event) {
    notFound();
  }

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: 'CONFIRMED',
    },
    select: { id: true, email: true },
    orderBy: { createdAt: 'desc' },
  });

  if (!registration) {
    redirect(`/events/${eventSlug}/register`);
  }

  const signupRows = await prisma.sessionSignup.findMany({
    where: {
      eventId: event.id,
      status: { in: [...AGENDA_SIGNUP_STATUSES] },
      OR: [
        { clerkUserId: userId },
        { email: { equals: registration.email, mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      status: true,
      session: {
        select: {
          id: true,
          title: true,
          startTime: true,
          endTime: true,
          sessionType: true,
          speakerName: true,
          room: { select: { name: true } },
          track: { select: { name: true, color: true } },
          speakers: {
            select: { name: true, displayOrder: true },
            orderBy: { displayOrder: 'asc' },
          },
        },
      },
    },
    orderBy: { session: { startTime: 'asc' } },
  });

  const projected: AgendaSessionInput[] = signupRows.map((row) => ({
    signupId: row.id,
    status: row.status,
    session: row.session,
  }));
  const items = projectAgendaItems(projected);
  const days = groupAgendaByDay(items, event.timezone);
  const timezoneLabel = allTimesInZoneLabel(event.timezone, event.startDate);

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <nav className="mb-6 text-sm text-gray-600" aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link
                href={`/events/${eventSlug}/me`}
                className="font-medium text-nebula-700 hover:text-nebula-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 rounded"
              >
                Attendee home
              </Link>
            </li>
            <li aria-hidden="true" className="text-gray-400">
              /
            </li>
            <li className="font-medium text-gray-900">My agenda</li>
          </ol>
        </nav>

        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Personal schedule
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            My agenda
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600 sm:text-lg">
            Sessions you&apos;ve reserved for{' '}
            <span className="font-semibold text-gray-900">{event.name}</span>.
            <span className="mt-1 block text-sm text-gray-500">
              {timezoneLabel}
            </span>
          </p>
        </header>

        {items.length === 0 ? (
          <section
            className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center shadow-sm"
            aria-labelledby="agenda-empty-heading"
          >
            <CalendarDays
              className="mx-auto h-10 w-10 text-gray-400"
              aria-hidden="true"
            />
            <h2
              id="agenda-empty-heading"
              className="mt-4 text-lg font-semibold text-gray-900"
            >
              No sessions on your agenda yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-gray-600">
              Browse the schedule and reserve a seat for workshops or
              capacity-limited talks. They&apos;ll show up here, ordered by
              day and time.
            </p>
            <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Link
                href={`/events/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Browse the schedule
              </Link>
              <Link
                href={`/events/${eventSlug}/me`}
                className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Back to attendee home
              </Link>
            </div>
          </section>
        ) : (
          <div className="space-y-8">
            <p className="text-sm text-gray-600" aria-live="polite">
              {items.length} session{items.length === 1 ? '' : 's'} reserved
              {items.some((i) => i.status === 'WAITLISTED')
                ? ' (includes waitlist)'
                : ''}
              .
            </p>

            {days.map((day) => (
              <section
                key={day.dayKey}
                aria-labelledby={`agenda-day-${day.dayKey}`}
                className="space-y-3"
              >
                <h2
                  id={`agenda-day-${day.dayKey}`}
                  className="text-sm font-semibold uppercase tracking-wide text-gray-700"
                >
                  {day.dayLabel}
                </h2>
                <ul className="space-y-3" role="list">
                  {day.items.map((item) => (
                    <li key={item.signupId}>
                      <Link
                        href={`/events/${eventSlug}/schedule/${item.sessionId}`}
                        className="block rounded-xl border border-gray-200 bg-white p-5 shadow-sm transition-colors hover:border-nebula-300 hover:bg-nebula-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
                        data-testid="agenda-session-card"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h3 className="text-base font-semibold text-gray-900 sm:text-lg">
                            {item.title}
                          </h3>
                          <span
                            className={
                              item.status === 'SIGNED_UP'
                                ? 'rounded-full bg-green-50 px-2.5 py-0.5 text-xs font-medium text-green-800'
                                : 'rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900'
                            }
                          >
                            {item.status === 'SIGNED_UP'
                              ? 'Signed up'
                              : 'Waitlisted'}
                          </span>
                        </div>

                        <dl className="mt-3 grid gap-2 text-sm text-gray-600 sm:grid-cols-2">
                          <div className="flex items-start gap-2">
                            <Clock
                              className="mt-0.5 h-4 w-4 shrink-0 text-gray-400"
                              aria-hidden="true"
                            />
                            <div>
                              <dt className="sr-only">Time</dt>
                              <dd>
                                {tzTimeWithZone(item.startTime, event.timezone)}
                                {' – '}
                                {tzTimeWithZone(item.endTime, event.timezone)}
                              </dd>
                            </div>
                          </div>
                          {item.roomName ? (
                            <div className="flex items-start gap-2">
                              <MapPin
                                className="mt-0.5 h-4 w-4 shrink-0 text-gray-400"
                                aria-hidden="true"
                              />
                              <div>
                                <dt className="sr-only">Room</dt>
                                <dd>{item.roomName}</dd>
                              </div>
                            </div>
                          ) : null}
                          {item.speakerLabel ? (
                            <div className="flex items-start gap-2 sm:col-span-2">
                              <UserRound
                                className="mt-0.5 h-4 w-4 shrink-0 text-gray-400"
                                aria-hidden="true"
                              />
                              <div>
                                <dt className="sr-only">Speaker</dt>
                                <dd>{item.speakerLabel}</dd>
                              </div>
                            </div>
                          ) : null}
                        </dl>

                        {item.trackName ? (
                          <span
                            className="mt-3 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold text-white"
                            style={{
                              backgroundColor: item.trackColor || '#307fe2',
                            }}
                          >
                            {item.trackName}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:justify-center">
              <Link
                href={`/events/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Add more from the schedule
              </Link>
              <Link
                href={`/events/${eventSlug}/me`}
                className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 text-sm font-semibold text-gray-700 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2"
              >
                Attendee home
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
