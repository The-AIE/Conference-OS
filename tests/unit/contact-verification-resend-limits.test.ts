/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueConfirmationToken } from '@/lib/confirmation-token';
import { EMAIL_VERIFY_LIFETIME_MS, PHONE_VERIFY_LIFETIME_MS, VERIFY_RESEND_COOLDOWN_MS } from '@/lib/registration-verify';
import { _resetRateLimitForTests, _setRateLimitBackendForTests, _setRateLimitStoreForTests } from '@/lib/rate-limit';

const state = vi.hoisted(() => ({
  ip: '192.0.2.1',
  row: {} as Record<string, unknown>,
  writes: 0,
  deliveries: [] as string[],
}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': state.ip }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => true,
  sendEmail: async () => { state.deliveries.push('email'); return { success: true }; },
}));
vi.mock('@/lib/twilio', () => ({
  isTwilioConfigured: () => true,
  sendSms: async () => { state.deliveries.push('phone'); return { success: true }; },
}));
vi.mock('@/lib/db', () => ({ prisma: { registration: {
  findFirst: async () => ({ ...state.row }),
  findUnique: async () => ({ ...state.row }),
  update: async ({ data }: { data: Record<string, unknown> }) => {
    state.writes++; Object.assign(state.row, data); return state.row;
  },
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    if (!Object.entries(where).every(([key, value]) => {
      const stored = state.row[key];
      return stored instanceof Date && value instanceof Date
        ? stored.getTime() === value.getTime() : stored === value;
    })) return { count: 0 };
    state.writes++; Object.assign(state.row, data); return { count: 1 };
  },
} } }));
import { resendContactVerificationAction } from '@/app/(public)/events/[eventSlug]/verify/actions';

let proof: string;
const resend = (channel: 'email' | 'phone') => resendContactVerificationAction({
  eventSlug: 'summit', registrationId: 'registration', confirmationToken: proof, channel,
});
const limited = { error: 'Verification resend limit reached. Wait at least one minute between attempts; each channel allows five attempts per 24 hours.' };
const sent = (channel: 'email' | 'phone') => ({ data: { delivery: 'sent', message: channel === 'email'
  ? 'We sent a new verification link to your email.' : 'We sent a new verification code by SMS.' } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  _resetRateLimitForTests();
  _setRateLimitBackendForTests('memory');
  state.ip = '192.0.2.1'; state.writes = 0; state.deliveries = [];
  state.row = {
    id: 'registration', clerkUserId: 'user_owner', transferCount: 0,
    email: 'attendee@example.test', phone: '+15555550127', smsConsent: true,
    emailVerifiedAt: null, phoneVerifiedAt: null,
    emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null,
    event: { slug: 'summit', name: 'Summit' },
  };
  proof = issueConfirmationToken('registration', 'summit')!;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); _resetRateLimitForTests(); });

describe.each(['email', 'phone'] as const)('stored resend limits for %s (#527)', (channel) => {
  it('rejects several addresses during the cooldown without writing or delivering', async () => {
    expect(await resend(channel)).toEqual(sent(channel));
    const stored = { ...state.row };
    for (let i = 2; i <= 6; i++) {
      state.ip = `192.0.2.${i}`;
      expect(await resend(channel)).toEqual(limited);
    }
    expect(state.row).toEqual(stored);
    expect(state.deliveries).toEqual([channel]);
    expect(state.writes).toBe(1);
    vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS);
    expect(await resend(channel)).toEqual(sent(channel));
  });
  it('honors an already stored expiry after a process-local limiter reset', async () => {
    const lifetime = channel === 'email' ? EMAIL_VERIFY_LIFETIME_MS : PHONE_VERIFY_LIFETIME_MS;
    state.row[channel === 'email' ? 'emailVerifyExpiresAt' : 'phoneVerifyExpiresAt'] = new Date(Date.now() + lifetime);
    expect(await resend(channel)).toEqual(limited);
    expect(state.writes).toBe(0);
    expect(state.deliveries).toEqual([]);
  });
  it('caps five spaced attempts from different addresses for 24 hours', async () => {
    for (let i = 1; i <= 5; i++) {
      state.ip = `192.0.2.${i}`;
      expect(await resend(channel)).toEqual(sent(channel));
      vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS);
    }
    state.ip = '192.0.2.6';
    const stored = { ...state.row };
    expect(await resend(channel)).toEqual(limited);
    expect(state.row).toEqual(stored);
    expect(state.deliveries).toEqual(Array(5).fill(channel));
    expect(state.writes).toBe(5);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(await resend(channel)).toEqual(sent(channel));
  });
  it('permits only one concurrent delivery for the same stored expiry', async () => {
    const results = await Promise.all([resend(channel), resend(channel), resend(channel)]);
    expect(results.filter((r) => 'data' in r)).toEqual([sent(channel)]);
    expect(results.filter((r) => 'error' in r)).toEqual([limited, limited]);
    expect(state.writes).toBe(1);
    expect(state.deliveries).toEqual([channel]);
  });
});
it('keeps channels independent for a single registration', async () => {
  expect(await resend('email')).toEqual(sent('email'));
  expect(await resend('phone')).toEqual(sent('phone'));
  expect(state.deliveries).toEqual(['email', 'phone']);
});

it.each(['email', 'phone'] as const)('reports %s backend failure as unavailable without issuing or delivering', async (channel) => {
  _setRateLimitStoreForTests({ hit: async (id, windowMs, now) => {
    if (id.includes('public:verify-issuance:')) throw new Error('Store unavailable');
    return { count: 1, resetAt: now + windowMs };
  } });
  expect(await resend(channel)).toEqual({ data: {
    delivery: 'failed',
    message: channel === 'email'
      ? 'Email verification is temporarily unavailable. Contact the event organizer if you need help confirming your address.'
      : 'SMS verification is temporarily unavailable. Contact the event organizer if you need help confirming your phone number.',
  } });
  expect(state.writes).toBe(0);
  expect(state.deliveries).toEqual([]);
});
