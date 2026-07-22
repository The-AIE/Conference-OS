'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Clock, MapPin, Video } from 'lucide-react';
import { tzTime } from '@/lib/format-time';
import {
  SessionDetail,
  sessionDayKey,
  sessionDayLabel,
  type ScheduleSessionDetail,
} from './session-detail';

interface Track {
  id: string;
  name: string;
  color: string | null;
}

interface SessionItem extends ScheduleSessionDetail {
  trackId: string | null;
}

interface ScheduleClientProps {
  eventSlug: string;
  timezone: string;
  tracks: Track[];
  sessions: SessionItem[];
}

function SessionSummary({
  session,
  timezone,
  eventSlug,
}: {
  session: SessionItem;
  timezone: string;
  eventSlug: string;
}) {
  return (
    <>
      {session.trackName && (
        <div className="mb-3 flex items-center gap-2">
          <span
            className="h-3 w-3 rounded-full"
            style={{ backgroundColor: session.trackColor || '#3b82f6' }}
          />
          <span className="text-xs font-medium text-gray-600">{session.trackName}</span>
        </div>
      )}

      <h3 data-testid="session-summary-title" className="mb-2 text-lg font-semibold leading-snug text-gray-900">
        {session.title}
      </h3>

      {session.speakerName && (
        <p className="mb-4 text-sm text-gray-600">by {session.speakerName}</p>
      )}

      <div className="space-y-2 border-t border-gray-100 pt-4">
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <Clock className="h-4 w-4 shrink-0 text-gray-400" />
          <span>
            {tzTime(session.startTime, timezone)}–{tzTime(session.endTime, timezone)}
          </span>
        </div>
        {session.roomName && (
          <div className="flex items-center gap-2 text-sm text-gray-600">
            <MapPin className="h-4 w-4 shrink-0 text-gray-400" />
            <span>{session.roomName}</span>
          </div>
        )}
        {session.hasVirtualSession && (
          <div className="flex items-center gap-2 text-sm text-rocket-700">
            <Video className="h-4 w-4 shrink-0" />
            <Link
              href={`/events/${eventSlug}/virtual/${session.id}`}
              className="font-medium hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              Virtual session
            </Link>
          </div>
        )}
      </div>
    </>
  );
}

