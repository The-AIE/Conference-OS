'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { slugify } from '@/lib/slug';
import { allTimesInZoneLabel, tzTimeWithZone } from '@/lib/format-time';
import { Calendar, Clock, MapPin, Monitor, Play, Search, Video } from 'lucide-react';
import { PersonAvatar } from '@/components/person-avatar';

interface TrackOpt {
  id: string;
  name: string;
  color: string | null;
}

interface SessionCard {
  id: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  speakerPhoto: string | null;
  sessionType: string;
  startTime: string;
  endTime: string;
  slidesUrl: string | null;
  recordingUrl: string | null;
  trackId: string | null;
  trackName: string | null;
  trackColor: string | null;
  roomName: string | null;
  hasVirtualSession?: boolean;
}

interface Props {
  eventSlug: string;
  eventName: string;
  timezone: string;
  tracks: TrackOpt[];
  sessions: SessionCard[];
}

const SKIP_TYPES = new Set(['BREAK', 'LUNCH']);

export default function SessionsGalleryClient({
  eventSlug,
  eventName,
  timezone,
  tracks,
  sessions,
}: Props) {
  const [query, setQuery] = useState('');
  const [trackId, setTrackId] = useState('all');
  const [content, setContent] = useState<'all' | 'slides' | 'recording'>('all');

  const fmtDay = (iso: string) =>
    new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: timezone,
    }).format(new Date(iso));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (SKIP_TYPES.has(s.sessionType)) return false;
      if (trackId !== 'all' && s.trackId !== trackId) return false;
      if (content === 'slides' && !s.slidesUrl) return false;
      if (content === 'recording' && !s.recordingUrl) return false;
      if (
        q &&
        ![s.title, s.speakerName, s.description, s.trackName]
          .filter(Boolean)
          .some((v) => v!.toLowerCase().includes(q))
      )
        return false;
      return true;
    });
  }, [sessions, query, trackId, content]);

  const byDay = useMemo(() => {
    const groups = new Map<string, SessionCard[]>();
    for (const s of filtered) {
      const day = fmtDay(s.startTime);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day)!.push(s);
    }
    return Array.from(groups.entries());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered]);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Deep-link targets for speaker directory fragments — always present even
          when client filters hide a card. */}
      <div className="sr-only" aria-hidden="true">
        {sessions.map((s) => (
          <span key={s.id} id={`session-${s.id}`} />
        ))}
      </div>
      {/* Hero */}
      <div className="starfield bg-space-900 px-4 py-16 text-center">
        <span className="mb-4 inline-block rounded-full border border-nebula-400/40 bg-nebula-500/10 px-4 py-1 font-mono text-xs tracking-wider text-nebula-300">
          {eventName.toUpperCase()}
        </span>
        <h1 className="text-4xl font-bold text-white sm:text-5xl">
          Session Slides &amp; Recordings
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-gray-300">
          Browse every session, watch recordings, and grab the slides.
        </p>
        {sessions[0] && (
          <p className="mx-auto mt-3 text-sm text-gray-400">
            {allTimesInZoneLabel(timezone, sessions[0].startTime)}
          </p>
        )}
      </div>

      {/* Filter bar */}
      <div className="sticky top-16 z-30 border-b border-gray-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
          <div className="relative min-w-55 flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search sessions, speakers, topics…"
              className="w-full rounded-md border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-nebula-500 focus:outline-none"
            />
          </div>
          <select
            value={trackId}
            onChange={(e) => setTrackId(e.target.value)}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm"
          >
            <option value="all">All Tracks</option>
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            value={content}
            onChange={(e) => setContent(e.target.value as typeof content)}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm"
          >
            <option value="all">All Content</option>
            <option value="slides">Has Slides</option>
            <option value="recording">Has Recording</option>
          </select>
          <span className="text-sm text-gray-500">
            {filtered.length} session{filtered.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {/* Grouped grid */}
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
        {byDay.length === 0 ? (
          <p className="py-16 text-center text-gray-500">
            No sessions match those filters.
          </p>
        ) : (
          byDay.map(([day, daySessions], i) => (
            <section key={day} className="mb-14">
              <p className="font-mono text-xs uppercase tracking-wider text-gray-400">
                Day {i + 1}
              </p>
              <h2 className="mb-6 mt-1 text-2xl font-bold text-gray-900">{day}</h2>
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {daySessions.map((s) => {
                  const detailHref = `/events/${eventSlug}/schedule/${s.id}`;
                  return (
                  <article
                    key={s.id}
                    className="scroll-mt-24 flex flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm transition-shadow hover:shadow-md"
                  >
                    {/* Thumb */}
                    <Link
                      href={detailHref}
                      className="starfield relative flex h-36 items-end bg-space-900 p-4"
                      aria-label={`View session: ${s.title}`}
                    >
                      {s.speakerName && (
                        <PersonAvatar
                          name={s.speakerName}
                          uploadedAvatarUrl={s.speakerPhoto}
                          className="absolute right-4 top-4 h-14 w-14 border-2 border-white/30 bg-white/10 text-sm text-white"
                        />
                      )}
                      <span className="line-clamp-2 pr-20 text-sm font-semibold text-white/90">
                        {s.title}
                      </span>
                    </Link>

                    <div className="flex flex-1 flex-col p-4">
                      {/* Badges */}
                      <div className="mb-3 flex flex-wrap gap-2">
                        {s.trackName && (
                          <span
                            className="rounded-full px-2.5 py-0.5 font-mono text-xs text-white"
                            style={{ backgroundColor: s.trackColor || '#307fe2' }}
                          >
                            {s.trackName}
                          </span>
                        )}
                        {s.slidesUrl && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-nebula-50 px-2.5 py-0.5 text-xs font-medium text-nebula-700">
                            <Monitor className="h-3 w-3" /> Slides
                          </span>
                        )}
                        {s.recordingUrl && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rocket-50 px-2.5 py-0.5 text-xs font-medium text-rocket-700">
                            <Play className="h-3 w-3" /> Recording
                          </span>
                        )}
                        {s.hasVirtualSession && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-700">
                            <Video className="h-3 w-3" /> Virtual
                          </span>
                        )}
                      </div>

                      <h3 className="mb-1 font-semibold text-gray-900">
                        <Link
                          href={detailHref}
                          className="hover:text-nebula-600 hover:underline"
                        >
                          {s.title}
                        </Link>
                      </h3>
                      {s.speakerName && (
                        <p className="mb-1 text-sm text-gray-600">
                          <Link
                            href={`/events/${eventSlug}/speakers/${slugify(s.speakerName)}`}
                            className="font-medium hover:text-nebula-600 hover:underline"
                          >
                            {s.speakerName}
                          </Link>
                        </p>
                      )}
                      {s.description && (
                        <p className="mb-3 line-clamp-3 text-xs text-gray-500">{s.description}</p>
                      )}

                      <div className="mt-auto space-y-1 text-xs text-gray-500">
                        <p className="flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5" />
                          {new Intl.DateTimeFormat('en-US', {
                            month: 'long',
                            day: 'numeric',
                            year: 'numeric',
                            timeZone: timezone,
                          }).format(new Date(s.startTime))}
                        </p>
                        <p className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5" />
                          {tzTimeWithZone(s.startTime, timezone)}
                          {' – '}
                          {tzTimeWithZone(s.endTime, timezone)}
                        </p>
                        {s.roomName && (
                          <p className="flex items-center gap-1.5">
                            <MapPin className="h-3.5 w-3.5" /> {s.roomName}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2 border-t border-gray-100 pt-3">
                        <Link
                          href={detailHref}
                          className="flex-1 rounded-full border border-nebula-200 bg-nebula-50 px-3 py-1.5 text-center text-xs font-semibold text-nebula-700 hover:bg-nebula-100"
                        >
                          Session details
                        </Link>
                        {s.slidesUrl && (
                          <a
                            href={s.slidesUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 rounded-full bg-nebula-500 px-3 py-1.5 text-center text-xs font-semibold text-white hover:bg-nebula-600"
                          >
                            View Slides
                          </a>
                        )}
                        {s.recordingUrl && (
                          <a
                            href={s.recordingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 rounded-full bg-rocket-500 px-3 py-1.5 text-center text-xs font-semibold text-white hover:bg-rocket-600"
                          >
                            Watch
                          </a>
                        )}
                        {s.hasVirtualSession && (
                          <Link
                            href={`/events/${eventSlug}/virtual/${s.id}`}
                            className="flex-1 rounded-full bg-purple-600 px-3 py-1.5 text-center text-xs font-semibold text-white hover:bg-purple-700"
                          >
                            Join virtually
                          </Link>
                        )}
                      </div>
                    </div>
                  </article>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
