/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Logger from '@/lib/logger';
import { issueConfirmationToken } from '@/lib/confirmation-token';
import { EMAIL_VERIFY_LIFETIME_MS, PHONE_VERIFY_LIFETIME_MS, VERIFY_RESEND_COOLDOWN_MS } from '@/lib/registration-verify';
import { _resetRateLimitForTests, _setRateLimitBackendForTests, _setRateLimitStoreForTests } from '@/lib/rate-limit';

const state = vi.hoisted(() => ({
  ip: '192.0.2.1',
  race: '',
  actor: null as { id: string; verifiedEmails?: string[] } | null,
  beforeIssue: undefined as (() => void) | undefined,
  warn: vi.fn(),
  row: {} as Record<string, unknown>,
  writes: 0,
  deliveries: [] as string[],
}));
vi.mock('@/lib/logger', async (importOriginal) => ({ ...await importOriginal<typeof Logger>(), logWarn: state.warn }));
vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: async () => state.actor ? { status: 'ok', subject: state.actor.id, actor: state.actor } : { status: 'unauthenticated' } }));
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
  findUnique: async () => {
    state.beforeIssue?.();
    state.beforeIssue = undefined;
    return { ...state.row };
  },
  update: async ({ data }: { data: Record<string, unknown> }) => {
    state.writes++; Object.assign(state.row, data); return state.row;
  },
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    if (state.race === 'verified') state.row[data.emailVerifyTokenHash ? 'emailVerifiedAt' : 'phoneVerifiedAt'] = new Date();
    if (state.race === 'transfer') state.row.transferCount = 1;
    if (!Object.entries(where).every(([key, value]) => {
      const stored = state.row[key];
      return stored instanceof Date && value instanceof Date
        ? stored.getTime() === value.getTime() : stored === value;
    })) return { count: 0 };
    state.writes++; Object.assign(state.row, data); return { count: 1 };
  },
} } }));
import { issueAndSendContactVerification } from '@/lib/registration-verify-server';
import { resendContactVerificationAction } from '@/app/(public)/events/[eventSlug]/verify/actions';

let proof: string;
const resend = (channel: 'email' | 'phone') => resendContactVerificationAction({
  eventSlug: 'summit', registrationId: 'registration', confirmationToken: proof, channel,
});
const limited = { error: 'Verification resend limit reached. Wait at least one minute between attempts; each channel allows five attempts per 24 hours.' };
const sent = (channel: 'email' | 'phone') => ({ data: { delivery: 'sent', message: channel === 'email'
  ? 'We sent a new verification link to your email.' : 'We sent a new verification code by SMS.' } });

beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  _resetRateLimitForTests();
  _setRateLimitBackendForTests('memory');
  state.race = ''; state.warn.mockClear();
  state.actor = null; state.beforeIssue = undefined;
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
  it.each(['signed token', 'matching account', 'verified email'])('rejects a transfer between %s authorization and issuance without spending recipient capacity', async (caller) => {
    // The old holder proves ownership of this registration at generation zero.
    if (caller === 'matching account') state.actor = { id: 'user_owner' };
    if (caller === 'verified email') state.actor = { id: 'user_email', verifiedEmails: ['attendee@example.test'] };
    if (caller !== 'signed token') proof = '';
    let successor: Record<string, unknown> = {};
    state.beforeIssue = () => {
      // Transfer commits after loadOwnedRegistration, before the issuance read.
      Object.assign(state.row, {
        transferCount: 1, clerkUserId: 'user_recipient',
        email: 'recipient@example.test', phone: '+15555550128',
        emailVerifyTokenHash: 'recipient-email-digest', phoneVerifyCodeHash: 'recipient-phone-digest',
      });
      successor = { ...state.row };
    };
    expect(await resend(channel)).toEqual({ error: 'Verification could not be started for this registration.' });
    expect(state.row).toEqual(successor);
    expect(state.writes).toBe(0);
    expect(state.deliveries).toEqual([]);

    // The recipient can immediately use all five attempts; neither window was spent.
    state.actor = null;
    proof = issueConfirmationToken('registration', 'summit', undefined, undefined, undefined, 1)!;
    for (let i = 0; i < 5; i++) {
      state.ip = `192.0.2.${i + 2}`;
      expect(await resend(channel)).toEqual(sent(channel));
      vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS + 1);
    }
    expect(state.writes).toBe(5);
    expect(state.deliveries).toEqual(Array(5).fill(channel));
  });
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
    vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS + 1);
    expect(await resend(channel)).toEqual(sent(channel));
  });
  it('does not infer cooldown from an expiry issued under a different lifetime', async () => {
    const lifetime = channel === 'email' ? EMAIL_VERIFY_LIFETIME_MS : PHONE_VERIFY_LIFETIME_MS;
    state.row[channel === 'email' ? 'emailVerifyExpiresAt' : 'phoneVerifyExpiresAt'] = new Date(Date.now() + lifetime * 2);
    expect(await resend(channel)).toEqual(sent(channel));
    expect(state.writes).toBe(1);
    expect(state.deliveries).toEqual([channel]);
  });
  it('caps five spaced attempts from different addresses for 24 hours', async () => {
    for (let i = 1; i <= 5; i++) {
      state.ip = `192.0.2.${i}`;
      expect(await resend(channel)).toEqual(sent(channel));
      vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS + 1);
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

it.each(['email', 'phone'] as const)('gives a transferred holder a fresh %s cap', async (channel) => {
  for (let i = 0; i < 5; i++) {
    expect(await resend(channel)).toEqual(sent(channel));
    vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS + 1);
  }
  state.row.transferCount = 1;
  state.row.emailVerifyExpiresAt = null; state.row.phoneVerifyExpiresAt = null;
  proof = issueConfirmationToken('registration', 'summit', undefined, undefined, undefined, 1)!;
  expect(await resend(channel)).toEqual(sent(channel));
  expect(state.deliveries).toEqual(Array(6).fill(channel));
});
it('concurrent cooldown losers do not spend the remaining daily capacity', async () => {
  await Promise.all([resend('email'), resend('email'), resend('email')]);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(VERIFY_RESEND_COOLDOWN_MS + 1);
    expect(await resend('email')).toEqual(sent('email'));
  }
  expect(state.deliveries).toEqual(Array(5).fill('email'));
});
it.each(['email', 'phone'] as const)('reports %s verification winning the issuance race truthfully', async (channel) => {
  state.race = 'verified';
  expect(await resend(channel)).toEqual({ data: { delivery: 'already_verified', message: channel === 'email' ? 'Email is already verified.' : 'Phone is already verified.' } });
  expect(state.writes).toBe(0); expect(state.deliveries).toEqual([]);
});
it('does not report a transferred registration as quota limited', async () => {
  state.race = 'transfer';
  expect(await resend('email')).toEqual({ error: 'Verification could not be started for this registration.' });
  expect(state.writes).toBe(0); expect(state.deliveries).toEqual([]);
});
it('records initial issuance failure using only fixed statuses', async () => {
  _setRateLimitStoreForTests({ hit: async () => { throw new Error('Store unavailable'); } });
  const result = await issueAndSendContactVerification({ registrationId: 'registration' });
  expect(result).toEqual({ email: 'failed', phone: 'failed', emailExpiresAt: null, phoneExpiresAt: null });
  expect(state.warn).toHaveBeenCalledWith('Initial contact verification unavailable', { scope: 'registration-verify', email: 'failed', phone: 'failed' });
  expect(state.writes).toBe(0); expect(state.deliveries).toEqual([]);
});
