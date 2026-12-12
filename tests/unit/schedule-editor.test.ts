/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  buildScheduleChangeEvents,
  durationForTalkFormat,
  evaluateSchedulePlacement,
  filterPublicScheduleSessions,
  isSessionWithinEventWindow,
  moveEndTime,
  resizeEndTime,
  scheduleDateKey,
  sessionTypeForTalkFormat,
  zonedScheduleTime,
} from '@/lib/schedule-editor';

const room = {
  id: 'room_main',
  name: 'Main Hall',
  capacity: 100,
  roomType: 'MAIN_STAGE' as const,
};

const session = {
  id: 'session_one',
  title: 'Opening Keynote',
  roomId: 'room_main',
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T15:00:00.000Z',
  speakerName: 'Ada Lovelace',
  sessionType: 'KEYNOTE' as const,
  capacityOverride: 150,
};

describe('schedule placement guards', () => {
  it('hard-blocks room overlaps but returns capacity and room-fit warnings', () => {
    const candidate = {
      ...session,
      id: 'session_two',
      title: 'Workshop Lab',
      roomId: null,
      speakerName: 'Grace Hopper',
      sessionType: 'WORKSHOP' as const,
    };
    const result = evaluateSchedulePlacement(
      candidate,
      {
        roomId: room.id,
        startTime: '2027-04-08T14:30:00.000Z',
        endTime: '2027-04-08T15:30:00.000Z',
      },
      [session],
      [room]
    );

    expect(result.blocked).toBe(true);
    expect(result.errors).toContain(
      'Main Hall is already booked for "Opening Keynote" in this time slot.'
    );
    expect(result.warnings).toEqual([
      'Expected capacity (150) exceeds Main Hall (100).',
      'workshop sessions are not a typical fit for Main Hall.',
    ]);
  });

  it('hard-blocks when the same speaker overlaps in a different room (#743)', () => {
    const result = evaluateSchedulePlacement(
      { ...session, id: 'session_two', title: 'Second Stage', roomId: null },
      {
        roomId: 'room_breakout',
        startTime: '2027-04-08T14:30:00.000Z',
        endTime: '2027-04-08T15:30:00.000Z',
      },
      [session],
      [room, { ...room, id: 'room_breakout', name: 'Breakout' }]
    );

    expect(result.blocked).toBe(true);
    expect(result.errors).toContain(
      'Ada Lovelace is already scheduled for "Opening Keynote" in this time slot.'
    );
  });

  it('hard-blocks speaker overlap even when the candidate is unassigned', () => {
    const result = evaluateSchedulePlacement(
      { ...session, id: 'session_two', title: 'Unassigned talk', roomId: null },
      {
        roomId: null,
        startTime: '2027-04-08T14:15:00.000Z',
        endTime: '2027-04-08T14:45:00.000Z',
      },
      [session],
      [room]
    );

    expect(result.blocked).toBe(true);
    expect(result.errors[0]).toMatch(/Ada Lovelace is already scheduled/);
  });

  it('does not warn on capacity when room.capacity is null (#1251)', () => {
    const result = evaluateSchedulePlacement(
      {
        ...session,
        id: 'session_two',
        title: 'Uncapped room talk',
        speakerName: 'Grace Hopper',
        capacityOverride: 999,
      },
      {
        roomId: room.id,
        startTime: '2027-04-08T16:00:00.000Z',
        endTime: '2027-04-08T17:00:00.000Z',
      },
      [session],
      [{ ...room, capacity: null }]
    );

    expect(result.blocked).toBe(false);
    expect(result.warnings.some((w) => /capacity/i.test(w))).toBe(false);
  });

  it('allows adjacent back-to-back sessions for the same room and speaker', () => {
    const result = evaluateSchedulePlacement(
      {
        ...session,
        id: 'session_two',
        title: 'Follow-up',
        capacityOverride: null,
      },
      {
        roomId: room.id,
        startTime: '2027-04-08T15:00:00.000Z',
        endTime: '2027-04-08T16:00:00.000Z',
      },
      [session],
      [room]
    );

    expect(result.blocked).toBe(false);
    expect(result.errors).toEqual([]);
  });

  it('allows non-overlapping concurrent sessions for different rooms and speakers', () => {
    const result = evaluateSchedulePlacement(
      {
        ...session,
        id: 'session_two',
        title: 'Parallel track',
        speakerName: 'Grace Hopper',
        capacityOverride: null,
        sessionType: 'TALK' as const,
      },
      {
        roomId: 'room_breakout',
        startTime: '2027-04-08T14:00:00.000Z',
        endTime: '2027-04-08T15:00:00.000Z',
      },
      [session],
      [room, { ...room, id: 'room_breakout', name: 'Breakout', roomType: 'WORKSHOP' as const }]
    );

    expect(result.blocked).toBe(false);
    expect(result.errors).toEqual([]);
  });
});

