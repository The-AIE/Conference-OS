/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #726 — session sign-up product flag fails closed on the public reserve
 * action even when capacity is set and the caller hits the action directly.
 */

import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  transaction: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
  DemoModeMutationError: class DemoModeMutationError extends Error {},
}));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requirePageActor: mocks.getCurrentUser,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    session: { findFirst: mocks.sessionFindFirst },
    $transaction: mocks.transaction,
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/karma', () => ({ tryAwardKarma: vi.fn() }));
vi.mock('@/lib/badges', () => ({ tryAwardEligibleBadges: vi.fn() }));
vi.mock('@/lib/session-reminders-dispatch', () => ({
  scheduleReminderForSignupId: vi.fn(),
  cancelSessionReminder: vi.fn(),
}));

import {
  cancelSessionSignup,
  signUpForSession,
} from '../../src/app/(public)/events/[eventSlug]/schedule/actions';
import { SESSION_SIGNUPS_DISABLED_ERROR } from '../../src/lib/session-signups';

const INPUT = {
  sessionId: 'session-1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
};

describe('signUpForSession (#726 fail-closed product flag)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      role: 'ATTENDEE',
    });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'cosmic-2027',
      scheduleStatus: 'PUBLISHED',
      sessionSignupsEnabled: true,
    });
    mocks.sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      title: 'Workshop',
      capacityOverride: 30,
      signupsEnabled: null,
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      tags: [],
      room: { capacity: 100 },
    });
  });

  it.each([true, false])('public signup keeps five attempts and bounded shared backoff (exhaust=%s)', async exhaust => {
    const conflict = new Prisma.PrismaClientKnownRequestError('private detail', { code: 'P2034', clientVersion: 'test' });
    const timer = vi.spyOn(globalThis, 'setTimeout');
    mocks.transaction.mockRejectedValue(conflict);
    if (!exhaust) mocks.transaction.mockRejectedValueOnce(conflict).mockResolvedValueOnce({ ok: false, error: 'capacity changed' });
    try {
      const result = await signUpForSession('cosmic-2027', INPUT);
      expect(result.success).toBe(false);
      expect(mocks.transaction).toHaveBeenCalledTimes(exhaust ? 5 : 2);
      const delays = timer.mock.calls.map(call => call[1]);
      expect(delays).toHaveLength(exhaust ? 4 : 1);
      delays.forEach((delay, i) => {
        expect(delay).toBeGreaterThanOrEqual(25 * (i + 1));
        expect(delay).toBeLessThanOrEqual(25 * (i + 1) + 25);
      });
      for (const [, options] of mocks.transaction.mock.calls) expect(options).toEqual({ isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 });
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    } finally { timer.mockRestore(); }
  });

  it('rejects when event default is off and session inherits', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'cosmic-2027',
      scheduleStatus: 'PUBLISHED',
      sessionSignupsEnabled: false,
    });
    mocks.sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      title: 'Workshop',
      capacityOverride: 30,
      signupsEnabled: null,
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      tags: [],
      room: { capacity: 100 },
    });

    const result = await signUpForSession('cosmic-2027', INPUT);

    expect(result).toEqual({
      success: false,
      error: SESSION_SIGNUPS_DISABLED_ERROR,
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects when event is on but session forces off', async () => {
    mocks.sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      title: 'Workshop',
      capacityOverride: 30,
      signupsEnabled: false,
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      tags: [],
      room: { capacity: 100 },
    });

    const result = await signUpForSession('cosmic-2027', INPUT);

    expect(result).toEqual({
      success: false,
      error: SESSION_SIGNUPS_DISABLED_ERROR,
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('proceeds into the reservation transaction when forced on under event off', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'cosmic-2027',
      scheduleStatus: 'PUBLISHED',
      sessionSignupsEnabled: false,
    });
    mocks.sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      title: 'Workshop',
      capacityOverride: 30,
      signupsEnabled: true,
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      tags: [],
      room: { capacity: 100 },
    });
    mocks.transaction.mockResolvedValue({
      ok: true,
      signup: { id: 'signup-1', status: 'SIGNED_UP' },
    });

    const result = await signUpForSession('cosmic-2027', INPUT);

    expect(mocks.transaction).toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.id).toBe('signup-1');
    expect(result.status).toBe('SIGNED_UP');
    expect(mocks.getCurrentUser.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]
    );
  });

  it('refuses a signed-out reserve before the classifier or any database call', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const result = await signUpForSession('cosmic-2027', INPUT);

    expect(result).toEqual({
      success: false,
      error: 'Sign in to reserve a seat for this session.',
    });
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('refuses a thrown session gate on reserve before any database call', async () => {
    mocks.getCurrentUser.mockRejectedValue(new Error('NEXT_REDIRECT'));

    const result = await signUpForSession('cosmic-2027', INPUT);

    expect(result).toEqual({
      success: false,
      error: 'Sign in to reserve a seat for this session.',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('refuses a signed-out cancel before reading the event', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const result = await cancelSessionSignup('cosmic-2027', 'signup-1');

    expect(result).toEqual({
      success: false,
      error: 'Sign in to manage your reservation.',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('reads the event on cancel only after the session gate', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);

    const result = await cancelSessionSignup('cosmic-2027', 'signup-1');

    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.getCurrentUser.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
