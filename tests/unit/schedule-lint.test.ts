/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  lintSchedule,
  scheduleLintRevision,
  type ScheduleLintInput,
  type ScheduleLintSession,
} from '@/lib/schedule-lint';

const room = { id: 'room-main', name: 'Main Hall', capacity: 100 };
const track = { id: 'track-ai', eventId: 'event-one', name: 'Applied AI' };

function session(
  overrides: Partial<ScheduleLintSession> & Pick<ScheduleLintSession, 'id' | 'title'>
): ScheduleLintSession {
  return {
    eventId: 'event-one',
    roomId: room.id,
    trackId: track.id,
    startTime: '2027-04-08T14:00:00.000Z',
    endTime: '2027-04-08T15:00:00.000Z',
    speakerName: 'Ada Lovelace',
    speakers: [],
    sessionType: 'TALK',
    capacityOverride: null,
    ...overrides,
  };
}

function input(sessions: ScheduleLintSession[]): ScheduleLintInput {
  return {
    eventId: 'event-one',
    sessions,
    rooms: [room],
    tracks: [track],
  };
}

describe('full-schedule lint', () => {
  it('finds event-local conflicts and missing data with stable, deduplicated output', () => {
    const alpha = session({
      id: 'session-alpha',
      title: 'Alpha',
      capacityOverride: 150,
      speakers: [
        { id: 'speaker-ada', name: 'ADA LOVELACE' },
        { id: 'speaker-grace', name: 'Grace Hopper' },
      ],
    });
    const beta = session({
      id: 'session-beta',
      title: 'Beta',
      startTime: '2027-04-08T14:30:00.000Z',
      endTime: '2027-04-08T15:30:00.000Z',
      speakerName: ' ada lovelace ',
      speakers: [{ id: 'speaker-grace-two', name: ' grace hopper ' }],
    });
    const adjacent = session({
      id: 'session-adjacent',
      title: 'Adjacent',
      startTime: '2027-04-08T15:30:00.000Z',
      endTime: '2027-04-08T16:00:00.000Z',
      speakerName: 'Lin Chen',
    });
    const incomplete = session({
      id: 'session-incomplete',
      title: '   ',
      roomId: null,
      trackId: null,
      startTime: 'not-a-date',
      endTime: null,
      speakerName: null,
    });
    const otherEvent = session({
      id: 'session-other-event',
      eventId: 'event-two',
      title: 'Other event collision',
      speakerName: 'Ada Lovelace',
    });

    const first = lintSchedule(input([beta, incomplete, otherEvent, adjacent, alpha]));
    const second = lintSchedule(input([alpha, adjacent, otherEvent, incomplete, beta]));

    expect(second).toEqual(first);
    expect(first).toHaveLength(9);
    expect(first.map((finding) => finding.id)).toEqual([
      'room-overlap:session-alpha:session-beta',
      'speaker-overlap:session-alpha:session-beta:ada%20lovelace',
      'speaker-overlap:session-alpha:session-beta:grace%20hopper',
      'invalid-time:session-incomplete',
      'room-capacity:session-alpha:room-main',
      'track-audience-overlap:session-alpha:session-beta',
      'missing-room:session-incomplete',
      'missing-speaker:session-incomplete',
      'missing-title:session-incomplete',
    ]);
    expect(first.find((finding) => finding.code === 'speaker-overlap')?.severity).toBe(
      'error'
    );
    expect(first.find((finding) => finding.code === 'track-audience-overlap')?.message).toContain(
      'not measured popularity'
    );
    expect(first.some((finding) => finding.sessionIds.includes(otherEvent.id))).toBe(false);
    expect(
      first.some(
        (finding) =>
          finding.sessionIds.includes(beta.id) && finding.sessionIds.includes(adjacent.id)
      )
    ).toBe(false);
  });

  it('requires speakers only for speaker-led session types', () => {
    const talk = session({ id: 'talk', title: 'Talk', speakerName: null });
    const breakSession = session({
      id: 'break',
      title: 'Break',
      speakerName: null,
      sessionType: 'BREAK',
      startTime: '2027-04-08T16:00:00.000Z',
      endTime: '2027-04-08T16:15:00.000Z',
    });

    const findings = lintSchedule(input([talk, breakSession]));

    expect(findings.filter((finding) => finding.code === 'missing-speaker')).toEqual([
      expect.objectContaining({ sessionIds: ['talk'] }),
    ]);
  });

  it('warns when a session falls outside the event date window', () => {
    const inside = session({
      id: 'inside',
      title: 'Inside window',
      startTime: '2027-03-23T14:00:00.000Z',
      endTime: '2027-03-23T15:00:00.000Z',
    });
    const outside = session({
      id: 'outside',
      title: 'Day before',
      startTime: '2027-03-22T14:00:00.000Z',
      endTime: '2027-03-22T15:00:00.000Z',
    });

    const findings = lintSchedule({
      ...input([inside, outside]),
      eventStartDate: '2027-03-23T12:00:00.000Z',
      eventEndDate: '2027-03-24T22:00:00.000Z',
    });

    expect(findings.filter((finding) => finding.code === 'outside-event-window')).toEqual([
      expect.objectContaining({
        sessionIds: ['outside'],
        severity: 'warning',
      }),
    ]);
  });

  it('normalizes Unicode and collapses Unicode whitespace across speaker sources', () => {
    const left = session({
      id: 'unicode-left',
      title: 'Unicode left',
      speakerName: ' Jose\u0301\u00a0\u2003Lovelace ',
      trackId: null,
    });
    const right = session({
      id: 'unicode-right',
      title: 'Unicode right',
      roomId: 'room-second',
      trackId: null,
      speakerName: 'Different Person',
      speakers: [{ id: 'speaker-jose', name: ' JOS\u00c9\tLOVELACE ' }],
      startTime: '2027-04-08T14:30:00.000Z',
      endTime: '2027-04-08T15:30:00.000Z',
    });

    const findings = lintSchedule({
      ...input([left, right]),
      rooms: [room, { id: 'room-second', name: 'Second Hall', capacity: 100 }],
    });

    expect(findings.filter((finding) => finding.code === 'speaker-overlap')).toEqual([
      expect.objectContaining({
        id: 'speaker-overlap:unicode-left:unicode-right:jos%C3%A9%20lovelace',
      }),
    ]);
  });

  it('does not turn stale foreign room or track IDs into event-local pair findings', () => {
    const left = session({
      id: 'stale-left',
      title: 'Stale left',
      roomId: 'room-foreign',
      trackId: 'track-foreign',
      speakerName: 'Left Speaker',
    });
    const right = session({
      id: 'stale-right',
      title: 'Stale right',
      roomId: 'room-foreign',
      trackId: 'track-foreign',
      speakerName: 'Right Speaker',
      startTime: '2027-04-08T14:30:00.000Z',
      endTime: '2027-04-08T15:30:00.000Z',
    });
    const findings = lintSchedule({
      ...input([left, right]),
      tracks: [track, { id: 'track-foreign', eventId: 'event-two', name: 'Foreign' }],
    });

    expect(findings.filter((finding) => finding.code === 'missing-room')).toHaveLength(2);
    expect(findings.some((finding) => finding.code === 'room-overlap')).toBe(false);
    expect(findings.some((finding) => finding.code === 'track-audience-overlap')).toBe(false);
  });

  it('flags overlaps across the measured popular-track cohort without flagging lower-ranked tracks', () => {
    const tracks = [
      track,
      { id: 'track-platform', eventId: 'event-one', name: 'Platform Engineering' },
      { id: 'track-security', eventId: 'event-one', name: 'Security' },
    ];
    const rooms = [
      room,
      { id: 'room-two', name: 'Room Two', capacity: 100 },
      { id: 'room-three', name: 'Room Three', capacity: 100 },
    ];
    const alpha = session({ id: 'alpha', title: 'Alpha' });
    const beta = session({
      id: 'beta',
      title: 'Beta',
      roomId: 'room-two',
      trackId: 'track-platform',
      speakerName: 'Grace Hopper',
    });
    const gamma = session({
      id: 'gamma',
      title: 'Gamma',
      roomId: 'room-three',
      trackId: 'track-security',
      speakerName: 'Lin Chen',
    });

    const findings = lintSchedule({
      eventId: 'event-one',
      sessions: [gamma, beta, alpha],
      rooms,
      tracks,
      trackPopularity: {
        available: true,
        lookbackDays: 90,
        uniqueVisitorsByTrackId: {
          'track-ai': 42,
          'track-platform': 31,
          'track-security': 12,
        },
      },
    });

    expect(findings.filter((finding) => finding.code === 'popular-track-overlap')).toEqual([
      expect.objectContaining({
        id: 'popular-track-overlap:alpha:beta',
        message: expect.stringContaining('Applied AI (42 visitors)'),
      }),
    ]);
  });

  it('requires at least two tracks with five visitors for popular-track warnings', () => {
    const platform = {
      id: 'track-platform',
      eventId: 'event-one',
      name: 'Platform Engineering',
    };
    const talkOne = session({ id: 'talk-one', title: 'Talk one' });
    const talkTwo = session({
      id: 'talk-two',
      title: 'Talk two',
      trackId: platform.id,
      roomId: 'room-two',
      speakerName: 'Grace Hopper',
    });

    const findings = lintSchedule({
      eventId: 'event-one',
      sessions: [talkOne, talkTwo],
      rooms: [room, { id: 'room-two', name: 'Room Two', capacity: 100 }],
      tracks: [track, platform],
      trackPopularity: {
        available: true,
        lookbackDays: 90,
        uniqueVisitorsByTrackId: { 'track-ai': 100, 'track-platform': 4 },
      },
    });

    expect(findings.some((finding) => finding.code === 'popular-track-overlap')).toBe(false);
  });

  it('does not classify break blocks as popular-track audience collisions', () => {
    const platform = {
      id: 'track-platform',
      eventId: 'event-one',
      name: 'Platform Engineering',
    };
    const findings = lintSchedule({
      eventId: 'event-one',
      sessions: [
        session({
          id: 'break-one',
          title: 'Break one',
          sessionType: 'BREAK',
          speakerName: null,
        }),
        session({
          id: 'break-two',
          title: 'Break two',
          sessionType: 'BREAK',
          trackId: platform.id,
          roomId: 'room-two',
          speakerName: null,
        }),
      ],
      rooms: [room, { id: 'room-two', name: 'Room Two', capacity: 100 }],
      tracks: [track, platform],
      trackPopularity: {
        available: true,
        lookbackDays: 90,
        uniqueVisitorsByTrackId: { 'track-ai': 100, 'track-platform': 90 },
      },
    });

    expect(findings.some((finding) => finding.code === 'popular-track-overlap')).toBe(false);
  });

  it('includes ties at the measured popularity cohort cutoff', () => {
    const tracks = Array.from({ length: 8 }, (_, index) => ({
      id: `track-${index + 1}`,
      eventId: 'event-one',
      name: `Track ${index + 1}`,
    }));
    const sessions = tracks.map((item, index) =>
      session({
        id: `session-${index + 1}`,
        title: `Session ${index + 1}`,
        trackId: item.id,
        roomId: null,
        speakerName: `Speaker ${index + 1}`,
        startTime:
          index === 1
            ? '2027-04-08T12:00:00.000Z'
            : index === 2
              ? '2027-04-08T12:30:00.000Z'
              : `2027-04-08T${String(index + 14).padStart(2, '0')}:00:00.000Z`,
        endTime:
          index === 1
            ? '2027-04-08T13:00:00.000Z'
            : index === 2
              ? '2027-04-08T13:30:00.000Z'
              : `2027-04-08T${String(index + 14).padStart(2, '0')}:30:00.000Z`,
      })
    );

    const findings = lintSchedule({
      eventId: 'event-one',
      sessions,
      rooms: [],
      tracks,
      trackPopularity: {
        available: true,
        lookbackDays: 90,
        uniqueVisitorsByTrackId: {
          'track-1': 100,
          'track-2': 50,
          'track-3': 50,
          'track-4': 10,
          'track-5': 9,
          'track-6': 8,
          'track-7': 7,
          'track-8': 6,
        },
      },
    });

    expect(findings).toContainEqual(
      expect.objectContaining({ id: 'popular-track-overlap:session-2:session-3' })
    );
  });

  it('does not fire room-capacity when room.capacity is null (#1251)', () => {
    const findings = lintSchedule({
      eventId: 'event-one',
      sessions: [
        session({
          id: 'session-uncapped-room',
          title: 'Big Expectations',
          capacityOverride: 500,
        }),
      ],
      rooms: [{ id: room.id, name: room.name, capacity: null }],
      tracks: [track],
    });

    expect(findings.some((finding) => finding.code === 'room-capacity')).toBe(
      false
    );
  });

  it('still fires room-capacity when room.capacity is set and exceeded', () => {
    const findings = lintSchedule({
      eventId: 'event-one',
      sessions: [
        session({
          id: 'session-over',
          title: 'Overbooked',
          capacityOverride: 150,
        }),
      ],
      rooms: [room],
      tracks: [track],
    });

    expect(findings).toContainEqual(
      expect.objectContaining({
        id: 'room-capacity:session-over:room-main',
        code: 'room-capacity',
      })
    );
  });

  it('changes the dismissal revision only when relevant event-local schedule data changes', () => {
    const alpha = session({ id: 'session-alpha', title: 'Alpha' });
    const beta = session({
      id: 'session-beta',
      title: 'Beta',
      startTime: new Date('2027-04-08T15:00:00.000Z'),
      endTime: new Date('2027-04-08T16:00:00.000Z'),
    });
    const base = input([alpha, beta]);

    expect(scheduleLintRevision(input([beta, alpha]))).toBe(scheduleLintRevision(base));
    expect(
      scheduleLintRevision({
        ...base,
        sessions: [
          alpha,
          { ...beta, eventId: 'event-two', title: 'Ignored other-event edit' },
          beta,
        ],
      })
    ).toBe(scheduleLintRevision(base));
    expect(
      scheduleLintRevision(input([alpha, { ...beta, startTime: '2027-04-08T15:15:00.000Z' }]))
    ).not.toBe(scheduleLintRevision(base));
    expect(
      scheduleLintRevision({
        ...base,
        trackPopularity: {
          available: true,
          lookbackDays: 90,
          uniqueVisitorsByTrackId: { 'track-ai': 8 },
        },
      })
    ).not.toBe(scheduleLintRevision(base));
    const popularityInput = {
      ...base,
      trackPopularity: {
        available: true,
        lookbackDays: 90,
        uniqueVisitorsByTrackId: { 'track-ai': 8 },
      },
    };
    expect(
      scheduleLintRevision({
        ...popularityInput,
        trackPopularity: {
          ...popularityInput.trackPopularity,
          uniqueVisitorsByTrackId: { 'track-ai': 8, 'track-foreign': 999 },
        },
      })
    ).toBe(scheduleLintRevision(popularityInput));
  });
});
