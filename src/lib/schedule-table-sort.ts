/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** Columns attendees can sort the public schedule table by (#721). */
export type ScheduleTableSortColumn =
  | 'time'
  | 'title'
  | 'speaker'
  | 'track'
  | 'room';

export type ScheduleTableSortDirection = 'asc' | 'desc';

export interface ScheduleTableSortState {
  column: ScheduleTableSortColumn;
  direction: ScheduleTableSortDirection;
}

/** Minimal session fields needed for table sorting. */
export interface ScheduleTableSortableSession {
  id: string;
  title: string;
  startTime: string;
  speakerName?: string | null;
  trackName?: string | null;
  roomName?: string | null;
}

function sortValue(
  session: ScheduleTableSortableSession,
  column: ScheduleTableSortColumn
): string | number {
  switch (column) {
    case 'time':
      return new Date(session.startTime).getTime();
    case 'title':
      return session.title.trim().toLocaleLowerCase();
    case 'speaker':
      return (session.speakerName ?? '').trim().toLocaleLowerCase();
    case 'track':
      return (session.trackName ?? '').trim().toLocaleLowerCase();
    case 'room':
      return (session.roomName ?? '').trim().toLocaleLowerCase();
  }
}

/**
 * Stable multi-key compare: primary column, then start time, then title, then id.
 * Empty string values sort after non-empty (missing speaker/track/room last in asc).
 */
export function compareScheduleSessions(
  a: ScheduleTableSortableSession,
  b: ScheduleTableSortableSession,
  sort: ScheduleTableSortState
): number {
  const av = sortValue(a, sort.column);
  const bv = sortValue(b, sort.column);
  let primary = 0;

  if (typeof av === 'number' && typeof bv === 'number') {
    primary = av - bv;
  } else {
    const as = String(av);
    const bs = String(bv);
    if (!as && bs) primary = 1;
    else if (as && !bs) primary = -1;
    else primary = as.localeCompare(bs, undefined, { sensitivity: 'base' });
  }

  if (primary === 0 && sort.column !== 'time') {
    primary =
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
  }
  if (primary === 0) {
    primary = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  }
  if (primary === 0) {
    primary = a.id.localeCompare(b.id);
  }

  return sort.direction === 'asc' ? primary : -primary;
}

export function sortScheduleSessions<T extends ScheduleTableSortableSession>(
  sessions: T[],
  sort: ScheduleTableSortState
): T[] {
  return [...sessions].sort((a, b) => compareScheduleSessions(a, b, sort));
}

export function nextScheduleTableSort(
  current: ScheduleTableSortState,
  column: ScheduleTableSortColumn
): ScheduleTableSortState {
  if (current.column === column) {
    return {
      column,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
    };
  }
  // Time defaults ascending (chronological); text columns default A→Z.
  return { column, direction: 'asc' };
}