describe('isSessionWithinEventWindow', () => {
  const eventStart = '2027-03-23T12:00:00.000Z';
  const eventEnd = '2027-03-24T22:00:00.000Z';

  it('accepts sessions fully inside the event window', () => {
    expect(
      isSessionWithinEventWindow(
        '2027-03-23T13:00:00.000Z',
        '2027-03-23T14:00:00.000Z',
        eventStart,
        eventEnd
      )
    ).toBe(true);
  });

  it('rejects sessions that start before the event or end after it', () => {
    expect(
      isSessionWithinEventWindow(
        '2027-03-22T13:00:00.000Z',
        '2027-03-22T14:00:00.000Z',
        eventStart,
        eventEnd
      )
    ).toBe(false);
    expect(
      isSessionWithinEventWindow(
        '2027-03-24T21:00:00.000Z',
        '2027-03-24T23:00:00.000Z',
        eventStart,
        eventEnd
      )
    ).toBe(false);
  });
});

describe('filterPublicScheduleSessions', () => {
  const eventStart = '2027-03-23T12:00:00.000Z';
  const eventEnd = '2027-03-24T22:00:00.000Z';
  const visible = {
    id: 'visible',
    isPublished: true,
    startTime: '2027-03-23T13:00:00.000Z',
    endTime: '2027-03-23T14:00:00.000Z',
  };

  it('reports no public content when there are zero sessions', () => {
    expect(filterPublicScheduleSessions([], eventStart, eventEnd)).toEqual([]);
  });

  it('excludes unpublished and out-of-window sessions', () => {
    expect(
      filterPublicScheduleSessions(
        [
          { ...visible, id: 'draft', isPublished: false },
          {
            ...visible,
            id: 'outside',
            startTime: '2027-03-25T13:00:00.000Z',
            endTime: '2027-03-25T14:00:00.000Z',
          },
        ],
        eventStart,
        eventEnd
      )
    ).toEqual([]);
  });

  it('keeps a published session inside the event window', () => {
    expect(filterPublicScheduleSessions([visible], eventStart, eventEnd)).toEqual([
      visible,
    ]);
  });
});

describe('schedule timing helpers', () => {
  it('preserves duration when moving and snaps resize changes to 15 minutes', () => {
    expect(
      moveEndTime(
        '2027-04-08T16:00:00.000Z',
        session.startTime,
        session.endTime
      ).toISOString()
    ).toBe('2027-04-08T17:00:00.000Z');
    expect(resizeEndTime(session.startTime, session.endTime, -22).toISOString()).toBe(
      '2027-04-08T14:45:00.000Z'
    );
  });

  it('maps CFP formats and published change event names deterministically', () => {
    expect(durationForTalkFormat('WORKSHOP')).toBe(90);
    expect(sessionTypeForTalkFormat('SESSION')).toBe('TALK');
    expect(
      buildScheduleChangeEvents(
        {
          roomId: 'room_a',
          startTime: session.startTime,
          endTime: session.endTime,
        },
        {
          roomId: 'room_b',
          startTime: '2027-04-08T15:00:00.000Z',
          endTime: '2027-04-08T16:00:00.000Z',
        }
      )
    ).toEqual(['session.room_changed', 'session.time_changed']);
  });

  it('converts event-local grid slots through daylight-saving offsets', () => {
    const instant = zonedScheduleTime(
      '2027-04-08',
      9,
      30,
      'America/New_York'
    );
    expect(instant.toISOString()).toBe('2027-04-08T13:30:00.000Z');
    expect(scheduleDateKey(instant, 'America/New_York')).toBe('2027-04-08');
  });
});
