/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as rateLimit from '@/lib/rate-limit';
import * as sessionSignups from '@/lib/session-signups';
import type * as DemoModeGuard from '@/lib/demo-mode-guard';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  requirePageActor: vi.fn(),
  assertNotBot: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  eventFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  lockedSessionFindUnique: vi.fn(),
  signupFindFirst: vi.fn(),
  signupFindMany: vi.fn(),
  signupCount: vi.fn(),
  signupCreate: vi.fn(),
  tryAwardKarma: vi.fn(),
  tryAwardEligibleBadges: vi.fn(),
  scheduleReminderForSignupId: vi.fn(),
  cancelSessionReminder: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('next/headers', () => ({ headers: mocks.headers }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/auth', () => ({ requirePageActor: mocks.requirePageActor }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => ({
  ...await importOriginal<typeof DemoModeGuard>(),
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    session: { findFirst: mocks.sessionFindFirst },
    $transaction: mocks.transaction,
  },
}));
vi.mock('@/lib/karma', () => ({ tryAwardKarma: mocks.tryAwardKarma }));
vi.mock('@/lib/badges', () => ({ tryAwardEligibleBadges: mocks.tryAwardEligibleBadges }));
vi.mock('@/lib/session-reminders-dispatch', () => ({
  scheduleReminderForSignupId: mocks.scheduleReminderForSignupId,
  cancelSessionReminder: mocks.cancelSessionReminder,
}));
vi.mock('@/lib/sentry/capture', () => ({ captureException: vi.fn() }));

import { signUpForSession } from '../../src/app/(public)/events/[eventSlug]/schedule/actions';

const INPUT = { sessionId: 'session-1', name: 'Ada Lovelace', email: 'ada@example.com' };
const REFUSAL = { success: false, error: 'Too many requests. Try again in a minute.' };
const transactionClient = {
  $queryRaw: mocks.queryRaw,
  session: { findUnique: mocks.lockedSessionFindUnique },
  sessionSignup: {
    findFirst: mocks.signupFindFirst,
    findMany: mocks.signupFindMany,
    count: mocks.signupCount,
    create: mocks.signupCreate,
  },
};

function fromIp(ip: string) {
  mocks.headers.mockResolvedValue(new Headers({ 'x-forwarded-for': ip }));
}

function expectNoApplicationWork() {
  for (const [name, mock] of Object.entries(mocks)) {
    if (name !== 'headers') expect(mock, name).not.toHaveBeenCalled();
  }
  expect(sessionSignups.parseSessionSignupInput).not.toHaveBeenCalled();
}

describe('public session signup rate limiting (#35)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    vi.stubEnv('RATE_LIMIT_ENABLED', 'true');
    vi.stubEnv('VERCEL', '0');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    rateLimit._resetRateLimitForTests();
    rateLimit._setRateLimitBackendForTests('memory');
    // Call-through spies observe the contract without replacing the real limiter or validator.
    vi.spyOn(rateLimit, 'assertPublicActionRateLimit');
    vi.spyOn(sessionSignups, 'parseSessionSignupInput');
    fromIp('192.0.2.1');
    let userNumber = 0;
    mocks.requirePageActor.mockImplementation(async () => ({
      id: `attendee-${++userNumber}`,
      email: INPUT.email,
      firstName: 'Ada',
      lastName: 'Lovelace',
      role: 'ATTENDEE',
    }));
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1', slug: 'test-event', scheduleStatus: 'PUBLISHED', sessionSignupsEnabled: true,
    });
    mocks.sessionFindFirst.mockResolvedValue({
      id: INPUT.sessionId, capacityOverride: 30, signupsEnabled: null, tags: [],
    });
    mocks.lockedSessionFindUnique.mockResolvedValue({
      isPublished: true, capacityOverride: 30, signupsEnabled: null, tags: [],
      event: { scheduleStatus: 'PUBLISHED', sessionSignupsEnabled: true },
    });
    mocks.signupFindFirst.mockResolvedValue(null);
    mocks.signupCount.mockResolvedValue(0);
    mocks.signupCreate.mockImplementation(async ({ data }) => ({ id: data.clerkUserId, status: data.status }));
    mocks.transaction.mockImplementation(async (operation) => operation(transactionClient));
  });

  afterEach(() => {
    rateLimit._resetRateLimitForTests();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('AC2: admits ten valid reservations per IP, refuses eleven before all work, and resets after one minute', async () => {
    for (let i = 1; i <= 10; i++) {
      expect(await signUpForSession('test-event', INPUT)).toEqual({
        success: true, id: `attendee-${i}`, status: 'SIGNED_UP',
      });
      expect(mocks.signupCreate).toHaveBeenLastCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event-1', sessionId: INPUT.sessionId, clerkUserId: `attendee-${i}`, status: 'SIGNED_UP',
        }),
      }));
    }
    expect(mocks.transaction).toHaveBeenCalledTimes(10);
    expect(mocks.signupCreate).toHaveBeenCalledTimes(10);
    expect(mocks.tryAwardKarma).toHaveBeenCalledTimes(10);
    expect(mocks.tryAwardEligibleBadges).toHaveBeenCalledTimes(10);
    expect(mocks.scheduleReminderForSignupId).toHaveBeenCalledTimes(10);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(50);

    vi.clearAllMocks();
    expect(await signUpForSession('test-event', INPUT)).toEqual(REFUSAL);
    expectNoApplicationWork();
    expect(rateLimit.assertPublicActionRateLimit).toHaveBeenCalledExactlyOnceWith('public:session-signup', 'publicForm');

    fromIp('192.0.2.2');
    expect(await signUpForSession('test-event', INPUT)).toEqual({
      success: true, id: 'attendee-11', status: 'SIGNED_UP',
    });
    expect(mocks.signupCreate).toHaveBeenCalledTimes(1);

    fromIp('192.0.2.1');
    vi.clearAllMocks();
    expect(await signUpForSession('test-event', INPUT)).toEqual(REFUSAL);
    expectNoApplicationWork();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(await signUpForSession('test-event', INPUT)).toEqual({
      success: true, id: 'attendee-12', status: 'SIGNED_UP',
    });
    expect(mocks.signupCreate).toHaveBeenCalledTimes(1);
  });

  it('AC3: database store failure refuses before auth, bot, demo, validation, application Prisma and effects', async () => {
    rateLimit._setRateLimitBackendForTests('db');
    const hit = vi.fn().mockRejectedValue(new Error('store unavailable'));
    rateLimit._setRateLimitStoreForTests({ hit });

    expect(await signUpForSession('test-event', INPUT)).toEqual(REFUSAL);
    expectNoApplicationWork();
    expect(rateLimit.assertPublicActionRateLimit).toHaveBeenCalledExactlyOnceWith('public:session-signup', 'publicForm');
    expect(hit).toHaveBeenCalledExactlyOnceWith(
      rateLimit._compositeKeyForTests('public:session-signup', '192.0.2.1'),
      60_000,
      Date.now(),
    );
  });
});
