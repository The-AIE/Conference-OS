/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #27: validateDiscountCode always answers. Server Actions run one at a time
 * in the browser, so a code check that never settled would hold the
 * registration call queued behind it. The action gives up on its own after a
 * server-side deadline and returns a plain error instead.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleWithin } from '../../src/lib/settle-within';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
  discountFindFirst: vi.fn(),
  rateLimit: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('@/lib/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/rate-limit')>()),
  assertPublicActionRateLimit: mocks.rateLimit,
}));
vi.mock('@/lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/logger')>();
  return {
    ...actual,
    createLogger: (name: string) => {
      const real = actual.createLogger(name);
      return { ...real, warn: mocks.logWarn };
    },
  };
});

vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findFirst: mocks.ticketTypeFindFirst },
    discountCode: { findFirst: mocks.discountFindFirst },
  },
}));
vi.mock('@/lib/person-avatar', () => ({
  snapshotRegistrationIdentity: vi.fn().mockReturnValue({}),
  resolveAvatarUrl: vi.fn(),
}));
vi.mock('@/lib/registration-contact', () => ({
  parseRegistrationSmsPreferences: vi.fn().mockReturnValue({
    ok: true,
    value: { phone: null, smsConsent: false },
  }),
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
}));
vi.mock('@/lib/marketing-attribution-server', () => ({
  registrationAttributionData: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/lib/marketing-attribution', () => ({
  decodeUtmTouch: vi.fn(),
  encodeUtmTouch: vi.fn(),
  hasUtmTouch: vi.fn(),
  normalizeUtmTouch: vi.fn(),
  pageViewUtmData: vi.fn(),
  ATTRIBUTION_COOKIE_MAX_AGE: 60,
  ATTRIBUTION_FIRST_COOKIE: 'cos-attr-first',
  ATTRIBUTION_LAST_COOKIE: 'cos-attr-last',
  ATTRIBUTION_VISITOR_COOKIE: 'cos-attr-visitor',
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/registration-verify-server', () => ({
  issueAndSendContactVerification: vi.fn(),
}));
vi.mock('@/lib/referral', () => ({
  tryAttributeReferralOnRegistration: vi.fn(),
}));
vi.mock('@/lib/referral-click-server', () => ({
  readReferralCookieCode: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/sponsor-consent-server', () => ({
  captureSponsorConsentAfterRegistration: vi.fn(),
  loadEventSponsorTierScope: vi.fn(),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/external-ticket', () => ({
  nativePaidCheckoutBlockedReason: vi.fn().mockReturnValue(null),
}));
vi.mock('nanoid', () => ({ nanoid: vi.fn().mockReturnValue('mock-nanoid') }));

import { validateDiscountCode } from '../../src/app/(public)/events/[eventSlug]/register/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('validateDiscountCode deadline', () => {
  it('answers with a plain error when the lookup never returns', async () => {
    vi.useFakeTimers();
    mocks.discountFindFirst.mockReturnValue(new Promise(() => undefined));

    const pending = validateDiscountCode({ eventId: 'event_1', code: 'ced25' });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({
      error: "We couldn't check that code. Try again, or register without it.",
    });
    expect(mocks.logWarn).toHaveBeenCalledWith('validateDiscountCode timed out', {
      eventId: 'event_1',
      deadlineMs: 8_000,
    });
  });

  it('returns the rate-limit error without looking the code up', async () => {
    mocks.rateLimit.mockResolvedValue({ ok: false, error: 'Too many requests. Try again shortly.' });

    await expect(validateDiscountCode({ eventId: 'event_1', code: 'ced25' })).resolves.toEqual({
      error: 'Too many requests. Try again shortly.',
    });
    expect(mocks.discountFindFirst).not.toHaveBeenCalled();
  });

  it('answers at the deadline when the rate limiter hangs, and never starts the lookup', async () => {
    vi.useFakeTimers();
    let release!: (value: { ok: true }) => void;
    mocks.rateLimit.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );

    const pending = validateDiscountCode({ eventId: 'event_1', code: 'ced25' });
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(pending).resolves.toEqual({
      error: "We couldn't check that code. Try again, or register without it.",
    });
    expect(mocks.logWarn).toHaveBeenCalledTimes(1);

    // The limiter finally lets the request through after the caller gave up.
    release({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.discountFindFirst).not.toHaveBeenCalled();
  });

  it('still returns a found code normally, narrowed to pricing fields', async () => {
    const code = {
      id: 'dc_1',
      code: 'CED25',
      eventId: 'event_1',
      discountPercent: 25,
      discountAmount: null,
      expiresAt: null,
      maxUses: null,
      _count: { registrations: 0 },
    };
    mocks.discountFindFirst.mockResolvedValue(code);

    // Only the fields the form prices with leave the server.
    await expect(validateDiscountCode({ eventId: 'event_1', code: 'ced25' })).resolves.toEqual({
      data: { id: 'dc_1', discountPercent: 25, discountAmount: null },
    });
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });
});

describe('settleWithin', () => {
  it('passes a value through and keeps a rejection', async () => {
    await expect(settleWithin(() => Promise.resolve(1), 1000, 0)).resolves.toBe(1);
    await expect(
      settleWithin(() => Promise.reject(new Error('boom')), 1000, 0)
    ).rejects.toThrow('boom');
  });

  it('turns a synchronous throw from the work into a rejection', async () => {
    await expect(
      settleWithin(
        () => {
          throw new Error('sync');
        },
        1000,
        0
      )
    ).rejects.toThrow('sync');
  });

  it('aborts the signal, runs onTimeout, answers with the fallback, and ignores a late error', async () => {
    vi.useFakeTimers();
    let fail!: (e: Error) => void;
    let seen!: AbortSignal;
    const onTimeout = vi.fn();
    const answered = settleWithin(
      (signal) => {
        seen = signal;
        return new Promise<number>((_, reject) => {
          fail = reject;
        });
      },
      500,
      -1,
      { onTimeout }
    );
    expect(seen.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await expect(answered).resolves.toBe(-1);
    expect(seen.aborted).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    fail(new Error('late'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('does not abort or call onTimeout when the work finishes in time', async () => {
    vi.useFakeTimers();
    let seen!: AbortSignal;
    const onTimeout = vi.fn();
    const answered = settleWithin(
      (signal) => {
        seen = signal;
        return Promise.resolve(7);
      },
      500,
      -1,
      { onTimeout }
    );
    await expect(answered).resolves.toBe(7);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.aborted).toBe(false);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
