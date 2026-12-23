/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmationCapabilityCookieName, issueConfirmationToken } from '@/lib/confirmation-token';
import { canAccessRegistrationAsOwner } from '@/lib/registration-verify';
import { _resetRateLimitForTests, _setRateLimitBackendForTests } from '@/lib/rate-limit';

const state = vi.hoisted(() => ({
  actor: null as { id: string; verifiedEmails?: string[] } | null,
  identityFailure: '' as '' | 'missing actor' | 'wrong subject' | 'transient error' | 'throw',
  transferCount: 0,
  cookie: undefined as string | undefined,
  cookieThrows: false,
  owner: 'anon_attendee' as string | null,
  email: 'attendee@example.test',
  phone: '+15555550127' as string | null,
  writes: [] as string[],
  deliveries: [] as string[],
  findFirst: vi.fn(),
  cookieGet: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: async () => state.actor,
  resolveCurrentIdentity: async () => {
    if (state.identityFailure === 'throw') throw new Error('Identity unavailable');
    if (state.identityFailure === 'transient error') return { status: 'transient_error' };
    if (state.identityFailure === 'missing actor') return { status: 'ok', subject: 'user_other', actor: null };
    if (state.identityFailure === 'wrong subject') return { status: 'ok', subject: 'user_other', actor: { id: 'user_owner' } };
    return state.actor ? { status: 'ok', subject: state.actor.id, actor: state.actor } : { status: 'unauthenticated' };
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '192.0.2.27' }),
  cookies: async () => {
    if (state.cookieThrows) throw new Error('Unavailable');
    return { get: state.cookieGet };
  },
}));
vi.mock('@/lib/db', () => ({ prisma: { registration: {
  findFirst: state.findFirst,
  updateMany: async () => { state.writes.push('transfer'); return { count: 1 }; },
} } }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEventBySlug: async () => {} }));
vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => true,
  sendEmail: async () => { state.deliveries.push('transfer'); return { success: true }; },
}));
vi.mock('@/lib/twilio', () => ({ isTwilioConfigured: () => true }));
vi.mock('@/lib/registration-verify-server', () => ({
  applyPhoneVerification: async () => { state.writes.push('phone'); return { outcome: 'ok' }; },
  issueAndSendContactVerification: async ({ channels }: { channels: string }) => {
    state.writes.push(channels);
    state.deliveries.push(channels);
    return { email: 'sent', phone: 'sent' };
  },
}));
import {
  getContactVerificationStatusAction,
  resendContactVerificationAction,
  verifyPhoneCodeAction,
} from '@/app/(public)/events/[eventSlug]/verify/actions';
import { requestTicketTransferLink } from '@/app/(public)/events/[eventSlug]/register/transfer/actions';

const base = { eventSlug: 'summit', registrationId: 'reg_attendee' };
const genericTransfer = { data: { message: 'If this ticket is eligible, a transfer link will be sent to its current attendee email.' } };
const actions = [
  { name: 'status', run: (confirmationToken?: string | null) => getContactVerificationStatusAction({ ...base, confirmationToken }), denied: { error: 'You can only view verification status for your own registration.' } },
  { name: 'email resend', run: (confirmationToken?: string | null) => resendContactVerificationAction({ ...base, confirmationToken, channel: 'email' }), denied: { error: 'You can only resend verification for your own registration.' } },
  { name: 'SMS resend', run: (confirmationToken?: string | null) => resendContactVerificationAction({ ...base, confirmationToken, channel: 'phone' }), denied: { error: 'You can only resend verification for your own registration.' } },
  { name: 'phone verification', run: (confirmationToken?: string | null) => verifyPhoneCodeAction({ ...base, confirmationToken, code: '123456' }), denied: { outcome: 'invalid', message: 'You can only verify contact details for your own registration.', error: 'You can only verify contact details for your own registration.' } },
  { name: 'transfer request', run: (confirmationToken?: string | null) => requestTicketTransferLink({ ...base, ...{ confirmationToken } }), denied: genericTransfer },
];
const token = (id = base.registrationId, slug = base.eventSlug, ttl?: number) => issueConfirmationToken(id, slug, Date.now(), ttl)!;

