/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ConfirmationEmail from '@/lib/registration-confirmation-email';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), audit: vi.fn(),
  confirmation: vi.fn(), send: vi.fn(), configured: vi.fn(),
  warn: vi.fn(), createLogger: vi.fn(), recovery: vi.fn(), loggerScopes: [] as string[],
}));

vi.mock('@/lib/db', () => ({ prisma: {
  registration: { findFirst: mocks.findFirst, updateMany: mocks.updateMany, findUnique: mocks.findUnique },
  auditLog: { create: mocks.audit },
} }));
vi.mock('@/lib/registration-confirmation-email', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfirmationEmail>();
  mocks.confirmation.mockImplementation(actual.sendRegistrationConfirmationEmail);
  return { ...actual, sendRegistrationConfirmationEmail: mocks.confirmation };
});
vi.mock('@/lib/logger', () => ({
  createLogger: mocks.createLogger.mockImplementation((scope: string) => {
    mocks.loggerScopes.push(scope);
    return { warn: mocks.warn };
  }), logWarn: mocks.warn,
}));
vi.mock('@/lib/resend', () => ({ isResendConfigured: mocks.configured, sendEmail: mocks.send }));
vi.mock('@/lib/twilio', () => ({ isTwilioConfigured: vi.fn(), sendSms: vi.fn() }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: vi.fn() }));
vi.mock('@/lib/registration-owner-proof', () => ({ readAnonymousOwnerProof: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(), assertPublicActionRateLimit: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/registrations/recovery-email', () => ({ scheduleRegistrationRecoveryEmail: mocks.recovery }));

import { applyEmailVerification, isAutomaticFreeConfirmationEligible } from '@/lib/registration-verify-server';
import { hashVerifySecret } from '@/lib/registration-verify';
import { verifyConfirmationToken } from '@/lib/confirmation-token';
import { verifyEmailTokenAction } from '@/app/(public)/events/[eventSlug]/verify/actions';
import { respondToDuplicateRegistration } from '@/lib/registrations/duplicate-response';
import { AlreadyRegisteredError } from '@/lib/registrations/existing';

const now = new Date('2026-12-09T12:00:00Z');
const token = 'a'.repeat(43);
const input = { token, eventSlug: 'example-conf', now };
const lookup = {
  id: 'reg-free', transferCount: 2, event: { id: 'event-1' },
  emailVerifyTokenHash: hashVerifySecret(token), emailVerifiedAt: null,
  emailVerifyExpiresAt: new Date('2099-01-01T00:00:00Z'),
};
const free = {
  id: 'reg-free', email: 'attendee@example.test', firstName: 'Free', lastName: 'Attendee',
  transferCount: lookup.transferCount, emailVerifiedAt: now,
  status: 'CONFIRMED', eventId: 'event-1', stripePaymentId: null, paidAmountCents: 0,
  event: { id: 'event-1', slug: 'example-conf', name: 'Example Conference',
    startDate: new Date('2027-03-01T12:00:00Z'), timezone: 'America/New_York' },
  ticketType: { name: 'Free admission' },
};
const readSelection = {
  id: true, email: true, firstName: true, lastName: true, status: true, eventId: true,
  transferCount: true, emailVerifiedAt: true,
  stripePaymentId: true, paidAmountCents: true,
  event: { select: { id: true, slug: true, name: true, startDate: true, timezone: true } },
  ticketType: { select: { name: true } },
};

function selectReread(row: Omit<typeof free, 'emailVerifiedAt'> & { emailVerifiedAt: Date | null },
  select: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).filter(([field]) => select[field]));
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.findFirst.mockReset().mockResolvedValue(lookup);
  mocks.updateMany.mockReset().mockResolvedValue({ count: 1 });
  mocks.findUnique.mockReset().mockImplementation(async ({ select }) => selectReread(free, select));
  mocks.audit.mockReset().mockResolvedValue({ id: 'audit-1' });
  mocks.configured.mockReset().mockReturnValue(true);
  mocks.send.mockReset().mockResolvedValue({ success: true });
  const actual = await vi.importActual<typeof ConfirmationEmail>('@/lib/registration-confirmation-email');
  mocks.confirmation.mockReset().mockImplementation(actual.sendRegistrationConfirmationEmail);
});

