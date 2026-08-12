/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildSessionSignupsCsv,
  countSignupStatuses,
  decideSignupStatus,
  findOverlappingReservation,
  formatSignupSummary,
  headOfWaitlist,
  isSessionSignupsEnabled,
  notifyWaitlistPromotion,
  ONE_PER_TIMESLOT_TAG,
  parseSessionSignupInput,
  planCancelAndPromote,
  remainingSpots,
  resolveSessionCapacity,
  resolveSignupCapacity,
  SESSION_SIGNUPS_DISABLED_ERROR,
  sessionEnforcesOnePerTimeslot,
  sessionHasCapacity,
  sessionRequiresSignup,
  shouldOfferSessionSignup,
  shouldPromoteOnCancel,
  simulateConcurrentReservations,
  timeRangesOverlap,
  waitlistPosition,
  withOnePerTimeslotTag,
} from '../../src/lib/session-signups';

describe('resolveSessionCapacity / resolveSignupCapacity', () => {
  it('prefers capacityOverride over room capacity for display', () => {
    expect(resolveSessionCapacity(40, 100)).toBe(40);
    expect(resolveSessionCapacity(null, 100)).toBe(100);
    expect(resolveSessionCapacity(undefined, 50)).toBe(50);
  });

  it('signup capacity is opt-in via capacityOverride only', () => {
    expect(resolveSignupCapacity(40)).toBe(40);
    expect(resolveSignupCapacity(null)).toBe(null);
    expect(resolveSignupCapacity(0)).toBe(null);
    expect(sessionRequiresSignup(30)).toBe(true);
    expect(sessionRequiresSignup(null)).toBe(false);
  });

  it('treats missing override and room as unlimited', () => {
    expect(resolveSessionCapacity(null, null)).toBe(null);
    expect(resolveSessionCapacity(undefined, undefined)).toBe(null);
    expect(resolveSessionCapacity(0, 0)).toBe(null);
    expect(resolveSessionCapacity(-1, 20)).toBe(20);
  });

  it('sessionHasCapacity is true only for positive finite capacity', () => {
    expect(sessionHasCapacity(10)).toBe(true);
    expect(sessionHasCapacity(null)).toBe(false);
    expect(sessionHasCapacity(0)).toBe(false);
  });
});

describe('isSessionSignupsEnabled / shouldOfferSessionSignup (#726)', () => {
  it('event on + session inherit (null) → enabled', () => {
    expect(isSessionSignupsEnabled(true, null)).toBe(true);
    expect(isSessionSignupsEnabled(true, undefined)).toBe(true);
  });

  it('event off + session inherit → disabled (default off)', () => {
    expect(isSessionSignupsEnabled(false, null)).toBe(false);
    expect(isSessionSignupsEnabled(null, null)).toBe(false);
    expect(isSessionSignupsEnabled(undefined, undefined)).toBe(false);
  });

  it('event off + session forced on → enabled', () => {
    expect(isSessionSignupsEnabled(false, true)).toBe(true);
    expect(isSessionSignupsEnabled(null, true)).toBe(true);
  });

  it('event on + session forced off → disabled', () => {
    expect(isSessionSignupsEnabled(true, false)).toBe(false);
  });

  it('public offer requires product flag AND capacity override', () => {
    expect(
      shouldOfferSessionSignup({
        eventSessionSignupsEnabled: true,
        sessionSignupsEnabled: null,
        capacityOverride: 30,
      })
    ).toBe(true);

    expect(
      shouldOfferSessionSignup({
        eventSessionSignupsEnabled: true,
        sessionSignupsEnabled: null,
        capacityOverride: null,
      })
    ).toBe(false);

    expect(
      shouldOfferSessionSignup({
        eventSessionSignupsEnabled: false,
        sessionSignupsEnabled: null,
        capacityOverride: 30,
      })
    ).toBe(false);

    expect(
      shouldOfferSessionSignup({
        eventSessionSignupsEnabled: false,
        sessionSignupsEnabled: true,
        capacityOverride: 30,
      })
    ).toBe(true);

    expect(
      shouldOfferSessionSignup({
        eventSessionSignupsEnabled: true,
        sessionSignupsEnabled: false,
        capacityOverride: 30,
      })
    ).toBe(false);
  });

  it('exposes a stable fail-closed error string for actions', () => {
    expect(SESSION_SIGNUPS_DISABLED_ERROR).toMatch(/disabled/i);
  });
});

