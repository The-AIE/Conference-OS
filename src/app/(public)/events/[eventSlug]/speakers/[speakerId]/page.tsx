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

  const primary = profile.sessions[0]!;
  const subtitle = [primary.speakerTitle, primary.speakerCompany]
    .filter(Boolean)
    .join(' at ');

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
            uploadedAvatarUrl={primary.speakerPhoto}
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
            {primary.speakerBio && (
              <p className="mt-4 text-sm leading-6 text-gray-700 whitespace-pre-wrap">
                {primary.speakerBio}
              </p>
            )}
            <div className="mt-4 flex flex-wrap justify-center gap-3 sm:justify-start">
              {primary.speakerXHandle && (
                <a
                  href={`https://x.com/${primary.speakerXHandle.replace(/^@/, '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-medium text-nebula-700 hover:underline"
                >
                  @{primary.speakerXHandle.replace(/^@/, '')}
                </a>
              )}
              {primary.speakerLinkedin && (
                <a
                  href={primary.speakerLinkedin}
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
      </div>
    </div>
  );
}