function expectAudit(sent: boolean) {
  expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({ data: {
    actorType: 'SYSTEM', actorId: 'registration-confirmation:auto',
    action: 'registration.confirmation_auto_send', entityType: 'Registration', entityId: free.id,
    diff: { eventId: 'event-1', sent },
  } });
  expect(mocks.confirmation.mock.invocationCallOrder[0]).toBeLessThan(mocks.audit.mock.invocationCallOrder[0]);
}

function expectNoAttempt() {
  expect(mocks.confirmation).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
}

describe('automatic free confirmation eligibility (#263)', () => {
  it.each([
    ['zero amount', {}, true],
    ['null amount', { paidAmountCents: null }, true],
    ['pending', { status: 'PENDING' }, false],
    ['cancelled', { status: 'CANCELLED' }, false],
    ['refunded', { status: 'REFUNDED' }, false],
    ['waitlisted', { status: 'WAITLISTED' }, false],
    ['paid', { stripePaymentId: 'payment-1', paidAmountCents: 100 }, false],
    ['payment id with zero', { stripePaymentId: 'payment-1' }, false],
    ['payment id with null', { stripePaymentId: 'payment-1', paidAmountCents: null }, false],
    ['positive amount without payment id', { paidAmountCents: 100 }, false],
    ['negative amount', { paidAmountCents: -1 }, false],
    ['empty payment id', { stripePaymentId: '' }, false],
    ['cross-event', { eventId: 'other-event' }, false],
  ])('%s', (_name, overrides, eligible) => {
    expect(isAutomaticFreeConfirmationEligible({
      status: 'CONFIRMED', eventId: 'event-1', tokenEventId: 'event-1',
      stripePaymentId: null, paidAmountCents: 0, ...overrides,
    })).toBe(eligible);
  });
});

