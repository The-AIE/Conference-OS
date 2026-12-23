'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ArrowUpDown, LayoutGrid, List, Video } from 'lucide-react';
import { SignedInOnly } from '@/components/clerk-provider-wrapper';
import { allTimesInZoneLabel, tzDate, tzTime, tzTimeWithZone } from '@/lib/format-time';
import {
  nextScheduleTableSort,
  sortScheduleSessions,
  type ScheduleTableSortColumn,
  type ScheduleTableSortState,
} from '@/lib/schedule-table-sort';
import {
  sessionDayKey,
  type ScheduleSessionDetail,
} from './session-detail';
import { ScheduleBoardView } from './schedule-board-view';
import { ScheduleTrackGuide } from './schedule-track-guide';

/** Stable deep-link targets for #session-* / #day-* (speaker cards, breadcrumbs).
 *  Grid view only mounts the active day, so ids must live outside the day filter. */
function ScheduleDeepLinkTargets({
  sessions,
  timezone,
}: {
  sessions: SessionItem[];
  timezone: string;
}) {
  const dayKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const session of sessions) {
      keys.add(sessionDayKey(session.startTime, timezone));
    }
    return Array.from(keys);
  }, [sessions, timezone]);

  return (
    <div className="sr-only" aria-hidden="true">
      {dayKeys.map((day) => (
        <span key={`day-${day}`} id={`day-${day}`} />
      ))}
      {sessions.map((session) => (
        <span key={`session-${session.id}`} id={`session-${session.id}`} />
      ))}
    </div>
  );
}

interface Track {
  id: string;
  name: string;
  color: string | null;
  marketingDescription?: string | null;
}

interface SessionItem extends ScheduleSessionDetail {
  trackId: string | null;
}

interface ScheduleClientProps {
  eventSlug: string;
  timezone: string;
  tracks: Track[];
  sessions: SessionItem[];
  /** Show the attendee directory link only when enabled. */
  directoryEnabled?: boolean;
  /** Use Orbit's dense grid or table presentation, or Broadside's timeline column. */
  visualTemplate?: 'orbit' | 'broadside';
}

type ScheduleViewMode = 'grid' | 'table';

const SORT_COLUMNS: Array<{ id: ScheduleTableSortColumn; label: string }> = [
  { id: 'time', label: 'Time' },
  { id: 'title', label: 'Session' },
  { id: 'speaker', label: 'Speaker' },
  { id: 'track', label: 'Track' },
  { id: 'room', label: 'Room' },
];

function sessionDetailHref(eventSlug: string, sessionId: string): string {
  return `/events/${eventSlug}/schedule/${sessionId}`;
}

function formatSessionTimeRange(
  session: SessionItem,
  timezone: string
): string {
  return `${tzTime(session.startTime, timezone)} – ${tzTime(session.endTime, timezone)}`;
}

function SortHeaderButton({
  column,
  label,
  sort,
  onSort,
}: {
  column: ScheduleTableSortColumn;
  label: string;
  sort: ScheduleTableSortState;
  onSort: (column: ScheduleTableSortColumn) => void;
}) {
  const active = sort.column === column;
  const ariaSort = active
    ? sort.direction === 'asc'
      ? 'ascending'
      : 'descending'
    : 'none';

  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className="px-3 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-600 sm:px-4"
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className="inline-flex items-center gap-1 rounded-sm text-gray-700 hover:text-nebula-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
        aria-label={
          active
            ? `Sort by ${label}, currently ${sort.direction === 'asc' ? 'ascending' : 'descending'}. Activate to reverse.`
            : `Sort by ${label}`
        }
      >
        {label}
        {active ? (
          sort.direction === 'asc' ? (
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          )
        ) : (
          <ArrowUpDown className="h-3.5 w-3.5 text-gray-400" aria-hidden />
        )}
      </button>
    </th>
  );
}

