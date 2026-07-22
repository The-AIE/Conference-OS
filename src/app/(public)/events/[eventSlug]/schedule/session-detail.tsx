/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { CalendarDays, Clock, MapPin, UserRound, Video } from 'lucide-react';
import { slugify } from '@/lib/slug';
import { tzTime } from '@/lib/format-time';

export interface ScheduleSessionDetail {
  id: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  sessionType: string;
  startTime: string;
  endTime: string;
  roomName: string | null;
  trackName: string | null;
  trackColor: string | null;
  /** True when a VirtualSession row exists for this session. */
  hasVirtualSession?: boolean;
}

interface SessionDetailProps {
  eventSlug: string;
  session: ScheduleSessionDetail;
  timezone: string;
  headingLevel?: 1 | 2 | 3;
  compact?: boolean;
  showFullDetailLink?: boolean;
}

export function sessionDayLabel(startTime: string, timezone: string) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: timezone,
  }).format(new Date(startTime));
}

export function sessionDayKey(startTime: string, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: timezone,
  }).formatToParts(new Date(startTime));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function SessionDetail({
  eventSlug,
  session,
  timezone,
  headingLevel = 2,
  compact = false,
  showFullDetailLink = false,
}: SessionDetailProps) {
  const Heading = headingLevel === 1 ? 'h1' : headingLevel === 2 ? 'h2' : 'h3';
  const speakerSubtitle = [session.speakerTitle, session.speakerCompany]
    .filter(Boolean)
    .join(' at ');

  return (
    <div data-testid="session-detail" className={compact ? 'space-y-3' : 'space-y-6'}>
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {session.trackName && (
            <span
              className="rounded-full px-3 py-1 font-mono text-xs font-semibold text-white"
              style={{ backgroundColor: session.trackColor || '#307fe2' }}
            >
              {session.trackName}
            </span>
          )}
          <span className="rounded-full bg-gray-100 px-3 py-1 font-mono text-xs font-semibold text-gray-600">
            {session.sessionType.replaceAll('_', ' ')}
          </span>
        </div>
        <Heading className={compact ? 'text-lg font-bold text-gray-900' : 'text-3xl font-bold text-gray-900'}>
          {session.title}
        </Heading>
      </div>

      {session.speakerName && (
        <div className="flex items-start gap-3 text-sm text-gray-700">
          <UserRound className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" />
          <div>
            <Link
              href={`/events/${eventSlug}/speakers/directory#${slugify(session.speakerName)}`}
              className="font-semibold text-gray-900 hover:text-nebula-600 hover:underline"
            >
              {session.speakerName}
            </Link>
            {speakerSubtitle && <p className="text-gray-500">{speakerSubtitle}</p>}
          </div>
        </div>
      )}

      <dl className={`grid gap-3 text-sm text-gray-600 ${compact ? '' : 'sm:grid-cols-3'}`}>
        <div className="flex items-start gap-2">
          <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <div>
            <dt className="sr-only">Day</dt>
            <dd>{sessionDayLabel(session.startTime, timezone)}</dd>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <div>
            <dt className="sr-only">Time</dt>
            <dd>
              {tzTime(session.startTime, timezone)}–{tzTime(session.endTime, timezone)}
            </dd>
          </div>
        </div>
        {session.roomName && (
          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
            <div>
              <dt className="sr-only">Room</dt>
              <dd>{session.roomName}</dd>
            </div>
          </div>
        )}
      </dl>

      {session.description && (
        <p className={compact ? 'line-clamp-4 text-sm text-gray-600' : 'text-base leading-7 text-gray-700'}>
          {session.description}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {session.hasVirtualSession && (
          <Link
            href={`/events/${eventSlug}/virtual/${session.id}`}
            className="inline-flex items-center gap-1.5 rounded-full bg-rocket-500 px-4 py-2 text-sm font-semibold text-white hover:bg-rocket-600"
          >
            <Video className="h-4 w-4" />
            Join virtually
          </Link>
        )}
        {showFullDetailLink && (
          <Link
            href={`/events/${eventSlug}/schedule/${session.id}`}
            className="inline-flex rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-600"
          >
            Open full session page
          </Link>
        )}
      </div>
    </div>
  );
}
