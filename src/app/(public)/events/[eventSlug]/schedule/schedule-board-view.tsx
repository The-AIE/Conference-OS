'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Clock, MapPin, Video } from 'lucide-react';
import { tzTime, tzTimeWithZone } from '@/lib/format-time';
import { scheduleDateKey, zonedScheduleTime } from '@/lib/schedule-editor';
import {
  SCHEDULE_BOARD_SLOT_HEIGHT,
  SCHEDULE_BOARD_TIME_AXIS_WIDTH,
  SCHEDULE_SLOT_MINUTES,
  buildSlotMinutes,
  buildTrackBoardColumns,
  dayTimeWindow,
  sessionBoardPosition,
  sessionDayKeys,
  type TrackColumnInput,
} from '@/lib/schedule-board-layout';
import { sessionDayLabel, type ScheduleSessionDetail } from './session-detail';

export interface BoardSession extends ScheduleSessionDetail {
  trackId: string | null;
}

interface ScheduleBoardViewProps {
  eventSlug: string;
  timezone: string;
  tracks: TrackColumnInput[];
  sessions: BoardSession[];
  selectedTrackId: string | null;
  /** When a track pill is chosen while "All Tracks" is active, scroll that column into view. */
  scrollToTrackId?: string | null;
  onScrollToTrackHandled?: () => void;
}

function formatAxisTime(minute: number, dayKey: string, timeZone: string): string {
  const time = zonedScheduleTime(
    dayKey,
    Math.floor(minute / 60),
    minute % 60,
    timeZone
  );
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(time);
}

function dayTabLabel(dayKey: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(zonedScheduleTime(dayKey, 12, 0, timeZone));
}