beforeEach(() => {
  vi.stubEnv('CONFIRMATION_TOKEN_SECRET', 'owner-proof-test-signing-material');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test');
  vi.stubEnv('RATE_LIMIT_DISABLED', 'true');
  _resetRateLimitForTests();
  state.actor = null;
  state.identityFailure = '';
  state.transferCount = 0;
  state.owner = 'anon_attendee';
  state.email = 'attendee@example.test';
  state.phone = '+15555550127';
  state.cookie = undefined;
  state.cookieThrows = false;
  state.writes = [];
  state.deliveries = [];
  state.cookieGet.mockReset().mockImplementation(() => state.cookie ? { value: state.cookie } : undefined);
  state.findFirst.mockReset().mockImplementation(async () => ({
    id: base.registrationId, clerkUserId: state.owner,
    email: state.email, phone: state.phone, smsConsent: true,
    emailVerifiedAt: null, phoneVerifiedAt: null,
    status: 'CONFIRMED', checkInAt: null, transferCount: state.transferCount, transferTokenHash: null,
    event: { slug: base.eventSlug, name: 'Summit', ticketTransfersEnabled: true,
      startDate: new Date(Date.now() + 30 * 86400000), timezone: 'UTC' },
  }));
});
afterEach(() => { vi.unstubAllEnvs(); _resetRateLimitForTests(); });

describe.each([null, 'anon_attendee'])('anonymous owner proof (#527), owner=%s', (owner) => {
  beforeEach(() => { state.owner = owner; });
  it('pure ownership predicate denies a bare registration id', () => {
    expect(canAccessRegistrationAsOwner({ registrationClerkUserId: owner, actorClerkUserId: null })).toBe(false);
  });
  describe.each(actions)('$name', ({ name, run, denied }) => {
    it.each(['missing actor', 'wrong subject', 'transient error', 'throw'] as const)('rejects %s identity even with a current signed capability', async (failure) => {
      state.identityFailure = failure;
      state.owner = 'user_owner';
      expect(await run(token())).toEqual(denied);
      expect(state.writes).toEqual([]);
      expect(state.deliveries).toEqual([]);
    });
    it.each(['unsigned', 'expired', 'other event', 'other registration', 'tampered'])('rejects %s cookie proof without writes or delivery', async (kind) => {
      state.cookie = kind === 'unsigned' ? base.registrationId
        : kind === 'expired' ? token(undefined, undefined, -1)
        : kind === 'other event' ? token(undefined, 'other-event')
        : kind === 'other registration' ? token('other_registration')
        : `${token()}.tampered`;
      expect(await run()).toEqual(denied);
      expect(state.writes).toEqual([]);
      expect(state.deliveries).toEqual([]);
    });
    it.each(['missing', 'unsigned', 'expired', 'other event', 'other registration', 'tampered', 'cookie failure'])('rejects %s proof without writes or delivery', async (kind) => {
      const proof = kind === 'missing' || kind === 'cookie failure' ? undefined
        : kind === 'unsigned' ? base.registrationId
        : kind === 'expired' ? token(undefined, undefined, -1)
        : kind === 'other event' ? token(undefined, 'other-event')
        : kind === 'other registration' ? token('other_registration')
        : `${token()}.tampered`;
      state.cookieThrows = kind === 'cookie failure';
      expect(await run(proof)).toEqual(denied);
      expect(state.writes).toEqual([]);
      expect(state.deliveries).toEqual([]);
    });
    it.each(['token', 'cookie'])('accepts valid signed %s proof', async (source) => {
      const proof = token();
      if (source === 'cookie') state.cookie = proof;
      const result = await run(source === 'token' ? proof : undefined);
      if (name === 'transfer request') {
        expect(result).toEqual(genericTransfer);
        expect(state.writes).toEqual(['transfer']);
        expect(state.deliveries).toEqual(['transfer']);
      } else {
        expect(result).not.toHaveProperty('error');
        if (name === 'status') {
          expect(result).toEqual({ data: {
            email: '***@example.test', phone: '***-***-0127', smsConsent: true,
            emailVerified: false, phoneVerified: false, emailPending: true, phonePending: true,
            resendConfigured: true, twilioConfigured: true,
          } });
        } else {
          expect(state.writes).toHaveLength(1);
        }
      }
      if (source === 'cookie') expect(state.cookieGet).toHaveBeenCalledWith(confirmationCapabilityCookieName(base.registrationId));
    });
  });
});

