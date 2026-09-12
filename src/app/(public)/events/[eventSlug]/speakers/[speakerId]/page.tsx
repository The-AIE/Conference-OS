/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PersonAvatar } from '@/components/person-avatar';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import { tzTimeWithZone } from '@/lib/format-time';
import { Clock, MapPin } from 'lucide-react';
import { prisma } from '@/lib/db';
import {
  buildPullQuoteCardUrls,
  pullQuotePublicOrigin,
} from '@/lib/pull-quotes';

interface Props {
  params: Promise<{ eventSlug: string; speakerId: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug, speakerId } = await params;
  const profile = await findPublicEventSpeaker(eventSlug, speakerId);
  if (!profile) return { title: 'Speaker' };
  return {
    title: `${profile.speakerName} — ${profile.event.name}`,
    description: `Speaker profile for ${profile.speakerName} at ${profile.event.name}`,
  };
}

/**
 * Public event-scoped speaker profile (#393).
 * `speakerId` may be a Session.id or a slugify(name) key.
 * Stays inside the event microsite — not the global /speakers directory.
 */
export default async function EventSpeakerProfilePage({ params }: Props) {
  const { eventSlug, speakerId } = await params;
  const profile = await findPublicEventSpeaker(eventSlug, speakerId);
  if (!profile) notFound();

  // #2001: a linked speaker's own profile fields first, then the snapshot.
  const display = profile.display;
  const subtitle = [display.jobTitle, display.company]
    .filter(Boolean)
    .join(' at ');

  // #167: published pull-quote cards for this speaker's sessions.
  const sessionIds = profile.sessions.map((s) => s.id);
  const publishedQuotes = sessionIds.length
    ? await prisma.sessionPullQuote.findMany({
        where: {
          sessionId: { in: sessionIds },
          status: 'PUBLISHED',
          event: { slug: eventSlug },
        },
        orderBy: [{ displayOrder: 'asc' }, { publishedAt: 'asc' }],
        select: {
          id: true,
          quoteText: true,
          speakerName: true,
          sessionId: true,
          session: { select: { title: true } },
        },
      })
    : [];
  const origin = pullQuotePublicOrigin();
  const quoteCards = publishedQuotes.map((q) => ({
    ...q,
    cardImageUrl: buildPullQuoteCardUrls(origin, eventSlug, q.id).cardImage,
  }));

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:px-8">
        <nav className="mb-8 text-sm text-gray-500">
          <Link
            href={`/events/${eventSlug}/speakers`}
            className="hover:text-nebula-600 hover:underline"
          >
            ← Speakers at {profile.event.name}
          </Link>
        </nav>

        <header
          id={profile.speakerSlug}
          className="mb-10 flex flex-col items-center gap-4 text-center sm:flex-row sm:items-start sm:text-left"
        >
          <PersonAvatar
            name={profile.speakerName}
            uploadedAvatarUrl={display.photo}
            className="h-24 w-24 text-2xl ring-2 ring-nebula-200 sm:h-28 sm:w-28 sm:text-3xl"
          />
          <div className="min-w-0 flex-1">
            <p className="font-mono text-xs uppercase tracking-wider text-gray-400">
              {profile.event.name}
            </p>
            <h1 className="mt-1 text-3xl font-bold text-gray-900">
              {profile.speakerName}
            </h1>
            {subtitle && (
              <p className="mt-1 text-sm text-gray-600">{subtitle}</p>
            )}
            {display.bio && (
              <p className="mt-4 text-sm leading-6 text-gray-700 whitespace-pre-wrap">
                {display.bio}
              </p>
            )}
            <div className="mt-4 flex flex-wrap justify-center gap-3 sm:justify-start">
              {display.xHandle && (
                <a
                  href={`https://x.com/${display.xHandle.replace(/^@/, '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-medium text-nebula-700 hover:underline"
                >
                  @{display.xHandle.replace(/^@/, '')}
                </a>
              )}
              {display.linkedinUrl && (
                <a
                  href={display.linkedinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-medium text-nebula-700 hover:underline"
                >
                  LinkedIn
                </a>
              )}
            </div>
          </div>
        </header>

        <section aria-labelledby="speaker-sessions-heading">
          <h2
            id="speaker-sessions-heading"
            className="mb-4 text-lg font-semibold text-gray-900"
          >
            Sessions at this event
          </h2>
          <ul className="space-y-3">
            {profile.sessions.map((session) => (
              <li key={session.id} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm transition hover:border-nebula-300 hover:shadow-md">
                <Link
                  href={`/events/${eventSlug}/schedule/${session.id}`}
                  className="block"
                >
                  <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                    {session.sessionType.replaceAll('_', ' ')}
                  </p>
                  <p className="mt-1 font-semibold text-gray-900">
                    {session.title}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3 text-xs text-gray-500">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" aria-hidden />
                      {tzTimeWithZone(session.startTime, profile.event.timezone)}
                      {' – '}
                      {tzTimeWithZone(session.endTime, profile.event.timezone)}
                    </span>
                    {session.room?.name && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" aria-hidden />
                        {session.room.name}
                      </span>
                    )}
                  </div>
                </Link>
                <div className="mt-3">
                  <Link
                    href={`/events/${eventSlug}/speakers/${session.id}/share`}
                    className="inline-flex text-sm font-semibold text-nebula-700 hover:underline"
                  >
                    I&apos;m speaking kit →
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>

        {quoteCards.length > 0 && (
          <section
            aria-labelledby="speaker-pull-quotes-heading"
            className="mt-12"
          >
            <h2
              id="speaker-pull-quotes-heading"
              className="mb-4 text-lg font-semibold text-gray-900"
            >
              Pull quotes
            </h2>
            <ul className="grid gap-4 sm:grid-cols-2">
              {quoteCards.map((q) => (
                <li
                  key={q.id}
                  className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={q.cardImageUrl}
                    alt={`Pull quote from ${profile.speakerName}`}
                    className="w-full"
                    style={{ aspectRatio: '1200/630', objectFit: 'cover' }}
                  />
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-gray-500">
                    <span className="line-clamp-1">{q.session.title}</span>
                    <a
                      href={q.cardImageUrl}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 font-semibold text-nebula-700 hover:underline"
                    >
                      Download
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