export function ScheduleBoardView({
  eventSlug,
  timezone,
  tracks,
  sessions,
  selectedTrackId,
  scrollToTrackId = null,
  onScrollToTrackHandled,
}: ScheduleBoardViewProps) {
  const dayKeys = useMemo(
    () => sessionDayKeys(sessions, timezone),
    [sessions, timezone]
  );
  const [selectedDay, setSelectedDay] = useState(dayKeys[0] ?? '');
  const columnRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());

  // Derive a valid day when sessions/timezone change invalidate the selection
  // (avoids setState-in-effect). User/hash updates still write selectedDay.
  const activeDay =
    dayKeys.length === 0
      ? ''
      : dayKeys.includes(selectedDay)
        ? selectedDay
        : (dayKeys[0] ?? '');

  // Honor #day-YYYY-MM-DD and #session-<id> deep links from speakers/other pages.
  useEffect(() => {
    if (typeof window === 'undefined' || dayKeys.length === 0) return;

    const applyHash = () => {
      const raw = window.location.hash.replace(/^#/, '');
      if (!raw) return;
      if (raw.startsWith('day-')) {
        const day = raw.slice(4);
        if (dayKeys.includes(day)) setSelectedDay(day);
        return;
      }
      if (raw.startsWith('session-')) {
        const id = raw.slice('session-'.length);
        const session = sessions.find((item) => item.id === id);
        if (!session) return;
        const day = scheduleDateKey(session.startTime, timezone);
        if (dayKeys.includes(day)) setSelectedDay(day);
      }
    };

    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [dayKeys, sessions, timezone]);

  const daySessions = useMemo(
    () =>
      sessions.filter(
        (session) => scheduleDateKey(session.startTime, timezone) === activeDay
      ),
    [sessions, activeDay, timezone]
  );

  // After the selected day materializes the target card, scroll it into view.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw.startsWith('session-')) return;
    const id = raw.slice('session-'.length);
    const node = document.getElementById(`session-${id}`);
    if (node) {
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [activeDay, daySessions]);

  const columns = useMemo(
    () => buildTrackBoardColumns(tracks, daySessions, selectedTrackId),
    [tracks, daySessions, selectedTrackId]
  );

  const { startMinute, endMinute } = useMemo(
    () => dayTimeWindow(daySessions, activeDay || dayKeys[0] || '1970-01-01', timezone),
    [daySessions, activeDay, dayKeys, timezone]
  );
  const slotMinutes = useMemo(
    () => buildSlotMinutes(startMinute, endMinute),
    [startMinute, endMinute]
  );

  useEffect(() => {
    if (!scrollToTrackId) return;
    const node = columnRefs.current.get(scrollToTrackId);
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
    onScrollToTrackHandled?.();
  }, [scrollToTrackId, columns, onScrollToTrackHandled]);

  if (sessions.length === 0) {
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

  if (columns.length === 0) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
        <p className="text-gray-600">No sessions found for this track</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {dayKeys.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Schedule day">
          {dayKeys.map((day) => (
            <button
              key={day}
              type="button"
              aria-pressed={activeDay === day}
              onClick={() => setSelectedDay(day)}
              className={`scroll-mt-24 rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                activeDay === day
                  ? 'bg-nebula-700 text-white'
                  : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              {dayTabLabel(day, timezone)}
            </button>
          ))}
        </div>
      )}

      {dayKeys.length === 1 && activeDay && (
        <h2 className="scroll-mt-24 text-xl font-bold text-gray-900">
          {sessionDayLabel(
            daySessions[0]?.startTime ??
              zonedScheduleTime(activeDay, 12, 0, timezone).toISOString(),
            timezone
          )}
        </h2>
      )}

      {/* Fluid board — track columns share the container width and shrink to
          fit. overflow-x-auto is a last-resort containment for many tracks so
          document width never exceeds the viewport (responsive a11y gate). */}
      <div className="w-full max-w-full overflow-x-auto overscroll-x-contain rounded-lg border border-gray-200 bg-white shadow-sm">
        <div
          className="grid w-full min-w-0"
          style={{
            gridTemplateColumns: `${SCHEDULE_BOARD_TIME_AXIS_WIDTH}px repeat(${columns.length}, minmax(0, 1fr))`,
          }}
          role="region"
          aria-label="Visual schedule by track"
        >
          <div
            className="sticky left-0 z-30 border-b border-r border-gray-200 bg-gray-50 p-3 text-xs font-semibold text-gray-600"
            aria-hidden
          >
            Time
          </div>
          {columns.map((column) => (
            <div
              key={column.id}
              ref={(el) => {
                columnRefs.current.set(column.id, el);
              }}
              id={`track-column-${column.id}`}
              className="border-b border-r border-gray-200 p-3 last:border-r-0"
              style={{
                backgroundColor: column.color
                  ? `${column.color}18`
                  : 'rgb(249 250 251)',
                borderTopWidth: 4,
                borderTopColor: column.color || '#9ca3af',
                borderTopStyle: 'solid',
              }}
              role="group"
              aria-labelledby={`track-column-${column.id}-heading`}
            >
              <p
                id={`track-column-${column.id}-heading`}
                className="truncate text-sm font-semibold text-gray-900"
                title={column.name}
              >
                {column.name}
              </p>
              <p className="text-xs text-gray-700">
                {column.sessions.length}{' '}
                {column.sessions.length === 1 ? 'session' : 'sessions'} on this
                day
              </p>
            </div>
          ))}

          <div className="sticky left-0 z-20 bg-gray-50" aria-hidden>
            {slotMinutes.map((minute) => (
              <div
                key={minute}
                className="border-b border-r border-gray-100 px-2 pt-1 text-right text-[10px] text-gray-500"
                style={{ height: SCHEDULE_BOARD_SLOT_HEIGHT }}
              >
                {minute % 30 === 0
                  ? formatAxisTime(minute, activeDay, timezone)
                  : ''}
              </div>
            ))}
          </div>

          {columns.map((column) => (
            <div
              key={column.id}
              className="relative border-r border-gray-100 last:border-r-0"
              style={{ height: slotMinutes.length * SCHEDULE_BOARD_SLOT_HEIGHT }}
              role="group"
              aria-labelledby={`track-column-${column.id}-heading`}
            >
              {slotMinutes.map((minute) => (
                <div
                  key={minute}
                  className="border-b border-gray-50"
                  style={{ height: SCHEDULE_BOARD_SLOT_HEIGHT }}
                  aria-hidden
                />
              ))}
              {column.sessions.map((session) => {
                const { top, height } = sessionBoardPosition(
                  session,
                  startMinute,
                  timezone,
                  {
                    slotMinutes: SCHEDULE_SLOT_MINUTES,
                    slotHeight: SCHEDULE_BOARD_SLOT_HEIGHT,
                  }
                );
                const detailHref = `/events/${eventSlug}/schedule/${session.id}`;
                return (
                  <Link
                    key={session.id}
                    href={detailHref}
                    data-board-session-id={session.id}
                    aria-label={`${session.title}, ${tzTimeWithZone(session.startTime, timezone)} to ${tzTimeWithZone(session.endTime, timezone)}${session.roomName ? `, ${session.roomName}` : ''}`}
                    className="absolute inset-x-1 z-10 overflow-hidden rounded-md border border-gray-200 border-l-4 bg-white p-2 shadow-sm transition hover:border-nebula-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
                    style={{
                      top,
                      height,
                      borderLeftColor: session.trackColor || column.color || '#307fe2',
                    }}
                  >
                    <span className="block truncate text-xs font-semibold text-gray-900">
                      {session.title}
                    </span>
                    {height >= SCHEDULE_BOARD_SLOT_HEIGHT * 2 && session.speakerName && (
                      <span className="mt-0.5 block truncate text-[11px] text-gray-600">
                        {session.speakerName}
                      </span>
                    )}
                    {height >= SCHEDULE_BOARD_SLOT_HEIGHT * 2 && (
                      <span className="mt-0.5 flex items-center gap-1 text-[10px] text-gray-500">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden />
                        {tzTime(session.startTime, timezone)}–
                        {tzTime(session.endTime, timezone)}
                      </span>
                    )}
                    {height >= SCHEDULE_BOARD_SLOT_HEIGHT * 3 && session.roomName && (
                      <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-gray-500">
                        <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                        {session.roomName}
                      </span>
                    )}
                    {height >= SCHEDULE_BOARD_SLOT_HEIGHT * 3 &&
                      session.hasVirtualSession && (
                        <span className="mt-0.5 flex items-center gap-1 text-[10px] text-rocket-700">
                          <Video className="h-3 w-3 shrink-0" aria-hidden />
                          Virtual
                        </span>
                      )}
                  </Link>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
