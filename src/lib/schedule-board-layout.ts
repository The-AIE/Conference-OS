/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure layout helpers for visual schedule boards (organizer + public).
 * Positioning math only — no React, no drag/drop, no I/O.
 */

import { SCHEDULE_SLOT_MINUTES, scheduleDateKey } from '@/lib/schedule-editor';

/** Pixel height of one 15-minute slot (matches organizer board). */
export const SCHEDULE_BOARD_SLOT_HEIGHT = 44;

/** Default column width for track/room columns in CSS px. */
export const SCHEDULE_BOARD_COLUMN_WIDTH = 220;

/** Sticky time-axis column width in CSS px. */
export const SCHEDULE_BOARD_TIME_AXIS_WIDTH = 84;

/** Column key used for sessions with no track assignment. */
export const NO_TRACK_COLUMN_ID = '__no_track__';

export const NO_TRACK_COLUMN_LABEL = 'General';

export interface TimedSession {
  startTime: string | Date;
  endTime: string | Date;
}

export interface DayTimeWindow {
  startMinute: number;
  endMinute: number;
}

export interface SessionBoardPosition {
  top: number;
  height: number;
  startMinute: number;
  endMinute: number;
}

export interface TrackColumnInput {
  id: string;
  name: string;
  color: string | null;
}

export interface SessionWithTrack {
  trackId: string | null;
  trackName?: string | null;
  trackColor?: string | null;
}

export interface TrackBoardColumn<T extends SessionWithTrack = SessionWithTrack> {
  id: string;
  name: string;
  color: string | null;
  sessions: T[];
}

/**
 * Local wall-clock minutes from midnight in `timeZone` for a UTC instant.
 */
export function scheduleLocalMinutes(
  value: string | Date,
  timeZone: string
): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

/**
 * Day window for a visual board: pad ~1h around sessions, snap to slot grid,
 * default 8:00–18:00 when the day has no sessions.
 */
export function dayTimeWindow(
  sessions: readonly TimedSession[],
  dayKey: string,
  timeZone: string
): DayTimeWindow {
  const onDay = sessions.filter(
    (session) => scheduleDateKey(session.startTime, timeZone) === dayKey
  );
  const earliest = onDay.length
    ? Math.min(
        ...onDay.map((session) => scheduleLocalMinutes(session.startTime, timeZone))
      )
    : 9 * 60;
  const latest = onDay.length
    ? Math.max(
        ...onDay.map((session) => scheduleLocalMinutes(session.endTime, timeZone))
      )
    : 17 * 60;
  return {
    startMinute: Math.max(
      0,
      Math.floor((Math.min(8 * 60, earliest - 60)) / SCHEDULE_SLOT_MINUTES) *
        SCHEDULE_SLOT_MINUTES
    ),
    endMinute: Math.min(
      24 * 60,
      Math.ceil((Math.max(18 * 60, latest + 60)) / SCHEDULE_SLOT_MINUTES) *
        SCHEDULE_SLOT_MINUTES
    ),
  };
}

/** Inclusive-start exclusive-end slot starts for a day window. */
export function buildSlotMinutes(startMinute: number, endMinute: number): number[] {
  const length = Math.max(1, (endMinute - startMinute) / SCHEDULE_SLOT_MINUTES);
  return Array.from(
    { length },
    (_, index) => startMinute + index * SCHEDULE_SLOT_MINUTES
  );
}

/**
 * Absolute top/height for a session block inside a day column.
 * Height is at least one slot so short sessions remain tappable.
 */
export function sessionBoardPosition(
  session: TimedSession,
  windowStartMinute: number,
  timeZone: string,
  options?: {
    slotMinutes?: number;
    slotHeight?: number;
  }
): SessionBoardPosition {
  const slotMinutes = options?.slotMinutes ?? SCHEDULE_SLOT_MINUTES;
  const slotHeight = options?.slotHeight ?? SCHEDULE_BOARD_SLOT_HEIGHT;
  const start = scheduleLocalMinutes(session.startTime, timeZone);
  const end = scheduleLocalMinutes(session.endTime, timeZone);
  const top = ((start - windowStartMinute) / slotMinutes) * slotHeight;
  const height = Math.max(
    slotHeight,
    ((end - start) / slotMinutes) * slotHeight
  );
  return { top, height, startMinute: start, endMinute: end };
}

/**
 * Build ordered track columns for the public (or any track-column) board.
 * - `selectedTrackId === null` → all event tracks that have sessions (or are
 *   listed), plus a General column when any session has no track.
 * - `selectedTrackId` set → only that track's column (filtered sessions).
 * Sessions are sorted by start time within each column.
 */
export function buildTrackBoardColumns<T extends SessionWithTrack & TimedSession>(
  tracks: readonly TrackColumnInput[],
  sessions: readonly T[],
  selectedTrackId: string | null
): TrackBoardColumn<T>[] {
  const byStart = (a: T, b: T) =>
    new Date(a.startTime).getTime() - new Date(b.startTime).getTime();

  if (selectedTrackId) {
    const track = tracks.find((item) => item.id === selectedTrackId);
    const columnSessions = sessions
      .filter((session) => session.trackId === selectedTrackId)
      .slice()
      .sort(byStart);
    if (!track && columnSessions.length === 0) return [];
    return [
      {
        id: selectedTrackId,
        name: track?.name ?? columnSessions[0]?.trackName ?? 'Track',
        color: track?.color ?? columnSessions[0]?.trackColor ?? null,
        sessions: columnSessions,
      },
    ];
  }

  const trackIdsWithSessions = new Set(
    sessions.map((session) => session.trackId).filter((id): id is string => Boolean(id))
  );

  const columns: TrackBoardColumn<T>[] = tracks
    .filter(
      (track) => trackIdsWithSessions.has(track.id) || sessions.length === 0
    )
    .map((track) => ({
      id: track.id,
      name: track.name,
      color: track.color,
      sessions: sessions
        .filter((session) => session.trackId === track.id)
        .slice()
        .sort(byStart),
    }));

  // Keep tracks that appear on sessions but were omitted from the tracks list
  // (defensive — public page only loads tracks with published sessions).
  for (const session of sessions) {
    if (!session.trackId) continue;
    if (columns.some((column) => column.id === session.trackId)) continue;
    columns.push({
      id: session.trackId,
      name: session.trackName ?? 'Track',
      color: session.trackColor ?? null,
      sessions: sessions
        .filter((item) => item.trackId === session.trackId)
        .slice()
        .sort(byStart),
    });
  }

  const untracked = sessions
    .filter((session) => !session.trackId)
    .slice()
    .sort(byStart);
  if (untracked.length > 0) {
    columns.unshift({
      id: NO_TRACK_COLUMN_ID,
      name: NO_TRACK_COLUMN_LABEL,
      color: null,
      sessions: untracked,
    });
  }

  return columns;
}

/**
 * Distinct day keys (YYYY-MM-DD in event timezone) for sessions, sorted.
 */
export function sessionDayKeys(
  sessions: readonly TimedSession[],
  timeZone: string
): string[] {
  const keys = new Set(
    sessions.map((session) => scheduleDateKey(session.startTime, timeZone))
  );
  return [...keys].sort();
}

export { SCHEDULE_SLOT_MINUTES };
