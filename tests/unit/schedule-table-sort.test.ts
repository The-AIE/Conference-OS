/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareScheduleSessions,
  nextScheduleTableSort,
  sortScheduleSessions,
  type ScheduleTableSortableSession,
  type ScheduleTableSortState,
} from '../../src/lib/schedule-table-sort';

function session(
  partial: Partial<ScheduleTableSortableSession> &
    Pick<ScheduleTableSortableSession, 'id' | 'title' | 'startTime'>
): ScheduleTableSortableSession {
  return {
    speakerName: null,
    trackName: null,
    roomName: null,
    ...partial,
  };
}

const fixtures: ScheduleTableSortableSession[] = [
  session({
    id: 's-late',
    title: 'Zebra Keynote',
    startTime: '2027-06-15T18:00:00.000Z',
    speakerName: 'Zed',
    trackName: 'Main',
    roomName: 'Hall B',
  }),
  session({
    id: 's-early',
    title: 'Alpha Workshop',
    startTime: '2027-06-15T14:00:00.000Z',
    speakerName: 'Ada',
    trackName: 'Workshops',
    roomName: 'Room 1',
  }),
  session({
    id: 's-mid',
    title: 'Middle Talk',
    startTime: '2027-06-15T16:00:00.000Z',
    speakerName: null,
    trackName: null,
    roomName: null,
  }),
];

describe('schedule table sort (#721)', () => {
  it('defaults to chronological time ascending', () => {
    const sort: ScheduleTableSortState = { column: 'time', direction: 'asc' };
    const ordered = sortScheduleSessions(fixtures, sort).map((s) => s.id);
    expect(ordered).toEqual(['s-early', 's-mid', 's-late']);
  });

  it('sorts by title ascending and descending', () => {
    const asc = sortScheduleSessions(fixtures, {
      column: 'title',
      direction: 'asc',
    }).map((s) => s.title);
    expect(asc).toEqual(['Alpha Workshop', 'Middle Talk', 'Zebra Keynote']);

    const desc = sortScheduleSessions(fixtures, {
      column: 'title',
      direction: 'desc',
    }).map((s) => s.title);
    expect(desc).toEqual(['Zebra Keynote', 'Middle Talk', 'Alpha Workshop']);
  });

  it('sorts by speaker and places empty speakers last when ascending', () => {
    const ordered = sortScheduleSessions(fixtures, {
      column: 'speaker',
      direction: 'asc',
    }).map((s) => s.id);
    // Ada, Zed, then empty (s-mid)
    expect(ordered).toEqual(['s-early', 's-late', 's-mid']);
  });

  it('sorts by track and room', () => {
    const byTrack = sortScheduleSessions(fixtures, {
      column: 'track',
      direction: 'asc',
    }).map((s) => s.id);
    // Main, Workshops, empty
    expect(byTrack).toEqual(['s-late', 's-early', 's-mid']);

    const byRoom = sortScheduleSessions(fixtures, {
      column: 'room',
      direction: 'asc',
    }).map((s) => s.id);
    // Hall B, Room 1, empty
    expect(byRoom).toEqual(['s-late', 's-early', 's-mid']);
  });

  it('compare is stable on equal primary keys via id', () => {
    const a = session({
      id: 'a',
      title: 'Same',
      startTime: '2027-06-15T14:00:00.000Z',
    });
    const b = session({
      id: 'b',
      title: 'Same',
      startTime: '2027-06-15T14:00:00.000Z',
    });
    const sort: ScheduleTableSortState = { column: 'time', direction: 'asc' };
    expect(compareScheduleSessions(a, b, sort)).toBeLessThan(0);
    expect(compareScheduleSessions(b, a, sort)).toBeGreaterThan(0);
  });

  it('nextScheduleTableSort toggles direction and resets new columns to asc', () => {
    expect(
      nextScheduleTableSort({ column: 'time', direction: 'asc' }, 'time')
    ).toEqual({ column: 'time', direction: 'desc' });
    expect(
      nextScheduleTableSort({ column: 'time', direction: 'desc' }, 'title')
    ).toEqual({ column: 'title', direction: 'asc' });
  });

  it('schedule client drops flip-card interaction and exposes a table', () => {
    const src = readFileSync(
      join(
        process.cwd(),
        'src/app/(public)/events/[eventSlug]/schedule/schedule-client.tsx'
      ),
      'utf8'
    );
    expect(src).toContain('data-testid="schedule-table"');
    expect(src).toContain("viewMode === 'table'");
    expect(src).toContain("useState<ScheduleViewMode>('table')");
    expect(src).not.toMatch(/flippedSessionId|rotateY\(180deg\)|Back to summary/);
    expect(src).toContain('/schedule/${sessionId}');
  });
});