function TimelineScheduleView({
  eventSlug,
  timezone,
  filteredSessions,
  selectedTrackId,
}: {
  eventSlug: string;
  timezone: string;
  filteredSessions: SessionItem[];
  selectedTrackId: string | null;
}) {
  const sortedSessions = useMemo(
    () =>
      sortScheduleSessions(filteredSessions, {
        column: 'time',
        direction: 'asc',
      }),
    [filteredSessions]
  );

  if (filteredSessions.length === 0) {
    return (
      <div className="rounded-lg border border-stone-200 bg-white p-12 text-center">
        <p className="text-stone-600">
          {selectedTrackId
            ? 'No sessions found for this track'
            : 'No sessions have been published yet'}
        </p>
      </div>
    );
  }

  return (
    <ol
      className="vt-schedule-timeline space-y-0"
      data-schedule-variant="timeline-column"
      data-testid="schedule-timeline"
    >
      {sortedSessions.map((session) => {
        const href = sessionDetailHref(eventSlug, session.id);
        return (
          <li
            key={session.id}
            data-session-id={session.id}
            className="vt-schedule-row relative scroll-mt-24 py-6 pl-2"
          >
            <span
              className="absolute top-8 -left-[1.4rem] h-3 w-3 rounded-full border-2 border-stone-400 bg-[#faf9f7]"
              aria-hidden
            />
            <Link
              href={href}
              aria-label={`View session details for ${session.title}`}
              className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-500"
            >
              <p className="vt-meta-label mb-2">
                {tzDate(session.startTime, timezone)} ·{' '}
                {formatSessionTimeRange(session, timezone)}
              </p>
              <p className="vt-schedule-title text-xl font-semibold text-stone-950 sm:text-2xl">
                {session.title}
              </p>
              {session.speakerName ? (
                <p className="mt-2 text-base text-stone-600">
                  {session.speakerName}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-stone-500">
                {session.trackName ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: session.trackColor || '#57534e',
                      }}
                      aria-hidden
                    />
                    {session.trackName}
                  </span>
                ) : null}
                {session.roomName ? <span>{session.roomName}</span> : null}
                {session.hasVirtualSession ? (
                  <span className="inline-flex items-center gap-1">
                    <Video className="h-3.5 w-3.5" aria-hidden />
                    Virtual
                  </span>
                ) : null}
              </div>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

function TableScheduleView({
  eventSlug,
  timezone,
  filteredSessions,
  selectedTrackId,
}: {
  eventSlug: string;
  timezone: string;
  filteredSessions: SessionItem[];
  selectedTrackId: string | null;
}) {
  const [sort, setSort] = useState<ScheduleTableSortState>({
    column: 'time',
    direction: 'asc',
  });

  const sortedSessions = useMemo(
    () => sortScheduleSessions(filteredSessions, sort),
    [filteredSessions, sort]
  );

  const handleSort = useCallback((column: ScheduleTableSortColumn) => {
    setSort((current) => nextScheduleTableSort(current, column));
  }, []);

  if (filteredSessions.length === 0) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
        <p className="text-gray-600">
          {selectedTrackId
            ? 'No sessions found for this track'
            : 'No sessions have been published yet'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-schedule-variant="dense-grid">
      {/* Mobile sort controls (column headers are desktop-only). */}
      <div className="flex flex-wrap items-center gap-2 md:hidden">
        <label
          htmlFor="schedule-table-sort"
          className="text-sm font-medium text-gray-700"
        >
          Sort by
        </label>
        <select
          id="schedule-table-sort"
          value={sort.column}
          onChange={(e) => {
            const column = e.target.value as ScheduleTableSortColumn;
            // Selecting a column sets it ascending; the Asc/Desc button toggles.
            setSort({ column, direction: 'asc' });
          }}
          className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
        >
          {SORT_COLUMNS.map((col) => (
            <option key={col.id} value={col.id}>
              {col.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => handleSort(sort.column)}
          className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          aria-label={
            sort.direction === 'asc'
              ? 'Currently ascending. Activate to sort descending.'
              : 'Currently descending. Activate to sort ascending.'
          }
        >
          {sort.direction === 'asc' ? (
            <ArrowUp className="h-4 w-4" aria-hidden />
          ) : (
            <ArrowDown className="h-4 w-4" aria-hidden />
          )}
          {sort.direction === 'asc' ? 'Asc' : 'Desc'}
        </button>
      </div>

      {/* Mobile: stacked linked rows (no flip); desktop: full sortable table */}
      <ul
        className="divide-y divide-gray-200 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm md:hidden"
        data-testid="schedule-table-mobile"
      >
        {sortedSessions.map((session) => {
          const href = sessionDetailHref(eventSlug, session.id);
          return (
            <li
              key={session.id}
              data-session-id={session.id}
              className="scroll-mt-24"
            >
              <Link
                href={href}
                aria-label={`View session details for ${session.title}`}
                className="block px-4 py-4 transition-colors hover:bg-nebula-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-nebula-500"
              >
                <p className="text-xs font-medium text-gray-500">
                  {tzDate(session.startTime, timezone)} ·{' '}
                  {formatSessionTimeRange(session, timezone)}
                </p>
                <p
                  data-testid="session-summary-title"
                  className="mt-1 text-base font-semibold text-gray-900"
                >
                  {session.title}
                </p>
                {session.speakerName && (
                  <p className="mt-1 text-sm text-gray-600">
                    {session.speakerName}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                  {session.trackName && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{
                          backgroundColor: session.trackColor || '#3b82f6',
                        }}
                        aria-hidden
                      />
                      {session.trackName}
                    </span>
                  )}
                  {session.roomName && <span>{session.roomName}</span>}
                  {session.hasVirtualSession && (
                    <span className="inline-flex items-center gap-1 text-rocket-700">
                      <Video className="h-3.5 w-3.5" aria-hidden />
                      Virtual
                    </span>
                  )}
                </div>
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="hidden overflow-x-auto rounded-lg border border-gray-200 bg-white shadow-sm md:block">
        <table
          className="min-w-[44rem] w-full border-collapse text-sm"
          data-testid="schedule-table"
        >
          <caption className="sr-only">
            Conference schedule. Columns are sortable. Default sort is by time.
          </caption>
          <thead className="border-b border-gray-200 bg-gray-50">
            <tr>
              {SORT_COLUMNS.map((col) => (
                <SortHeaderButton
                  key={col.id}
                  column={col.id}
                  label={col.label}
                  sort={sort}
                  onSort={handleSort}
                />
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {sortedSessions.map((session) => {
              const href = sessionDetailHref(eventSlug, session.id);
              return (
                <tr
                  key={session.id}
                  data-session-id={session.id}
                  className="vt-schedule-row scroll-mt-24 transition-colors hover:bg-nebula-50/60"
                >
                  <td className="whitespace-nowrap px-3 py-3 align-top text-gray-700 sm:px-4">
                    <div className="font-medium text-gray-900">
                      {tzDate(session.startTime, timezone)}
                    </div>
                    <div className="text-xs text-gray-500">
                      {formatSessionTimeRange(session, timezone)}
                    </div>
                    <div className="sr-only">
                      {tzTimeWithZone(session.startTime, timezone)}
                    </div>
                  </td>
                  <td className="max-w-xs px-3 py-3 align-top sm:px-4">
                    <Link
                      href={href}
                      data-testid="session-summary-title"
                      aria-label={`View session details for ${session.title}`}
                      className="font-semibold text-nebula-800 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
                    >
                      {session.title}
                    </Link>
                    {session.hasVirtualSession && (
                      <div className="mt-1">
                        <Link
                          href={`/events/${eventSlug}/virtual/${session.id}`}
                          className="inline-flex items-center gap-1 text-xs font-medium text-rocket-700 hover:underline"
                        >
                          <Video className="h-3.5 w-3.5" aria-hidden />
                          Virtual session
                        </Link>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 align-top text-gray-700 sm:px-4">
                    {session.speakerName || (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-3 py-3 align-top text-gray-700 sm:px-4">
                    {session.trackName ? (
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{
                            backgroundColor: session.trackColor || '#3b82f6',
                          }}
                          aria-hidden
                        />
                        {session.trackName}
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-3 py-3 align-top text-gray-700 sm:px-4">
                    {session.roomName || (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function ScheduleClient({
  eventSlug,
  tracks,
  sessions,
  timezone,
  directoryEnabled = false,
  visualTemplate = 'orbit',
}: ScheduleClientProps) {
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  // Default the schedule to a sortable table while allowing an optional board. Broadside uses its
  // timeline column and hides the dense-grid toggle.
  const isBroadside = visualTemplate === 'broadside';
  const [viewMode, setViewMode] = useState<ScheduleViewMode>('table');
  const [scrollToTrackId, setScrollToTrackId] = useState<string | null>(null);

  const filteredSessions = useMemo(
    () =>
      selectedTrackId
        ? sessions.filter((session) => session.trackId === selectedTrackId)
        : sessions,
    [selectedTrackId, sessions]
  );

  const handleScrollToTrackHandled = useCallback(() => {
    setScrollToTrackId(null);
  }, []);

  const selectTrack = (trackId: string | null) => {
    // Filter by track (existing behavior). In grid view, also scroll the
    // matching column into view so mobile horizontal scroll lands on it.
    if (viewMode === 'grid' && trackId !== null) {
      setScrollToTrackId(trackId);
    }
    setSelectedTrackId(trackId);
  };

  return (
    <div
      className={
        isBroadside ? 'min-h-screen bg-[#faf9f7]' : 'min-h-screen bg-gray-50'
      }
      data-schedule-variant={
        isBroadside ? 'timeline-column' : 'dense-grid'
      }
    >
      <ScheduleDeepLinkTargets sessions={sessions} timezone={timezone} />
      <div
        className={`mx-auto px-4 py-12 sm:px-6 lg:px-8 ${
          isBroadside ? 'max-w-3xl' : 'max-w-7xl'
        }`}
      >
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1
              className={
                isBroadside
                  ? 'vt-hero-display text-4xl text-stone-950 sm:text-5xl'
                  : 'text-4xl font-bold text-gray-900'
              }
            >
              Conference Schedule
            </h1>
            {sessions[0] && (
              <p className="mt-2 text-sm text-gray-500" data-testid="schedule-timezone-note">
                {allTimesInZoneLabel(timezone, sessions[0].startTime)}
              </p>
            )}
            {directoryEnabled ? (
              <SignedInOnly>
                <p className="mt-3 text-sm">
                  <Link
                    href={`/events/${eventSlug}/directory`}
                    className="font-medium text-nebula-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
                  >
                    Browse attendee directory
                  </Link>
                </p>
              </SignedInOnly>
            ) : null}
          </div>

          {!isBroadside ? (
          <div
            className="inline-flex rounded-lg border border-gray-300 bg-white p-1 shadow-sm"
            role="group"
            aria-label="Schedule view"
          >
            <button
              type="button"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                viewMode === 'grid'
                  ? 'bg-nebula-700 text-white shadow-sm'
                  : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              <LayoutGrid className="h-4 w-4" aria-hidden />
              Grid
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                viewMode === 'table'
                  ? 'bg-nebula-700 text-white shadow-sm'
                  : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              <List className="h-4 w-4" aria-hidden />
              Table
            </button>
          </div>
          ) : null}
        </div>

        {tracks.length > 0 && (
          <div className="mb-8">
            <p className="mb-3 text-sm font-medium text-gray-700" id="track-nav-label">
              Tracks
            </p>
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-labelledby="track-nav-label"
            >
              <button
                type="button"
                aria-pressed={selectedTrackId === null}
                onClick={() => selectTrack(null)}
                className={`rounded-full px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 ${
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
                  onClick={() => selectTrack(track.id)}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 ${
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
                  <span className="inline-flex items-center gap-2">
                    {selectedTrackId !== track.id && (
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: track.color || '#3b82f6' }}
                        aria-hidden
                      />
                    )}
                    {track.name}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <ScheduleTrackGuide tracks={tracks} selectedTrackId={selectedTrackId} />

        {isBroadside ? (
          <TimelineScheduleView
            eventSlug={eventSlug}
            timezone={timezone}
            filteredSessions={filteredSessions}
            selectedTrackId={selectedTrackId}
          />
        ) : viewMode === 'grid' ? (
          <ScheduleBoardView
            eventSlug={eventSlug}
            timezone={timezone}
            tracks={tracks}
            sessions={filteredSessions}
            selectedTrackId={selectedTrackId}
            scrollToTrackId={scrollToTrackId}
            onScrollToTrackHandled={handleScrollToTrackHandled}
          />
        ) : (
          <TableScheduleView
            eventSlug={eventSlug}
            timezone={timezone}
            filteredSessions={filteredSessions}
            selectedTrackId={selectedTrackId}
          />
        )}
      </div>
    </div>
  );
}
