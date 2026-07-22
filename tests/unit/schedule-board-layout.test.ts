/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  NO_TRACK_COLUMN_ID,
  NO_TRACK_COLUMN_LABEL,
  SCHEDULE_BOARD_SLOT_HEIGHT,
  SCHEDULE_SLOT_MINUTES,
  buildSlotMinutes,
  buildTrackBoardColumns,
  dayTimeWindow,
  scheduleLocalMinutes,
  sessionBoardPosition,
  sessionDayKeys,
} from '@/lib/schedule-board-layout';

const TZ = 'America/New_York';

/** 10:00–11:00 America/New_York on 2027-04-08 (EDT, UTC-4). */
const morning = {
  id: 's1',
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T15:00:00.000Z',
  trackId: 'track_a',
  trackName: 'Track A',
  trackColor: '#f00',
};

/** 11:00–11:30 same day. */
const mid = {
  id: 's2',
  startTime: '2027-04-08T15:00:00.000Z',
  endTime: '2027-04-08T15:30:00.000Z',
  trackId: 'track_b',
  trackName: 'Track B',
  trackColor: '#0f0',
};

/** Keynote with no track, 09:00–09:45. */
const keynote = {
  id: 's3',
  startTime: '2027-04-08T13:00:00.000Z',
  endTime: '2027-04-08T13:45:00.000Z',
  trackId: null as string | null,
  trackName: null as string | null,
  trackColor: null as string | null,
};

/** Next calendar day in event TZ. */
const dayTwo = {
  id: 's4',
  startTime: '2027-04-09T14:00:00.000Z',
  endTime: '2027-04-09T15:00:00.000Z',
  trackId: 'track_a',
  trackName: 'Track A',
  trackColor: '#f00',
};

const tracks = [
  { id: 'track_a', name: 'Track A', color: '#f00' },
  { id: 'track_b', name: 'Track B', color: '#0f0' },
  { id: 'track_c', name: 'Empty Track', color: '#00f' },
];

describe('scheduleLocalMinutes', () => {
  it('returns wall-clock minutes in the event timezone', () => {
    // 10:00 EDT
    expect(scheduleLocalMinutes(morning.startTime, TZ)).toBe(10 * 60);
    // 11:30 EDT
    expect(scheduleLocalMinutes(mid.endTime, TZ)).toBe(11 * 60 + 30);
  });
});

describe('dayTimeWindow', () => {
  it('pads around sessions and snaps to the slot grid', () => {
    const window = dayTimeWindow([morning, mid, keynote], '2027-04-08', TZ);
    // earliest 9:00 → pad to 8:00; latest 11:30 → pad to 12:30 → ceil toward 18:00 floor
    expect(window.startMinute).toBe(8 * 60);
    expect(window.endMinute).toBeGreaterThanOrEqual(12 * 60 + 30);
    expect(window.startMinute % SCHEDULE_SLOT_MINUTES).toBe(0);
    expect(window.endMinute % SCHEDULE_SLOT_MINUTES).toBe(0);
  });

  it('defaults to business hours when the day has no sessions', () => {
    const window = dayTimeWindow([], '2027-04-08', TZ);
    expect(window.startMinute).toBe(8 * 60);
    expect(window.endMinute).toBe(18 * 60);
  });
});

describe('buildSlotMinutes', () => {
  it('builds 15-minute steps between start and end', () => {
    expect(buildSlotMinutes(9 * 60, 10 * 60)).toEqual([
      9 * 60,
      9 * 60 + 15,
      9 * 60 + 30,
      9 * 60 + 45,
    ]);
  });
});

describe('sessionBoardPosition', () => {
  it('places a one-hour session four slots tall from the window start', () => {
    const windowStart = 9 * 60;
    // morning is 10:00–11:00 → 60 min after 9:00
    const pos = sessionBoardPosition(morning, windowStart, TZ);
    expect(pos.top).toBe(((10 * 60 - windowStart) / 15) * SCHEDULE_BOARD_SLOT_HEIGHT);
    expect(pos.height).toBe((60 / 15) * SCHEDULE_BOARD_SLOT_HEIGHT);
    expect(pos.startMinute).toBe(10 * 60);
    expect(pos.endMinute).toBe(11 * 60);
  });

  it('enforces a minimum height of one slot', () => {
    const short = {
      startTime: '2027-04-08T14:00:00.000Z',
      endTime: '2027-04-08T14:05:00.000Z',
    };
    const pos = sessionBoardPosition(short, 10 * 60, TZ);
    expect(pos.height).toBe(SCHEDULE_BOARD_SLOT_HEIGHT);
  });
});

describe('buildTrackBoardColumns', () => {
  it('includes a General column first for untracked sessions when showing all', () => {
    const columns = buildTrackBoardColumns(tracks, [morning, mid, keynote], null);
    expect(columns[0]).toMatchObject({
      id: NO_TRACK_COLUMN_ID,
      name: NO_TRACK_COLUMN_LABEL,
      sessions: [keynote],
    });
    expect(columns.map((c) => c.id)).toEqual([
      NO_TRACK_COLUMN_ID,
      'track_a',
      'track_b',
    ]);
    // Empty Track C has no sessions and is omitted when there are other sessions
    expect(columns.some((c) => c.id === 'track_c')).toBe(false);
  });

  it('filters to a single track when selected', () => {
    const columns = buildTrackBoardColumns(
      tracks,
      [morning, mid, keynote],
      'track_a'
    );
    expect(columns).toHaveLength(1);
    expect(columns[0].id).toBe('track_a');
    expect(columns[0].sessions).toEqual([morning]);
  });

  it('sorts sessions by start time within a column', () => {
    const later = {
      ...morning,
      id: 's1b',
      startTime: '2027-04-08T16:00:00.000Z',
      endTime: '2027-04-08T17:00:00.000Z',
    };
    const earlier = {
      ...morning,
      id: 's1a',
      startTime: '2027-04-08T13:30:00.000Z',
      endTime: '2027-04-08T14:00:00.000Z',
    };
    const columns = buildTrackBoardColumns(tracks, [later, earlier], 'track_a');
    expect(columns[0].sessions.map((s) => s.id)).toEqual(['s1a', 's1b']);
  });
});

describe('sessionDayKeys', () => {
  it('returns sorted unique day keys in the event timezone', () => {
    expect(sessionDayKeys([morning, mid, dayTwo, keynote], TZ)).toEqual([
      '2027-04-08',
      '2027-04-09',
    ]);
  });
});
