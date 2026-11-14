/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { resolveEventAccessGate } from '@/lib/event-access-server';
import { tzDateTimeWithZone, tzShiftRange } from '@/lib/format-time';
import { createLogger } from '@/lib/logger';
import { eventPageTitle } from '@/lib/page-title';
import type { PublicVolunteerProgramDto } from '@/lib/volunteer-program-core';
import { getPublicVolunteerProgram } from '@/lib/volunteer-program-service';
import { countActiveSignups } from '@/lib/volunteers-core';
import VolunteerInterestForm from './volunteer-interest-form';
import VolunteerSignupClient from './volunteer-signup-client';

interface VolunteersPublicPageProps {
  params: Promise<{ eventSlug: string }>;
}

const log = createLogger('public-volunteers-page');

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
    title: event ? eventPageTitle('Volunteer', event.name) : 'Volunteer',
  };
}

function closureCopy(program: PublicVolunteerProgramDto, now: Date): string {
  if (!program.signupOpen) {
    return 'Volunteer interest applications are closed.';
  }
  if (
    program.deadline &&
    new Date(program.deadline).getTime() <= now.getTime()
  ) {
    return 'The volunteer interest deadline has passed.';
  }
  return 'Volunteer interest is not open.';
}

export default async function VolunteersPublicPage({
  params,
}: VolunteersPublicPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      startDate: true,
      endDate: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event) {
    notFound();
  }

  // The layout also gates, but this page must not depend on that order.
  // The hash stays in this server function and is never passed to a client.
  const gate = await resolveEventAccessGate({
    visibility: event.visibility,
    accessPasswordHash: event.accessPasswordHash,
    eventSlug: event.slug,
    isAccessPath: false,
  });
  if (!gate.allowed) {
    redirect(`/events/${event.slug}/access`);
  }

  const needs = await prisma.volunteerNeed.findMany({
    where: { eventId: event.id, isPublished: true },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    include: {
      signups: {
        where: { status: { in: ['SIGNED_UP', 'CONFIRMED'] } },
        select: { status: true },
      },
    },
  });

  let program: PublicVolunteerProgramDto | null = null;
  try {
    const loaded = await getPublicVolunteerProgram(event.id);
    if (loaded.ok) {
      program = loaded.value;
    } else {
      log.error('public volunteer program unavailable', undefined, {
        eventId: event.id,
        code: loaded.code,
      });
    }
  } catch (error) {
    log.error('public volunteer program failed', error, { eventId: event.id });
  }

  const timezone = event.timezone || 'America/New_York';
  const interestEnabled = program?.enabled === true;
  const accepting = program?.acceptingApplications === true;
  const showNeeds = needs.length > 0;

  if (!interestEnabled && !showNeeds) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">
            Volunteers
          </h1>
          <p className="mt-4 text-slate-600 dark:text-slate-300">
            There are no open volunteer opportunities for {event.name} right
            now.
          </p>
          <Link
            href={`/events/${event.slug}`}
            className="mt-8 inline-block font-medium text-nebula-600 hover:underline dark:text-nebula-400"
          >
            Back to event
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:px-8">
        <header className="mb-10 text-center">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white sm:text-4xl">
            Volunteer at {event.name}
          </h1>
        </header>

        {/* Saved interest terms are not the terms of a published need. */}
        {interestEnabled && program?.intro ? (
          <p className="mb-8 whitespace-pre-wrap text-slate-700 dark:text-slate-300">
            {program.intro}
          </p>
        ) : null}

        {interestEnabled && program?.eligibility ? (
          <section className="mb-8 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Eligibility
            </h2>
            <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
              {program.eligibility}
            </p>
          </section>
        ) : null}

        {interestEnabled && program && program.benefits.length > 0 ? (
          <section
            className="mb-8 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800"
            aria-labelledby="volunteer-offers-heading"
          >
            <h2
              id="volunteer-offers-heading"
              className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              Configured offers
            </h2>
            <ul className="mt-3 space-y-3">
              {program.benefits.map((benefit) => (
                <li key={benefit.id}>
                  <p className="text-sm font-medium text-slate-900 dark:text-white">
                    {benefit.label}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">
                    {benefit.conditions}
                  </p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
              An organizer confirms each offer. Applying does not issue a pass.
            </p>
          </section>
        ) : null}

        {interestEnabled && program?.deadline ? (
          <p className="mb-8 text-sm text-slate-700 dark:text-slate-300">
            <span className="font-medium text-slate-900 dark:text-white">
              Interest deadline:
            </span>{' '}
            {tzDateTimeWithZone(program.deadline, timezone)}
          </p>
        ) : null}

        {accepting && program ? (
          <VolunteerInterestForm
            eventSlug={event.slug}
            interests={program.interests}
            waiver={program.waiver}
          />
        ) : null}

        {interestEnabled && program && !accepting ? (
          <p
            role="status"
            className="rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            {closureCopy(program, new Date())}
          </p>
        ) : null}

        {showNeeds ? (
          <div className={accepting || interestEnabled ? 'mt-10' : undefined}>
            <VolunteerSignupClient
              eventSlug={event.slug}
              eventName={event.name}
              timezone={timezone}
              needs={needs.map((need) => ({
                id: need.id,
                title: need.title,
                description: need.description,
                slotsNeeded: need.slotsNeeded,
                location: need.location,
                startTime: need.startTime ? need.startTime.toISOString() : null,
                endTime: need.endTime ? need.endTime.toISOString() : null,
                shiftLabel: tzShiftRange(need.startTime, need.endTime, timezone),
                activeCount: countActiveSignups(need.signups),
              }))}
            />
          </div>
        ) : null}

        <Link
          href={`/events/${event.slug}`}
          className="mt-10 inline-block font-medium text-nebula-600 hover:underline dark:text-nebula-400"
        >
          Back to event
        </Link>
      </div>
    </div>
  );
}
