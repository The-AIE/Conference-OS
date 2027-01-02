/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { loadPastTalkExamples } from '@/lib/cfp-past-talks';
import { resolveCfpPublicPresentation, formatCfpCloseDate } from '@/lib/cfp-public-copy';
import { getEventTypeCapabilities } from '@/lib/event-type';
import { normalizeOptionalDate } from '@/lib/optional-date';
import CfpForm from './cfp-form';
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from "@/lib/event-metadata";

interface CfpPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({ params }: CfpPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: 'Event Not Found' };
  const presentation = resolveCfpPublicPresentation({
    ...event, showCfp: getEventTypeCapabilities(event.eventType).showCfp, now: new Date(),
  });
  const closeDate = normalizeOptionalDate(event.cfpCloseDate);
  const description = presentation.featureOff ? undefined
    : presentation.copy.state === 'open'
      ? `Submit a talk proposal for ${event.name}${closeDate ? ` by ${formatCfpCloseDate(closeDate, event.timezone)}` : ''}.`
      : presentation.copy.state === 'not-open-yet'
        ? `The call for proposals for ${event.name} hasn't opened yet.`
        : `The call for proposals for ${event.name} is closed.`;
  return eventSubpageMetadata(
    event,
    'Call for Proposals',
    '/cfp',
    description
  );
}

export default async function CfpPage({ params }: CfpPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      eventType: true,
      cfpOpen: true,
      cfpCloseDate: true,
      timezone: true,
      status: true,
      endDate: true,
      tracks: {
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      },
    },
  });

  if (!event) notFound();

  const presentation = resolveCfpPublicPresentation({
    showCfp: getEventTypeCapabilities(event.eventType).showCfp,
    cfpOpen: event.cfpOpen,
    cfpCloseDate: event.cfpCloseDate,
    timezone: event.timezone,
    status: event.status,
    endDate: event.endDate,
    now: new Date(),
  });

  if (presentation.featureOff) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-3xl font-bold">{event.name}</h1>
        <Link href={`/events/${event.slug}`} className="mt-8 inline-block underline">Back to event</Link>
      </div>
    );
  }
  const { copy } = presentation;

  if (copy.state !== 'open') {
    return (
      <div className="min-h-screen bg-gray-50 py-12" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-8 text-center">
            <AlertCircle className="mx-auto mb-4 h-12 w-12 text-yellow-600" />
            <h1 className="text-2xl font-bold text-yellow-900 mb-2">
              {copy.heading}
            </h1>
            {copy.showInterestList && (
              <p className="text-yellow-800">
                Want a heads-up when it opens?{' '}
                <Link
                  href={`/events/${event.slug}/speak`}
                  className="font-semibold text-nebula-700 underline hover:text-nebula-800"
                >
                  Join the speaker interest list
                </Link>
                .
              </p>
            )}
            <p
              className={
                copy.showInterestList
                  ? 'text-sm text-yellow-700 mt-2'
                  : 'text-yellow-800'
              }
            >
              {copy.body}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const user = await getCurrentUserOrTestIdentity().catch(() => null);
  if (!user) {
    const returnTo = encodeURIComponent(`/events/${event.slug}/cfp`);
    return (
      <div className="min-h-screen bg-gray-50 py-12" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
        <div className="mx-auto max-w-xl px-4 sm:px-6">
          <div className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-2xl font-bold text-gray-900">
              Create your speaker account to submit
            </h1>
            <p className="mt-3 text-gray-600">
              {event.name} speakers submit from a free account. Sign up or sign
              in first, then add your speaker details and your talk. It takes
              about ten minutes.
            </p>
            <p className="mt-3 text-gray-600">{copy.body}</p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <Link
                href={`/sign-up?redirect_url=${returnTo}`}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-600 px-6 py-2 font-semibold text-white hover:bg-nebula-700"
              >
                Sign up to submit
              </Link>
              <Link
                href={`/sign-in?redirect_url=${returnTo}`}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 px-6 py-2 font-semibold text-gray-800 hover:bg-gray-50"
              >
                I already have an account
              </Link>
            </div>
            <p className="mt-6 text-sm text-gray-500">
              A strong talk is a specific story from work: what you built,
              what broke, and what you would do differently.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const pastTalkExamples = await loadPastTalkExamples({
    eventId: event.id,
    limit: 5,
  });

  return (
    <div data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
      <CfpForm
        event={{
          ...event,
          cfpCloseDate: normalizeOptionalDate(event.cfpCloseDate)?.toISOString() ?? null,
        }}
        pastTalkExamples={pastTalkExamples}
        statusLine={copy.body}
        defaults={{
          firstName: user.firstName ?? undefined,
          lastName: user.lastName ?? undefined,
          email: user.email,
          photoUrl: user.imageUrl ?? undefined,
        }}
      />
    </div>
  );
}