describe('decideSignupStatus / remainingSpots (at-capacity → waitlist)', () => {
  it('assigns SIGNED_UP while under capacity', () => {
    expect(decideSignupStatus(0, 3)).toBe('SIGNED_UP');
    expect(decideSignupStatus(2, 3)).toBe('SIGNED_UP');
  });

  it('assigns WAITLISTED when at or over capacity', () => {
    expect(decideSignupStatus(3, 3)).toBe('WAITLISTED');
    expect(decideSignupStatus(5, 3)).toBe('WAITLISTED');
  });

  it('always SIGNED_UP when unlimited', () => {
    expect(decideSignupStatus(100, null)).toBe('SIGNED_UP');
  });

  it('computes remaining spots without going negative', () => {
    expect(remainingSpots(1, 5)).toBe(4);
    expect(remainingSpots(5, 5)).toBe(0);
    expect(remainingSpots(7, 5)).toBe(0);
    expect(remainingSpots(2, null)).toBe(null);
  });
});

describe('capacity guard: concurrent Nth+1 cannot oversell', () => {
  it('exactly N SIGNED_UP and the rest WAITLISTED under sequential lock model', () => {
    const { signedUp, waitlisted, statuses } = simulateConcurrentReservations({
      capacity: 3,
      attempts: 8,
    });
    expect(signedUp).toBe(3);
    expect(waitlisted).toBe(5);
    expect(statuses.filter((s) => s === 'SIGNED_UP')).toHaveLength(3);
    expect(statuses.filter((s) => s === 'WAITLISTED')).toHaveLength(5);
    // First 3 seats confirmed, 4th+ waitlisted (no oversell).
    expect(statuses.slice(0, 3)).toEqual([
      'SIGNED_UP',
      'SIGNED_UP',
      'SIGNED_UP',
    ]);
    expect(statuses[3]).toBe('WAITLISTED');
  });

  it('capacity 1: only the first reservation is SIGNED_UP', () => {
    const result = simulateConcurrentReservations({ capacity: 1, attempts: 5 });
    expect(result.signedUp).toBe(1);
    expect(result.waitlisted).toBe(4);
  });
});

describe('countSignupStatuses', () => {
  it('counts signed up, waitlisted, and cancelled separately', () => {
    expect(
      countSignupStatuses([
        { status: 'SIGNED_UP' },
        { status: 'SIGNED_UP' },
        { status: 'WAITLISTED' },
        { status: 'CANCELLED' },
        { status: 'WAITLISTED' },
      ])
    ).toEqual({ signedUp: 2, waitlisted: 2, cancelled: 1 });
  });
});

describe('waitlist FIFO + cancel promotes head', () => {
  const rows = [
    {
      id: 'a',
      status: 'SIGNED_UP',
      createdAt: '2026-07-01T10:00:00.000Z',
    },
    {
      id: 'b',
      status: 'WAITLISTED',
      createdAt: '2026-07-01T11:00:00.000Z',
    },
    {
      id: 'c',
      status: 'WAITLISTED',
      createdAt: '2026-07-01T12:00:00.000Z',
    },
  ];

  it('reports 1-based waitlist position in FIFO order', () => {
    expect(waitlistPosition(rows, 'b')).toBe(1);
    expect(waitlistPosition(rows, 'c')).toBe(2);
    expect(waitlistPosition(rows, 'a')).toBe(null);
  });

  it('headOfWaitlist is the oldest WAITLISTED', () => {
    expect(headOfWaitlist(rows)).toBe('b');
    expect(headOfWaitlist([])).toBe(null);
  });

  it('shouldPromoteOnCancel only for SIGNED_UP seats', () => {
    expect(shouldPromoteOnCancel('SIGNED_UP')).toBe(true);
    expect(shouldPromoteOnCancel('WAITLISTED')).toBe(false);
    expect(shouldPromoteOnCancel('CANCELLED')).toBe(false);
  });

  it('planCancelAndPromote cancels and promotes waitlist head', () => {
    const plan = planCancelAndPromote({ signupId: 'a', signups: rows });
    expect(plan.error).toBeUndefined();
    expect(plan.cancelId).toBe('a');
    expect(plan.promoteId).toBe('b');
  });

  it('planCancelAndPromote does not promote when cancelling waitlist', () => {
    const plan = planCancelAndPromote({ signupId: 'b', signups: rows });
    expect(plan.cancelId).toBe('b');
    expect(plan.promoteId).toBe(null);
  });

  it('planCancelAndPromote still cancels but does not promote when sign-ups are disabled', () => {
    const plan = planCancelAndPromote({
      signupId: 'a',
      allowPromotion: false,
      signups: rows,
    });
    expect(plan.error).toBeUndefined();
    expect(plan.cancelId).toBe('a');
    expect(plan.promoteId).toBe(null);
  });

  it('planCancelAndPromote rejects missing / already cancelled', () => {
    expect(planCancelAndPromote({ signupId: 'missing', signups: rows }).error).toMatch(
      /not found/i
    );
    expect(
      planCancelAndPromote({
        signupId: 'x',
        signups: [{ id: 'x', status: 'CANCELLED' }],
      }).error
    ).toMatch(/already cancelled/i);
  });

  it('notifyWaitlistPromotion logs structured hook payload', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    notifyWaitlistPromotion({
      eventId: 'evt_1',
      sessionId: 'sess_1',
      promotedSignupId: 'b',
      promotedEmail: 'b@example.com',
      promotedName: 'Bob',
      cancelledSignupId: 'a',
    });
    expect(spy).toHaveBeenCalled();
    const logged = String(spy.mock.calls[0]?.[1] ?? '');
    expect(logged).toContain('session_signup.waitlist_promoted');
    expect(logged).toContain('b@example.com');
    spy.mockRestore();
  });
});