describe('applyEmailVerification automatic confirmation orchestration (#263)', () => {
  it('sends once after the winning update, using only registration values and the existing provider key', async () => {
    expect(await applyEmailVerification(input)).toEqual({ outcome: 'ok', registrationId: free.id, transferCount: 2 });
    expect(mocks.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { emailVerifyTokenHash: hashVerifySecret(token), event: { slug: input.eventSlug } },
      select: { id: true, transferCount: true, emailVerifyTokenHash: true,
        emailVerifyExpiresAt: true, emailVerifiedAt: true, event: { select: { id: true } } },
    });
    expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: free.id, emailVerifyTokenHash: hashVerifySecret(token),
        emailVerifiedAt: null, emailVerifyExpiresAt: { gt: now } },
      data: { emailVerifiedAt: now, emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
    });
    expect(mocks.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: free.id }, select: readSelection });
    expect(mocks.confirmation).toHaveBeenCalledExactlyOnceWith({
      to: free.email, firstName: free.firstName, lastName: free.lastName,
      eventName: free.event.name, eventStartDate: free.event.startDate, eventTimezone: free.event.timezone,
      eventSlug: free.event.slug, registrationId: free.id, transferCount: lookup.transferCount,
      ticketName: free.ticketType.name,
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].idempotencyKey).toBe('registration-confirmation:reg-free');
    const emailToken = mocks.send.mock.calls[0][0].text.match(/confirmation\?token=([^\s]+)/)![1];
    expect(verifyConfirmationToken(emailToken, free.event.slug)).toMatchObject({ rid: free.id, tc: 2 });
    const ordered = [mocks.findFirst, mocks.updateMany, mocks.findUnique, mocks.confirmation, mocks.send, mocks.audit]
      .map(mock => mock.mock.invocationCallOrder[0]);
    expect(ordered.every((order, index) => index === 0 || order > ordered[index - 1])).toBe(true);
    expectAudit(true);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('sequential reuse after the token is cleared makes exactly one attempt', async () => {
    mocks.findFirst.mockResolvedValueOnce(lookup).mockResolvedValueOnce(null);
    expect((await applyEmailVerification(input)).outcome).toBe('ok');
    expect(await applyEmailVerification(input)).toEqual({ outcome: 'invalid' });
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.confirmation).toHaveBeenCalledTimes(1);
    expect(mocks.findUnique).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].idempotencyKey).toBe('registration-confirmation:reg-free');
    expectAudit(true);
  });

  it.each([
    ['a transfer clears verification and changes the holder generation', lookup.transferCount + 1, null],
    ['the holder generation changes while verification is present', lookup.transferCount + 1, now],
    ['verification is cleared while the holder generation is unchanged', lookup.transferCount, null],
  ])('%s after the winning update skips confirmation without failing verification', async (_name, transferCount, emailVerifiedAt) => {
    let current: Omit<typeof free, 'emailVerifiedAt'> & { emailVerifiedAt: Date | null } = free;
    mocks.updateMany.mockImplementationOnce(async () => {
      // Change the reread state only after the verification write wins.
      current = { ...free, email: 'replacement@example.test', transferCount, emailVerifiedAt };
      return { count: 1 };
    });
    mocks.findUnique.mockImplementation(async ({ select }) => selectReread(current, select));

    expect(await applyEmailVerification(input)).toEqual({ outcome: 'ok', registrationId: free.id, transferCount: lookup.transferCount });
    expectNoAttempt();
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: free.id }, select: readSelection });
    expect(mocks.updateMany.mock.invocationCallOrder[0]).toBeLessThan(mocks.findUnique.mock.invocationCallOrder[0]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('concurrent clicks with exactly one winning conditional update make exactly one attempt', async () => {
    // Both lookups finish before either update resolves; the DB elects one winner.
    let releaseWinner!: (value: { count: number }) => void;
    const winner = new Promise<{ count: number }>(resolve => { releaseWinner = resolve; });
    mocks.updateMany.mockImplementationOnce(() => winner).mockImplementationOnce(async () => {
      releaseWinner({ count: 1 });
      return { count: 0 };
    });
    mocks.findUnique.mockImplementation(async ({ select }) => selectReread(free, select));
    const results = await Promise.all([applyEmailVerification(input), applyEmailVerification(input)]);
    expect(results.map(result => result.outcome).sort()).toEqual(['already_verified', 'ok']);
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.findUnique).toHaveBeenCalledTimes(2);
    expect(mocks.findUnique).toHaveBeenCalledWith({ where: { id: free.id }, select: { emailVerifiedAt: true } });
    expect(mocks.findUnique).toHaveBeenCalledWith({ where: { id: free.id }, select: readSelection });
    expect(mocks.confirmation).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].idempotencyKey).toBe('registration-confirmation:reg-free');
    expectAudit(true);
  });

  it.each([
    ['already_verified', { ...lookup, emailVerifiedAt: now }],
    ['expired', { ...lookup, emailVerifyExpiresAt: new Date(now.getTime() - 1) }],
    ['invalid', null],
  ])('%s verification sends nothing', async (outcome, row) => {
    mocks.findFirst.mockResolvedValue(row);
    expect((await applyEmailVerification(input)).outcome).toBe(outcome);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expectNoAttempt();
  });

  it('a token looked up under another event resolves no registration', async () => {
    mocks.findFirst.mockImplementation(async ({ where }) => where.event.slug === input.eventSlug ? lookup : null);
    expect(await applyEmailVerification({ ...input, eventSlug: 'another-event' })).toEqual({ outcome: 'invalid' });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expectNoAttempt();
  });

  it('an update that loses to expiry sends nothing', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue({ emailVerifiedAt: null });
    expect((await applyEmailVerification(input)).outcome).toBe('expired');
    expectNoAttempt();
  });

  it.each([
    ['pending paid', { ...free, status: 'PENDING', stripePaymentId: 'payment-1', paidAmountCents: 100 }],
    ['webhook-confirmed paid', { ...free, stripePaymentId: 'payment-1', paidAmountCents: 100 }],
    ['payment id with zero', { ...free, stripePaymentId: 'payment-1' }],
    ['amount without payment id', { ...free, paidAmountCents: 100 }],
    ['cancelled', { ...free, status: 'CANCELLED' }],
    ['moved registration and event', { ...free, eventId: 'other', event: { ...free.event, id: 'other' } }],
    ['mismatched reread event', { ...free, event: { ...free.event, id: 'other' } }],
    ['missing registration', null],
  ])('%s reread sends nothing', async (_name, row) => {
    mocks.findUnique.mockResolvedValue(row);
    expect((await applyEmailVerification(input)).outcome).toBe('ok');
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: free.id }, select: readSelection });
    expectNoAttempt();
  });

  it('a null amount is eligible in the real orchestration', async () => {
    mocks.findUnique.mockResolvedValue({ ...free, paidAmountCents: null });
    expect((await applyEmailVerification(input)).outcome).toBe('ok');
    expect(mocks.confirmation).toHaveBeenCalledTimes(1);
    expectAudit(true);
  });

  it('duplicate registration still schedules only its existing recovery notice', () => {
    expect(respondToDuplicateRegistration(new AlreadyRegisteredError(free.id), null, free.email)).toEqual({
      error: "You're already registered for this event with this email. We've sent your ticket details to that address.",
      code: 'ALREADY_REGISTERED', verifiedOwner: false,
    });
    expect(mocks.recovery).toHaveBeenCalledExactlyOnceWith(free.id);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expectNoAttempt();
  });

  it('a thrown sender leaves the real service outcome ok and audits sent false', async () => {
    mocks.confirmation.mockRejectedValue(new Error(free.email));
    expect(await applyEmailVerification(input)).toEqual({ outcome: 'ok', registrationId: free.id, transferCount: 2 });
    expect(mocks.updateMany.mock.invocationCallOrder[0]).toBeLessThan(mocks.confirmation.mock.invocationCallOrder[0]);
    expectAudit(false);
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(free.email);
  });

  it('a failed reread leaves verification ok without a send or audit attempt', async () => {
    mocks.findUnique.mockRejectedValue(new Error(free.email));
    expect((await applyEmailVerification(input)).outcome).toBe('ok');
    expectNoAttempt();
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Automatic registration confirmation unavailable',
      { registrationId: free.id, code: 'registration_read_failed' }
    );
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(free.email);
  });

  it.each(['resend_unconfigured', 'delivery_failed', 'sender_threw', 'audit_write_failed'])(
    '%s leaves verification and signed confirmation navigation intact without logging PII', async (code) => {
      const unsafeError = new Error(`${free.email} ${token} https://example.test/confirmation?token=private`);
      if (code === 'resend_unconfigured') mocks.configured.mockReturnValue(false);
      if (code === 'delivery_failed') mocks.send.mockResolvedValue({ success: false });
      if (code === 'sender_threw') mocks.confirmation.mockRejectedValue(unsafeError);
      if (code === 'audit_write_failed') mocks.audit.mockRejectedValue(unsafeError);
      const result = await verifyEmailTokenAction(input);
      expect(result.outcome).toBe('ok');
      expect(result.message).toBe('Your email address is verified.');
      const navigationToken = new URL(result.confirmationUrl!, 'https://example.test').searchParams.get('token')!;
      expect(verifyConfirmationToken(navigationToken, input.eventSlug)).toMatchObject({ rid: free.id, tc: 2 });
      expect(mocks.updateMany).toHaveBeenCalledTimes(1);
      expect(mocks.confirmation).toHaveBeenCalledTimes(1);
      expectAudit(code === 'audit_write_failed');
      expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
        'Automatic registration confirmation unavailable', { registrationId: free.id, code }
      );
      const logged = JSON.stringify(mocks.warn.mock.calls);
      for (const privateValue of [free.email, token, result.confirmationUrl!, unsafeError.message]) {
        expect(logged).not.toContain(privateValue);
      }
      expect(mocks.loggerScopes).toContain('registration-confirmation');
    }
  );
});