export default function ScheduleClient({
  eventSlug,
  tracks,
  sessions,
  timezone,
}: ScheduleClientProps) {
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [flippedSessionId, setFlippedSessionId] = useState<string | null>(null);

  const filteredSessions = useMemo(
    () =>
      selectedTrackId
        ? sessions.filter((session) => session.trackId === selectedTrackId)
        : sessions,
    [selectedTrackId, sessions]
  );

  const dayGroups = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; sessions: SessionItem[] }>();
    for (const session of filteredSessions) {
      const key = sessionDayKey(session.startTime, timezone);
      const existing = groups.get(key);
      if (existing) existing.sessions.push(session);
      else {
        groups.set(key, {
          key,
          label: sessionDayLabel(session.startTime, timezone),
          sessions: [session],
        });
      }
    }
    return Array.from(groups.values());
  }, [filteredSessions, timezone]);

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <h1 className="mb-8 text-4xl font-bold text-gray-900">Conference Schedule</h1>

        {tracks.length > 0 && (
          <div className="mb-8">
            <p className="mb-3 text-sm font-medium text-gray-700">Filter by Track:</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={selectedTrackId === null}
                onClick={() => {
                  setSelectedTrackId(null);
                  setFlippedSessionId(null);
                }}
                className={`rounded-lg px-4 py-2 font-medium transition-colors ${
                  selectedTrackId === null
                    ? 'bg-nebula-700 text-white'
                    : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                All Tracks
              </button>
              {tracks.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  aria-pressed={selectedTrackId === track.id}
                  onClick={() => {
                    setSelectedTrackId(track.id);
                    setFlippedSessionId(null);
                  }}
                  className={`rounded-lg px-4 py-2 font-medium transition-colors ${
                    selectedTrackId === track.id
                      ? 'text-white'
                      : 'border bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                  style={{
                    backgroundColor:
                      selectedTrackId === track.id ? track.color || '#3b82f6' : 'white',
                    borderColor: selectedTrackId === track.id ? 'transparent' : '#d1d5db',
                  }}
                >
                  {track.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {filteredSessions.length > 0 ? (
          <div className="space-y-12">
            {dayGroups.map((day) => {
              const timeGroups = day.sessions.reduce<
                Array<{ label: string; sessions: SessionItem[] }>
              >((groups, session) => {
                const label = tzTime(session.startTime, timezone);
                const existing = groups.find((group) => group.label === label);
                if (existing) existing.sessions.push(session);
                else groups.push({ label, sessions: [session] });
                return groups;
              }, []);

              return (
                <section key={day.key} id={`day-${day.key}`} className="scroll-mt-24">
                  <h2 className="mb-6 text-2xl font-bold text-gray-900">{day.label}</h2>
                  <div className="space-y-8">
                    {timeGroups.map((time) => (
                      <div key={time.label}>
                        <p className="sticky top-0 z-10 mb-4 bg-gray-50 py-2 text-lg font-bold text-gray-900">
                          {time.label}
                        </p>
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                          {time.sessions.map((session) => {
                            const isFlipped = flippedSessionId === session.id;
                            const detailHref = `/events/${eventSlug}/schedule/${session.id}`;

                            return (
                              <article
                                key={session.id}
                                id={`session-${session.id}`}
                                data-session-id={session.id}
                                className="scroll-mt-24"
                              >
                                <div className="hidden [perspective:1200px] md:block">
                                  <div
                                    className={`grid transition-transform duration-500 motion-reduce:transition-none [transform-style:preserve-3d] ${
                                      isFlipped ? '[transform:rotateY(180deg)]' : ''
                                    }`}
                                  >
                                    <div
                                      aria-hidden={isFlipped}
                                      inert={isFlipped ? true : undefined}
                                      className="col-start-1 row-start-1 rounded-lg border border-gray-200 bg-white p-6 shadow-sm [backface-visibility:hidden]"
                                    >
                                      <SessionSummary
                                        session={session}
                                        timezone={timezone}
                                        eventSlug={eventSlug}
                                      />
                                      <button
                                        type="button"
                                        aria-expanded={isFlipped}
                                        onClick={() => setFlippedSessionId(session.id)}
                                        className="mt-5 w-full rounded-full border border-nebula-500 px-4 py-2 text-sm font-semibold text-nebula-700 hover:bg-nebula-50"
                                        aria-label={`View session details for ${session.title}`}
                                      >
                                        View session details
                                      </button>
                                    </div>

                                    <div
                                      aria-hidden={!isFlipped}
                                      inert={isFlipped ? undefined : true}
                                      className="col-start-1 row-start-1 rounded-lg border border-nebula-200 bg-white p-6 shadow-md [backface-visibility:hidden] [transform:rotateY(180deg)]"
                                    >
                                      <SessionDetail
                                        eventSlug={eventSlug}
                                        session={session}
                                        timezone={timezone}
                                        headingLevel={3}
                                        compact
                                        showFullDetailLink
                                      />
                                      <button
                                        type="button"
                                        onClick={() => setFlippedSessionId(null)}
                                        className="mt-4 text-sm font-semibold text-gray-600 hover:text-gray-900 hover:underline"
                                        aria-label={`Back to summary for ${session.title}`}
                                      >
                                        Back to summary
                                      </button>
                                    </div>
                                  </div>
                                </div>

                                <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm transition-shadow hover:shadow-md md:hidden">
                                  <SessionSummary
                                    session={session}
                                    timezone={timezone}
                                    eventSlug={eventSlug}
                                  />
                                  <Link
                                    href={detailHref}
                                    aria-label={`View session details for ${session.title}`}
                                    className="mt-4 inline-flex text-sm font-semibold text-nebula-700"
                                  >
                                    View session details
                                  </Link>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
            <p className="text-gray-600">
              {selectedTrackId
                ? 'No sessions found for this track'
                : 'No sessions have been published yet'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
