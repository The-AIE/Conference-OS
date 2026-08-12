/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #726 — session sign-up product flag fails closed on the public reserve
 * action even when capacity is set and the caller hits the action directly.
 */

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
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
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

import { signUpForSession } from '../../src/app/(public)/events/[eventSlug]/schedule/actions';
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
  });
});
