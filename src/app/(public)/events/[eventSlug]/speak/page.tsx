/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from '@/lib/event-metadata';
import { resolveCfpPublicPresentation, formatCfpCloseDate } from '@/lib/cfp-public-copy';
import { getEventTypeCapabilities } from '@/lib/event-type';
import { normalizeOptionalDate } from '@/lib/optional-date';
import { loadPastTalkExamples } from '@/lib/cfp-past-talks';
import { SpeakInterestClient } from './speak-interest-client';

interface Props {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: 'Call for Speakers' };
  const presentation = resolveCfpPublicPresentation({
    ...event, showCfp: getEventTypeCapabilities(event.eventType).showCfp, now: new Date(),
  });
  const closeDate = normalizeOptionalDate(event.cfpCloseDate);
  const description = presentation.featureOff ? undefined
    : presentation.copy.state === 'open'
      ? `Speak at ${event.name}. ${closeDate ? `Submit a proposal by ${formatCfpCloseDate(closeDate, event.timezone)}.` : 'Submissions are open.'}`
      : presentation.copy.showInterestList
        ? `Speak at ${event.name}. Get notified when the CFP opens.`
        : `Speak at ${event.name}. The call for proposals is closed.`;
  return eventSubpageMetadata(event, 'Call for Speakers', '/speak', description);
}

export default async function SpeakPage({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      cfpOpen: true,
      cfpCloseDate: true,
      timezone: true,
      endDate: true,
      eventType: true,
      tracks: {
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
        take: 12,
      },
    },
  });

  if (!event) notFound();

  const presentation = resolveCfpPublicPresentation({
    ...event, showCfp: getEventTypeCapabilities(event.eventType).showCfp, now: new Date(),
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

  if (event.status === 'CANCELLED') {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center" data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
        <h1 className="text-3xl font-bold text-gray-900">Call for Speakers</h1>
        <p className="mt-4 text-gray-600">{event.name} has been cancelled.</p>
        <p className="mt-3 text-gray-600">{copy.body}</p>
        <Link
          href={`/events/${event.slug}`}
          className="mt-8 inline-block font-medium text-nebula-600 hover:underline"
        >
          Back to event
        </Link>
      </div>
    );
  }

  const examples = await loadPastTalkExamples({ eventId: event.id, limit: 5 });
  const cfpHref = `/events/${event.slug}/cfp`;

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-white to-nebula-50/40">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:py-16">
        <nav className="mb-8 text-sm text-gray-500">
          <Link href={`/events/${event.slug}`} className="hover:text-nebula-600 hover:underline">
            ← {event.name}
          </Link>
        </nav>

        <header className="mb-10">
          <p className="font-mono text-xs uppercase tracking-wider text-nebula-600">
            Call for Speakers
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Share what you&apos;ve built
          </h1>
          <p className="mt-3 max-w-2xl text-base leading-relaxed text-gray-600">
            {event.name} features practitioners over pitches. If you&apos;ve shipped AI
            in production, led a team through adoption, or learned hard lessons
            operators need to hear — we want your talk.
          </p>
          <p className="mt-3 text-sm font-medium text-gray-700">
            {copy.body}
          </p>
        </header>

        <section className="mb-10 grid gap-4 sm:grid-cols-3" aria-label="What speakers get">
          {[
            {
              title: 'A real audience',
              body: 'Operators and builders who implement AI — not pure theory.',
            },
            {
              title: 'Public speaker card',
              body: 'A branded share kit so you can announce you\'re speaking.',
            },
            {
              title: 'Recording & slides',
              body: 'Published when you supply them and they\'re approved — not an unconditional guarantee.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
            >
              <h2 className="font-semibold text-gray-900">{item.title}</h2>
              <p className="mt-2 text-sm text-gray-600">{item.body}</p>
            </div>
          ))}
        </section>

        {event.tracks.length > 0 && (
          <section className="mb-10" aria-labelledby="tracks-heading">
            <h2 id="tracks-heading" className="text-lg font-semibold text-gray-900">
              What we&apos;re looking for
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Tracks and formats evolve with the program. Current track themes:
            </p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {event.tracks.map((track) => (
                <li
                  key={track.id}
                  className="rounded-full border border-nebula-200 bg-nebula-50 px-3 py-1 text-xs font-medium text-nebula-800"
                >
                  {track.name}
                </li>
              ))}
            </ul>
          </section>
        )}

        {examples.length > 0 && (
          <section className="mb-10" aria-labelledby="examples-heading">
            <h2 id="examples-heading" className="text-lg font-semibold text-gray-900">
              Example talks that worked
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Real accepted proposals from past programs — use them as inspiration,
              not templates to copy.
            </p>
            <ul className="mt-4 space-y-3">
              {examples.map((ex) => (
                <li
                  key={ex.id}
                  className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
                >
                  <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                    {ex.format.replace(/_/g, ' ')} · {ex.level.replace(/_/g, ' ')}
                    {ex.eventName ? ` · ${ex.eventName}` : ''}
                  </p>
                  <p className="mt-1 font-semibold text-gray-900">{ex.title}</p>
                  <p className="mt-1 text-sm text-gray-600">{ex.abstractSnippet}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mb-10 rounded-xl border border-dashed border-gray-300 bg-white/70 p-5">
          <h2 className="text-sm font-semibold text-gray-900">What a strong abstract does</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-600">
            <li>Names the concrete problem your audience already has</li>
            <li>States what they will walk away able to do</li>
            <li>Grounds claims in a real system, team, or deployment</li>
            <li>Skips product pitches — teach the craft</li>
          </ul>
        </section>

        <SpeakInterestClient
          eventSlug={event.slug}
          eventName={event.name}
          presentation={presentation}
          cfpHref={cfpHref}
        />

        <p className="mt-8 text-center text-sm text-gray-500">
          Prefer the full event page?{' '}
          <Link href={`/events/${event.slug}`} className="text-nebula-600 hover:underline">
            {event.name}
          </Link>
          {' · '}
          <Link
            href={`/events/${event.slug}/save-the-date`}
            className="text-nebula-600 hover:underline"
          >
            Save the date
          </Link>
        </p>
      </div>
    </div>
  );
}
