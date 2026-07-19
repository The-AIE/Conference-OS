/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import { tzTime } from '@/lib/format-time';
import { Clock, MapPin, Star, ArrowRight, Layers } from 'lucide-react';

interface Props {
  params: Promise<{ eventSlug: string; trackId: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug, trackId } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, scheduleStatus: true, startDate: true, endDate: true },
  });
  if (!event) return {
    title: 'Track',
  };
  if (!isSchedulePublished(event.scheduleStatus)) {
    return {
      title: 'Schedule Not Published',
    };
  }
  const track = await prisma.track.findFirst({
    where: { id: trackId, eventId: event.id },
    select: { id: true, name: true },
  });
  return {
    title: track && event ? `${track.name} — ${event.name}` : 'Track',
  };
}

export default async function TrackPage({ params }: Props) {
  const { eventSlug, trackId } = await params;

  // Step 1: Load event first and validate it
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true, scheduleStatus: true, startDate: true, endDate: true, timezone: true },
  });
  if (!event) notFound();

  // Step 2: Check if schedule is published
  if (!isSchedulePublished(event.scheduleStatus)) {
    return <ScheduleComingSoon eventName={event.name} eventSlug={eventSlug} />;
  }

  // Step 3: Load track scoped to this event only
  const track = await prisma.track.findFirst({
    where: { id: trackId, eventId: event.id },
    select: { id: true, name: true, description: true, color: true, sessions: { where: { isPublished: true, eventId: event.id }, select: { id: true, title: true, sessionType: true, speakerName: true, speakerTitle: true, speakerCompany: true, speakerPhoto: true, description: true, startTime: true, endTime: true, room: { select: { name: true } } } } },
  });
  if (!track) notFound();

  const sessions = track.sessions;

  // Featured talk: first KEYNOTE, else first WORKSHOP, else first TALK
  const featured =
    sessions.find((s) => s.sessionType === 'KEYNOTE') ??
    sessions.find((s) => s.sessionType === 'WORKSHOP') ??
    sessions.find((s) => s.sessionType === 'TALK') ??
    sessions[0] ??
    null;

  // Remaining sessions (exclude featured)
  const rest = featured ? sessions.filter((s) => s.id !== featured.id) : sessions;

  const accentColor = track.color ?? '#6366f1';

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8 space-y-10">

        {/* Breadcrumb */}
        <nav className="flex items-center gap-2 text-sm text-gray-500">
          <Link href={`/events/${eventSlug}/tracks`} className="hover:text-nebula-600 hover:underline flex items-center gap-1">
            <Layers className="size-3.5" />
            Tracks
          </Link>
          <span>/</span>
          <span className="font-medium text-gray-900">{track.name}</span>
        </nav>

        {/* Track header */}
        <div className="flex items-start gap-4">
          <div
            className="mt-1 h-12 w-1.5 rounded-full shrink-0"
            style={{ backgroundColor: accentColor }}
          />
          <div>
            <h1 className="text-3xl font-bold text-gray-900">{track.name}</h1>
            {track.description && (
              <p className="mt-2 text-gray-500 max-w-2xl">{track.description}</p>
            )}
            <p className="mt-2 text-sm text-gray-400">
              {sessions.length} session{sessions.length !== 1 ? 's' : ''}
            </p>
          </div>
        </div>

        {sessions.length === 0 ? (
          <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
            <p className="text-gray-500">No published sessions in this track yet.</p>
          </div>
        ) : (
          <>
            {/* ── Featured Talk Widget ── */}
            {featured && (
              <section>
                <div className="flex items-center gap-2 mb-4">
                  <Star className="size-4 text-amber-500 fill-amber-400" />
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-amber-700">
                    Featured Talk
                  </h2>
                </div>

                <Link
                  href={`/events/${eventSlug}/schedule/${featured.id}`}
                  className="group block rounded-2xl border-2 bg-white p-8 shadow-sm transition-all hover:shadow-lg hover:-translate-y-0.5"
                  style={{ borderColor: accentColor }}
                >
                  {/* Session type badge */}
                  <div className="mb-4 flex items-center gap-3">
                    <span
                      className="rounded-full px-3 py-1 text-xs font-semibold text-white"
                      style={{ backgroundColor: accentColor }}
                    >
                      {featured.sessionType.charAt(0) + featured.sessionType.slice(1).toLowerCase()}
                    </span>
                    {featured.sessionType === 'KEYNOTE' && (
                      <Star className="size-4 text-amber-400 fill-amber-400" />
                    )}
                  </div>

                  <h3 className="text-2xl font-bold text-gray-900 group-hover:text-nebula-600 transition-colors leading-snug">
                    {featured.title}
                  </h3>

                  {featured.speakerName && (
                    <div className="mt-3 flex items-center gap-3">
                      {featured.speakerPhoto ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={featured.speakerPhoto}
                          alt={featured.speakerName}
                          className="size-9 rounded-full object-cover border-2 border-white shadow"
                        />
                      ) : (
                        <div
                          className="size-9 rounded-full flex items-center justify-center text-white text-sm font-bold shadow"
                          style={{ backgroundColor: accentColor }}
                        >
                          {featured.speakerName.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <p className="text-sm font-semibold text-gray-800">{featured.speakerName}</p>
                        {(featured.speakerTitle || featured.speakerCompany) && (
                          <p className="text-xs text-gray-500">
                            {[featured.speakerTitle, featured.speakerCompany]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {featured.description && (
                    <p className="mt-4 text-sm text-gray-600 line-clamp-3 leading-relaxed">
                      {featured.description}
                    </p>
                  )}

                  <div className="mt-6 flex flex-wrap items-center gap-4 text-sm text-gray-500 border-t border-gray-100 pt-4">
                    <span className="flex items-center gap-1.5">
                      <Clock className="size-3.5 text-gray-400" />
                      {tzTime(featured.startTime.toISOString(), event.timezone)}
                      {' – '}
                      {tzTime(featured.endTime.toISOString(), event.timezone)}
                    </span>
                    {featured.room?.name && (
                      <span className="flex items-center gap-1.5">
                        <MapPin className="size-3.5 text-gray-400" />
                        {featured.room.name}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-1 font-medium text-nebula-600 group-hover:text-nebula-800">
                      View session
                      <ArrowRight className="size-3.5" />
                    </span>
                  </div>
                </Link>
              </section>
            )}

            {/* ── All Sessions in this Track ── */}
            {rest.length > 0 && (
              <section>
                <h2 className="text-lg font-semibold text-gray-900 mb-4">
                  All Sessions
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {rest.map((session) => (
                    <Link
                      key={session.id}
                      href={`/events/${eventSlug}/schedule/${session.id}`}
                      className="group flex flex-col gap-2 rounded-xl border border-gray-200 bg-white p-5 shadow-sm transition-all hover:shadow-md hover:-translate-y-0.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className="mt-0.5 rounded-full px-2 py-0.5 text-xs font-medium text-white shrink-0"
                          style={{ backgroundColor: accentColor }}
                        >
                          {session.sessionType.charAt(0) + session.sessionType.slice(1).toLowerCase()}
                        </span>
                      </div>

                      <h3 className="text-sm font-semibold text-gray-900 leading-snug group-hover:text-nebula-600 transition-colors">
                        {session.title}
                      </h3>

                      {session.speakerName && (
                        <p className="text-xs text-gray-500">{session.speakerName}</p>
                      )}

                      <div className="mt-auto flex items-center gap-3 pt-2 border-t border-gray-100 text-xs text-gray-400">
                        <span className="flex items-center gap-1">
                          <Clock className="size-3" />
                          {tzTime(session.startTime.toISOString(), event.timezone)}
                        </span>
                        {session.room?.name && (
                          <span className="flex items-center gap-1">
                            <MapPin className="size-3" />
                            {session.room.name}
                          </span>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* Back links */}
        <div className="flex items-center gap-4 text-sm">
          <Link
            href={`/events/${eventSlug}/tracks`}
            className="font-medium text-nebula-600 hover:text-nebula-800 hover:underline"
          >
            ← All Tracks
          </Link>
          <Link
            href={`/events/${eventSlug}/schedule`}
            className="text-gray-400 hover:text-gray-700 hover:underline"
          >
            Full Schedule
          </Link>
        </div>
      </div>
    </div>
  );
}