describe('signed-in ownership and resend throttling (#527)', () => {
  it.each(actions)('$name accepts a signed-out account holder with token or cookie', async ({ name, run }) => {
    state.owner = 'user_owner';
    for (const source of ['token', 'cookie']) {
      state.cookie = source === 'cookie' ? token() : undefined;
      const result = await run(source === 'token' ? token() : undefined);
      expect(result).not.toHaveProperty('error');
    }
    if (name !== 'status') expect(state.writes).toHaveLength(2);
  });
  it.each(actions)('$name rejects proof from before a transfer', async ({ run, denied }) => {
    state.transferCount = 1;
    state.cookie = token();
    expect(await run(token())).toEqual(denied);
    expect(state.writes).toEqual([]);
    expect(state.deliveries).toEqual([]);
  });
  it.each(actions)('$name accepts current proof after transfer', async ({ name, run }) => {
    state.transferCount = 1;
    const proof = issueConfirmationToken(base.registrationId, base.eventSlug, Date.now(), undefined, undefined, 1)!;
    expect(await run(proof)).not.toHaveProperty('error');
    if (name !== 'status') expect(state.writes).toHaveLength(1);
  });
  it.each(actions)('$name accepts a signed-in verified email match', async ({ name, run }) => {
    state.owner = 'user_owner';
    state.actor = { id: 'user_other', verifiedEmails: [' Attendee@Example.test '] };
    expect(await run()).not.toHaveProperty('error');
    if (name !== 'status') expect(state.writes).toHaveLength(1);
  });
  it.each(actions)('$name rejects a signed-in unrelated account on an anonymous row', async ({ run, denied }) => {
    state.actor = { id: 'user_other' };
    expect(await run(token())).toEqual(denied);
    expect(state.writes).toEqual([]);
    expect(state.deliveries).toEqual([]);
  });
  it.each(actions)('$name rejects another Clerk owner even with anonymous proof', async ({ run, denied }) => {
    state.owner = 'user_owner';
    state.actor = { id: 'user_other' };
    expect(await run(token())).toEqual(denied);
    expect(state.writes).toEqual([]);
    expect(state.deliveries).toEqual([]);
  });
  it.each(actions)('$name permits the signed-in owner without a token', async ({ name, run }) => {
    state.owner = 'user_owner';
    state.actor = { id: 'user_owner' };
    expect(await run()).not.toHaveProperty('error');
    if (name !== 'status') expect(state.writes).toHaveLength(1);
  });
  it.each(['email', 'phone'] as const)('blocks the sixth %s resend before further delivery', async (channel) => {
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    _setRateLimitBackendForTests('memory');
    const confirmationToken = token();
    for (let i = 0; i < 5; i++) {
      expect(await resendContactVerificationAction({ ...base, confirmationToken, channel })).toEqual({ data: {
        delivery: 'sent', message: channel === 'email' ? 'We sent a new verification link to your email.' : 'We sent a new verification code by SMS.',
      } });
    }
    const result = await resendContactVerificationAction({ ...base, confirmationToken, channel });
    expect(result).toEqual({ error: 'Too many requests. Try again in a minute.' });
    expect(state.deliveries).toHaveLength(5);
    expect(state.writes).toHaveLength(5);
  });
  it('shares the resend limit between email and SMS', async () => {
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    _setRateLimitBackendForTests('memory');
    const confirmationToken = token();
    for (let i = 0; i < 5; i++) {
      expect(await resendContactVerificationAction({ ...base, confirmationToken,
        channel: i % 2 ? 'phone' : 'email',
      })).not.toHaveProperty('error');
    }
    expect(await resendContactVerificationAction({ ...base, confirmationToken, channel: 'phone' }))
      .toEqual({ error: 'Too many requests. Try again in a minute.' });
    expect(state.deliveries).toEqual(['email', 'phone', 'email', 'phone', 'email']);
    expect(state.writes).toEqual(state.deliveries);
  });
  it.each([
    { email: 'attendee', phone: '1234', maskedEmail: '[invalid]', maskedPhone: '***-***-1234' },
    { email: 'a@example.test', phone: null, maskedEmail: '***@example.test', maskedPhone: null },
    { email: 'attendee@example.test', phone: '+1 (555) 555-0127', maskedEmail: '***@example.test', maskedPhone: '***-***-0127' },
  ])('masks contact values for $email / $phone', async ({ email, phone, maskedEmail, maskedPhone }) => {
    state.email = email;
    state.phone = phone;
    expect(await getContactVerificationStatusAction({ ...base, confirmationToken: token() })).toEqual({ data: {
      email: maskedEmail, phone: maskedPhone, smsConsent: true,
      emailVerified: false, phoneVerified: false, emailPending: true, phonePending: Boolean(phone),
      resendConfigured: true, twilioConfigured: true,
    } });
  });
});
