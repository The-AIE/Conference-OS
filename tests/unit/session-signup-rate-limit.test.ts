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
    if (name !== 'headers' && name !== 'requirePageActor') expect(mock, name).not.toHaveBeenCalled();
  }
  expect(mocks.requirePageActor).toHaveBeenCalledExactlyOnceWith('/events/test-event/schedule');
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

  it('AC2: admits ten valid reservations per IP, limits then authenticates attempt eleven before refusing application work, and resets after one minute', async () => {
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
      success: true, id: 'attendee-12', status: 'SIGNED_UP',
    });
    expect(mocks.signupCreate).toHaveBeenCalledTimes(1);

    fromIp('192.0.2.1');
    vi.clearAllMocks();
    expect(await signUpForSession('test-event', INPUT)).toEqual(REFUSAL);
    expectNoApplicationWork();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(await signUpForSession('test-event', INPUT)).toEqual({
      success: true, id: 'attendee-14', status: 'SIGNED_UP',
    });
    expect(mocks.signupCreate).toHaveBeenCalledTimes(1);
  });


  it('awaits the real limiter before authentication', async () => {
    let deny!: (error: Error) => void;
    mocks.requirePageActor.mockImplementation(() => new Promise((_resolve, reject) => { deny = reject; }));
    const pending = signUpForSession('test-event', INPUT);
    await vi.waitFor(() => expect(mocks.requirePageActor).toHaveBeenCalledTimes(1));
    expect(rateLimit.assertPublicActionRateLimit).toHaveBeenCalledExactlyOnceWith('public:session-signup', 'publicForm');
    expect(mocks.headers).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rateLimit.assertPublicActionRateLimit).mock.invocationCallOrder[0]).toBeLessThan(
      mocks.requirePageActor.mock.invocationCallOrder[0],
    );
    deny(new Error('Unauthorized'));
    expect(await pending).toEqual({ success: false, error: 'Sign in to reserve a seat for this session.' });
    expectNoApplicationWork();
  });

  it.each([
    ['anonymous', 'Sign in to reserve a seat for this session.'],
    ['unauthorized', 'Sign in to reserve a seat for this session.'],
    ['missing actor id', 'Sign in to reserve a seat for this session.'],
    ['malformed', 'Session is required'],
    ['nonexistent event', 'Event schedule is not available'],
    ['unpublished event', 'Event schedule is not available'],
    ['nonexistent session', 'That session is not available for sign-up.'],
    ['foreign or unpublished session', 'That session is not available for sign-up.'],
    ['duplicate', 'You already have a reservation for this session.'],
  ])('limits %s attempts without creating reservations or leaking protected sessions', async (scenario, error) => {
    let input = INPUT;
    if (scenario === 'anonymous') mocks.requirePageActor.mockResolvedValue(null);
    if (scenario === 'unauthorized') mocks.requirePageActor.mockRejectedValue(new Error('Unauthorized'));
    if (scenario === 'missing actor id') mocks.requirePageActor.mockResolvedValue({ id: '' });
    if (scenario === 'malformed') input = { ...INPUT, sessionId: '' };
    if (scenario === 'nonexistent event') mocks.eventFindUnique.mockResolvedValue(null);
    if (scenario === 'unpublished event') mocks.eventFindUnique.mockResolvedValue({ id: 'event-1', scheduleStatus: 'DRAFT' });
    if (scenario === 'nonexistent session') mocks.sessionFindFirst.mockResolvedValue(null);
    if (scenario === 'foreign or unpublished session') {
      mocks.sessionFindFirst.mockImplementation(async ({ where }) => {
        // These protected rows must remain indistinguishable from an absent row.
        const protectedRows = [
          { id: INPUT.sessionId, eventId: 'other-event', isPublished: true },
          { id: INPUT.sessionId, eventId: 'event-1', isPublished: false },
        ];
        return protectedRows.find(row => Object.entries(where).every(([key, value]) => row[key as keyof typeof row] === value)) ?? null;
      });
    }
    if (scenario === 'duplicate') mocks.signupFindFirst.mockResolvedValue({ id: 'existing-reservation', status: 'SIGNED_UP' });

    for (let i = 0; i < 10; i++) {
      expect(await signUpForSession('test-event', input)).toEqual({ success: false, error });
    }
    expect(mocks.requirePageActor).toHaveBeenCalledTimes(10);
    expect(rateLimit.assertPublicActionRateLimit).toHaveBeenCalledTimes(10);
    expect(vi.mocked(rateLimit.assertPublicActionRateLimit).mock.invocationCallOrder[0]).toBeLessThan(
      mocks.requirePageActor.mock.invocationCallOrder[0],
    );
    if (['anonymous', 'unauthorized', 'missing actor id'].includes(scenario)) {
      expect(mocks.assertNotBot).not.toHaveBeenCalled();
      expect(sessionSignups.parseSessionSignupInput).not.toHaveBeenCalled();
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    }
    if (scenario === 'malformed') expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    if (['nonexistent event', 'unpublished event'].includes(scenario)) expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
    if (['nonexistent session', 'foreign or unpublished session', 'duplicate'].includes(scenario)) {
      expect(mocks.sessionFindFirst).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { id: INPUT.sessionId, eventId: 'event-1', isPublished: true },
      }));
    }
    if (scenario === 'duplicate') {
      expect(mocks.signupFindFirst).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { sessionId: INPUT.sessionId, eventId: 'event-1', clerkUserId: 'attendee-10', status: { in: ['SIGNED_UP', 'WAITLISTED'] } },
      }));
      expect(mocks.signupCount).not.toHaveBeenCalled();
    } else expect(mocks.transaction).not.toHaveBeenCalled();
    for (const effect of [mocks.signupCreate, mocks.tryAwardKarma, mocks.tryAwardEligibleBadges, mocks.scheduleReminderForSignupId, mocks.revalidatePath]) {
      expect(effect).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    // Changing the requested session or payload must not escape the IP budget.
    expect(await signUpForSession('test-event', { ...INPUT, sessionId: 'different-session' })).toEqual(REFUSAL);
    expectNoApplicationWork();
  });

  it('ignores spoofed forwarding prefixes and payload identities when budgeting requests', async () => {
    for (let i = 0; i < 10; i++) {
      fromIp(`198.51.100.${i + 1}, 192.0.2.1`);
      expect((await signUpForSession('test-event', { ...INPUT, email: `form-${i}@example.com` })).success).toBe(true);
    }
    vi.clearAllMocks();
    fromIp('203.0.113.1, 192.0.2.1');
    expect(await signUpForSession('test-event', INPUT)).toEqual(REFUSAL);
    expectNoApplicationWork();
  });

  it('AC3: database store failure refuses after auth and before bot, demo, validation, application Prisma and effects', async () => {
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