describe('one-per-timeslot enforcement', () => {
  it('sessionEnforcesOnePerTimeslot reads the tags flag', () => {
    expect(sessionEnforcesOnePerTimeslot([])).toBe(false);
    expect(sessionEnforcesOnePerTimeslot([ONE_PER_TIMESLOT_TAG])).toBe(true);
    expect(withOnePerTimeslotTag(['alpha'], true)).toEqual([
      'alpha',
      ONE_PER_TIMESLOT_TAG,
    ]);
    expect(withOnePerTimeslotTag([ONE_PER_TIMESLOT_TAG, 'x'], false)).toEqual([
      'x',
    ]);
  });

  it('timeRangesOverlap detects half-open overlap', () => {
    expect(
      timeRangesOverlap(
        '2026-07-01T10:00:00.000Z',
        '2026-07-01T11:00:00.000Z',
        '2026-07-01T10:30:00.000Z',
        '2026-07-01T11:30:00.000Z'
      )
    ).toBe(true);
    // Adjacent (end == start) does not overlap.
    expect(
      timeRangesOverlap(
        '2026-07-01T10:00:00.000Z',
        '2026-07-01T11:00:00.000Z',
        '2026-07-01T11:00:00.000Z',
        '2026-07-01T12:00:00.000Z'
      )
    ).toBe(false);
  });

  it('findOverlappingReservation returns conflict when enabled', () => {
    const active = [
      {
        sessionId: 'other',
        startTime: '2026-07-01T10:00:00.000Z',
        endTime: '2026-07-01T11:00:00.000Z',
      },
    ];
    expect(
      findOverlappingReservation({
        enforce: true,
        targetStart: '2026-07-01T10:30:00.000Z',
        targetEnd: '2026-07-01T11:30:00.000Z',
        activeReservations: active,
      })
    ).toBe('other');

    expect(
      findOverlappingReservation({
        enforce: false,
        targetStart: '2026-07-01T10:30:00.000Z',
        targetEnd: '2026-07-01T11:30:00.000Z',
        activeReservations: active,
      })
    ).toBe(null);

    expect(
      findOverlappingReservation({
        enforce: true,
        targetStart: '2026-07-01T12:00:00.000Z',
        targetEnd: '2026-07-01T13:00:00.000Z',
        activeReservations: active,
      })
    ).toBe(null);
  });
});

describe('formatSignupSummary + CSV export', () => {
  it('formats capacity and waitlist counts', () => {
    expect(formatSignupSummary(2, 0, 10)).toBe('2 / 10 filled');
    expect(formatSignupSummary(10, 3, 10)).toBe('10 / 10 filled · 3 waitlisted');
    expect(formatSignupSummary(0, 0, null)).toBe('No capacity limit');
  });

  it('builds a check-in friendly CSV roster', () => {
    const csv = buildSessionSignupsCsv([
      {
        sessionTitle: 'Hands-on Lab',
        sessionId: 'sess_1',
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        status: 'SIGNED_UP',
        clerkUserId: 'user_1',
        createdAt: '2026-07-01T10:00:00.000Z',
      },
      {
        sessionTitle: 'Hands-on Lab',
        sessionId: 'sess_1',
        name: 'Grace, Hopper',
        email: 'grace@example.com',
        status: 'WAITLISTED',
        clerkUserId: null,
        createdAt: '2026-07-01T11:00:00.000Z',
      },
    ]);
    expect(csv).toContain('session_title,session_id,name,email,status');
    expect(csv).toContain('ada@example.com');
    expect(csv).toContain('"Grace, Hopper"');
    expect(csv).toContain('WAITLISTED');
  });
});

describe('parseSessionSignupInput', () => {
  it('accepts a valid payload and normalizes email', () => {
    const result = parseSessionSignupInput({
      sessionId: 'sess_1',
      name: '  Ada Lovelace  ',
      email: 'Ada@Example.COM',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      sessionId: 'sess_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    });
  });

  it('rejects missing session, short name, and bad email', () => {
    expect(
      parseSessionSignupInput({ sessionId: '', name: 'Ada', email: 'a@b.co' }).ok
    ).toBe(false);
    expect(
      parseSessionSignupInput({
        sessionId: 's',
        name: 'A',
        email: 'a@b.co',
      }).ok
    ).toBe(false);
    expect(
      parseSessionSignupInput({
        sessionId: 's',
        name: 'Ada',
        email: 'not-an-email',
      }).ok
    ).toBe(false);
  });
});
