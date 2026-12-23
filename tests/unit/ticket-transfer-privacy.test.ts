/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashTransferToken } from '@/lib/ticket-transfer';
import { Prisma } from '@prisma/client';
import React from 'react';
import { issueConfirmationToken, verifyConfirmationToken } from '@/lib/confirmation-token';
import { hashVerifySecret } from '@/lib/registration-verify';
import type * as VerificationServer from '@/lib/registration-verify-server';
import ConfirmationPage from '@/app/(public)/events/[eventSlug]/confirmation/page';
import { getContactVerificationStatusAction, resendContactVerificationAction, verifyPhoneCodeAction, verifyEmailTokenAction } from '@/app/(public)/events/[eventSlug]/verify/actions';

const seam = vi.hoisted(() => ({ db: {} as Record<string, unknown>, failAt: '', cookie: '', actor: null as string | null, actorEmail: '', deliveries: [] as string[] }));
vi.mock('@/lib/db', () => ({ prisma: seam.db }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/resend', () => ({ sendEmail: async () => ({ success: true }), isResendConfigured: () => true }));
vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: async () => seam.actor ? { status: 'ok', subject: seam.actor, actor: { id: seam.actor, email: seam.actorEmail } } : { status: 'unauthenticated' }, getCurrentSubject: async () => seam.actor }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: seam.cookie }) }) }));
vi.mock('@/lib/registration-verify-server', async (importOriginal) => ({
  ...await importOriginal<typeof VerificationServer>(),
  issueAndSendContactVerification: async ({ channels }: { channels: string }) => { seam.deliveries.push(channels); return { email: 'sent', phone: 'sent' }; },
  applyPhoneVerification: async () => { seam.deliveries.push('verify-phone'); return { outcome: 'ok' }; },
}));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEventBySlug: async () => {} }));
import { transferTicket } from '@/app/(public)/events/[eventSlug]/register/transfer/actions';

type Row = Record<string, unknown>;
type State = Record<string, Row[]>;
let state: State;
const token = 'A'.repeat(43);
const now = new Date('2027-01-01T00:00:00Z');
const input = { token, eventSlug: 'privacy-event', firstName: 'New', lastName: 'Holder', email: 'new@example.com' };
const directDeletes = [
  'registrationAnswer', 'directoryProfile', 'sessionSignup', 'virtualRegistration',
  'sessionReview', 'eventReview', 'broadcastRecipient', 'pushSubscription',
  'directoryConnectToken', 'ceParticipantProfile', 'sessionAttendanceEvidence',
  'attendanceException', 'termsAcceptance',
];
const pairedDeletes = {
  attendeeMessage: ['fromRegistrationId', 'toRegistrationId'],
  directoryConnection: ['fromRegistrationId', 'toRegistrationId'],
  messageBlock: ['blockerRegistrationId', 'blockedRegistrationId'],
  messageReport: ['reporterRegistrationId', 'reportedRegistrationId'],
};
const crmDeletes = ['crmContactLink', 'crmNote', 'crmTask', 'crmTagAssignment', 'crmActivity', 'crmDeliverable'];

const eventScopedModels = [
  'directoryProfile', 'sessionSignup', 'eventReview', 'directoryConnectToken',
  'ceParticipantProfile', 'sessionAttendanceEvidence', 'attendanceException',
  ...Object.keys(pairedDeletes), ...crmDeletes, 'sponsorCompTicket',
  'scholarshipApplication', 'mediaRegistration', 'supportCase', 'espSync', 'crmSync',
];

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return (value as Row[]).some((part) => matches(row, part));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const filter = value as Row;
      if ('startsWith' in filter) return typeof row[key] === 'string' && (row[key] as string).startsWith(filter.startsWith as string);
      if ('gte' in filter) return (row[key] as Date) >= (filter.gte as Date);
      if ('gt' in filter) return (row[key] as Date) > (filter.gt as Date);
      return matches(row[key] as Row, filter);
    }
    return row[key] === value;
  });
}

// Transaction-local storage commits only when the real action callback succeeds.
function database(storage: State) {
  return Object.fromEntries(Object.keys(storage).map((model) => [model, {
    findUnique: async ({ where }: { where: Row }) => storage[model].find((row) => matches(row, where)) ?? null,
    findFirst: async ({ where }: { where: Row }) => storage[model].find((row) => matches(row, where)) ?? null,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      if (seam.failAt === model) throw new Error('Injected write failure');
      const rows = storage[model].filter((row) => matches(row, where));
      const stored = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]));
      rows.forEach((row) => Object.assign(row, stored));
      return { count: rows.length };
    },
    deleteMany: async ({ where }: { where: Row }) => {
      if (seam.failAt === model) throw new Error('Injected write failure');
      const before = storage[model].length;
      storage[model] = storage[model].filter((row) => !matches(row, where));
      return { count: before - storage[model].length };
    },
    create: async ({ data }: { data: Row }) => { storage[model].push(data); return data; },
  }]));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com');
  vi.stubGlobal('React', React);
  seam.failAt = '';
  seam.cookie = '';
  seam.actor = null; seam.actorEmail = '';
  seam.deliveries = [];
  state = {
    registration: [{
      id: 'reg', eventId: 'event', firstName: 'Old', lastName: 'Holder', email: 'old@example.com',
      clerkUserId: 'old-clerk', ticketTypeId: 'ticket', ticketType: { name: 'Pass' },
      event: { id: 'event', slug: input.eventSlug, name: 'Event', ticketTransfersEnabled: true,
        startDate: new Date('2027-03-01T00:00:00Z'), timezone: 'UTC' },
      status: 'CONFIRMED', checkInAt: null, transferTokenHash: hashTransferToken(token),
      transferTokenExpiresAt: new Date('2027-01-02T00:00:00Z'), transferCount: 0,
      qrCode: 'old-qr', emailVerifiedAt: now, emailVerifyTokenHash: 'old-email-token',
      emailVerifyExpiresAt: now, phoneVerifiedAt: now, phoneVerifyCodeHash: 'old-phone-code',
      phoneVerifyExpiresAt: now, eventbriteAttendeeId: 'old-eb-person', eventbriteOrderId: 'old-eb-order', eventbriteBarcode: 'old-eb-qr',
      attributionVisitorId: 'old-browser', firstTouchUtmSource: 'old-source',
      peerMessagingDisabled: true, isScholarship: true, isMediaCredential: true,
      stripePaymentId: 'payment', paidAmountCents: 9900, ticketOrderId: 'order',
    }],
    event: [{ slug: input.eventSlug, name: 'Event', supportEmail: null }],
    auditLog: [],
    groupSeat: [{ id: 'seat', registrationId: 'reg', inviteEmail: 'old@example.com', claimToken: 'old-claim', claimedAt: now }],
    sponsorCompTicket: [{ id: 'comp', claimedByRegistrationId: 'reg', claimedByEmail: 'old@example.com', status: 'CLAIMED' }],
    scholarshipApplication: [{ id: 'scholar', registrationId: 'reg', email: 'old@example.com' }],
    mediaRegistration: [{ id: 'media', registrationId: 'reg', email: 'old@example.com', revokedAt: null }],
    invitee: [{ id: 'invite', registrationId: 'reg', email: 'old@example.com', claimTokenHash: 'old-invite' }],
    attendeeConsent: [{ id: 'consent', attendeeEmail: 'old@example.com', granted: true }],
    commPreference: [{ id: 'pref', email: 'old@example.com', optedIn: false }],
    karmaLedgerEntry: [{ id: 'karma', clerkUserId: 'old-clerk', points: 10 }],
    userBadge: [{ id: 'badge', clerkUserId: 'old-clerk' }],
    supportCase: [{ id: 'case', subjectId: 'reg', subjectKind: 'REGISTRATION', fromEmail: 'old@example.com' }],
    crmContactCollision: [{ id: 'collision', incomingSubjectId: 'reg', incomingSubjectKind: 'REGISTRATION' }],
    espSync: [{ recordId: 'reg', recordType: 'REGISTRATION', espContactId: 'old-contact' }, { recordId: 'other', recordType: 'REGISTRATION' }],
    crmSync: [{ recordId: 'reg', recordType: 'registration', crmRecordId: 'old-contact' }, { recordId: 'reg', recordType: 'sponsor' }],
  };
  for (const model of directDeletes) {
    state[model] = [
      { id: `${model}-old`, registrationId: 'reg', value: 'Private dietary answer', bio: 'Private bio' },
      { id: `${model}-other`, registrationId: 'other' },
    ];
  }
  for (const [model, [from, to]] of Object.entries(pairedDeletes)) {
    state[model] = [
      { id: `${model}-out`, [from]: 'reg', [to]: 'other' },
      { id: `${model}-in`, [from]: 'other', [to]: 'reg' },
      { id: `${model}-other`, [from]: 'other', [to]: 'third' },
    ];
  }
  for (const model of crmDeletes) {
    state[model] = [
      { id: 'old', subjectId: 'reg', subjectKind: 'REGISTRATION' },
      { id: 'key-only', subjectId: 'reg', subjectKindKey: 'registration', subjectKind: 'PARTNER' },
      { id: 'other-person', subjectId: 'other', subjectKind: 'REGISTRATION' },
      { id: 'other-kind', subjectId: 'reg', subjectKind: 'SPEAKER' },
    ];
  }
  for (const model of eventScopedModels) {
    for (const row of state[model]) row.eventId = 'event';
  }
  Object.assign(seam.db, database(state), {
    $transaction: async (callback: (tx: ReturnType<typeof database>) => Promise<unknown>) => {
      const pending = structuredClone(state);
      const result = await callback(database(pending));
      Object.keys(state).forEach((key) => { state[key] = pending[key]; });
      return result;
    },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('transfer holder privacy', () => {
  it('revokes the previous holder confirmation page after the real transfer commits', async () => {
    const oldToken = issueConfirmationToken('reg', input.eventSlug)!;
    const page = () => ConfirmationPage({ params: Promise.resolve({ eventSlug: input.eventSlug }), searchParams: Promise.resolve({ token: oldToken }) });
    expect((await page()).type).not.toHaveProperty('name', 'OrderNotFoundState');
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    expect((await page()).type).toHaveProperty('name', 'OrderNotFoundState');
  });

  it.each(['token', 'cookie', 'bare-id'])('revokes %s contact access and delivery after transfer for anonymous and signed-in callers', async (proof) => {
    const oldToken = issueConfirmationToken('reg', input.eventSlug)!;
    await transferTicket(input);
    Object.assign(state.registration[0], { phone: '+15555550123', smsConsent: true });
    if (proof === 'cookie') seam.cookie = oldToken;
    const request = { eventSlug: input.eventSlug, registrationId: 'reg', ...(proof === 'token' ? { confirmationToken: oldToken } : {}) };
    for (const actor of [null, 'old-clerk']) {
      seam.actor = actor;
      expect.soft(await getContactVerificationStatusAction(request)).toEqual({ error: 'You can only view verification status for your own registration.' });
      for (const channel of ['email', 'phone'] as const) {
        expect.soft(await resendContactVerificationAction({ ...request, channel })).toEqual({ error: 'You can only resend verification for your own registration.' });
      }
      expect.soft(await verifyPhoneCodeAction({ ...request, code: '123456' })).toEqual({ outcome: 'invalid', message: 'You can only verify contact details for your own registration.', error: 'You can only verify contact details for your own registration.' });
    }
    expect(seam.deliveries).toEqual([]);
  });

  it('accepts the current holder token and cookie, then revokes both on a second transfer', async () => {
    await transferTicket(input);
    const currentToken = issueConfirmationToken('reg', input.eventSlug, undefined, undefined, undefined, 1)!;
    const page = () => ConfirmationPage({ params: Promise.resolve({ eventSlug: input.eventSlug }), searchParams: Promise.resolve({ token: currentToken }) });
    expect((await page()).type).not.toHaveProperty('name', 'OrderNotFoundState');
    for (const proof of ['token', 'cookie']) {
      seam.cookie = proof === 'cookie' ? currentToken : '';
      const request = { eventSlug: input.eventSlug, registrationId: 'reg', confirmationToken: proof === 'token' ? currentToken : undefined };
      expect((await getContactVerificationStatusAction(request)).data?.email).toBe('***@example.com');
      expect(await resendContactVerificationAction({ ...request, channel: 'email' })).toEqual({ data: { delivery: 'sent', message: 'We sent a new verification link to your email.' } });
    }
    expect(seam.deliveries).toEqual(['email', 'email']);
    // Reissue a known transfer capability so the real transfer action can run again.
    state.registration[0].transferTokenHash = hashTransferToken(token);
    state.auditLog = [];
    expect(await transferTicket({ ...input, email: 'third@example.com' })).toMatchObject({ data: { completed: true } });
    expect(state.registration[0].transferCount).toBe(2);
    expect((await page()).type).toHaveProperty('name', 'OrderNotFoundState');
    expect(await getContactVerificationStatusAction({ eventSlug: input.eventSlug, registrationId: 'reg' })).toEqual({ error: 'You can only view verification status for your own registration.' });
  });

  it.each([0, null])('preserves legacy links for never-transferred registrations with count %s', async (transferCount) => {
    state.registration[0].transferCount = transferCount;
    state.registration[0].clerkUserId = 'anon_original';
    const token = issueConfirmationToken('reg', input.eventSlug)!;
    expect(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString())).not.toHaveProperty('tc');
    const page = await ConfirmationPage({ params: Promise.resolve({ eventSlug: input.eventSlug }), searchParams: Promise.resolve({ token }) });
    expect(page.type).not.toHaveProperty('name', 'OrderNotFoundState');
    const request = { eventSlug: input.eventSlug, registrationId: 'reg' };
    expect((await getContactVerificationStatusAction({ ...request, confirmationToken: token })).data?.email).toBe('***@example.com');
    seam.cookie = token;
    expect((await getContactVerificationStatusAction(request)).data?.email).toBe('***@example.com');
  });

  it('mints a current-generation confirmation link after the new holder verifies their email', async () => {
    await transferTicket(input);
    const emailToken = 'B'.repeat(43);
    Object.assign(state.registration[0], {
      emailVerifyTokenHash: hashVerifySecret(emailToken),
      emailVerifyExpiresAt: new Date(now.getTime() + 60_000),
    });
    const result = await verifyEmailTokenAction({ eventSlug: input.eventSlug, token: emailToken });
    expect(result.outcome).toBe('ok');
    expect(state.registration[0].emailVerifiedAt).toEqual(now);
    const confirmationToken = new URL(result.confirmationUrl!, 'https://example.com').searchParams.get('token')!;
    expect(verifyConfirmationToken(confirmationToken, input.eventSlug)).toMatchObject({ rid: 'reg', tc: 1 });
  });

  it('leaves no pre-transfer answer or profile in the new holder registration', async () => {
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    const holder = state.registration.find((row) => row.email === input.email)!;
    expect(holder.id).toBe('reg');
    expect(state.registrationAnswer.filter((row) => row.registrationId === holder.id)).toEqual([]);
    expect(state.directoryProfile.find((row) => row.registrationId === holder.id)).toBeUndefined();
  });

  it('removes personal child rows in both relationship directions, preserving other attendees', async () => {
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    for (const model of [...directDeletes, ...Object.keys(pairedDeletes)]) {
      expect(state[model].map((row) => row.id), model).toEqual([`${model}-other`]);
    }
  });

  it('resets verification, attribution and personal credentials, preserving paid ticket ownership', async () => {
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    expect(state.registration[0]).toMatchObject({
      emailVerifiedAt: null, emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
      phoneVerifiedAt: null, phoneVerifyCodeHash: null, phoneVerifyExpiresAt: null,
      eventbriteAttendeeId: 'old-eb-person', eventbriteOrderId: 'old-eb-order', eventbriteBarcode: null, attributionVisitorId: null,
      firstTouchUtmSource: null, peerMessagingDisabled: false, isScholarship: false,
      isMediaCredential: false, smsConsent: false, checkInAt: null,
      stripePaymentId: 'payment', paidAmountCents: 9900, ticketOrderId: 'order', transferCount: 1,
    });
    expect(state.registration[0].clerkUserId).not.toBe('old-clerk');
    expect(state.registration[0].qrCode).not.toBe('old-qr');
    expect(state.groupSeat[0]).toMatchObject({ registrationId: 'reg', inviteEmail: null, claimedAt: now });
    expect(state.groupSeat[0].claimToken).not.toBe('old-claim');
    expect(state.sponsorCompTicket[0]).toMatchObject({ claimedByRegistrationId: 'reg', claimedByEmail: null, status: 'CLAIMED' });
    expect(state.scholarshipApplication[0]).toMatchObject({ registrationId: null, email: 'old@example.com' });
    expect(state.mediaRegistration[0]).toMatchObject({ registrationId: null, revokedAt: now });
    expect(state.invitee[0]).toMatchObject({ registrationId: null, claimTokenHash: null });
    expect(state.attendeeConsent[0].granted).toBe(true);
    expect(state.commPreference[0].optedIn).toBe(false);
    expect(state.karmaLedgerEntry[0].clerkUserId).toBe('old-clerk');
    expect(state.userBadge[0].clerkUserId).toBe('old-clerk');
  });

  it('removes CRM enrichment links and holder notes while detaching independently addressed support cases', async () => {
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    for (const model of crmDeletes) {
      expect(state[model].map((row) => row.id), model).toEqual(['other-person', 'other-kind']);
    }
    expect(state.crmContactCollision).toEqual([]);
    expect(state.supportCase[0]).toMatchObject({ subjectId: null, subjectKind: null, subjectKindKey: null, fromEmail: 'old@example.com' });
  });

  it('removes previous holder sync links without clearing other people or record types', async () => {
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    expect(state.espSync).toEqual([{ recordId: 'other', recordType: 'REGISTRATION', eventId: 'event' }]);
    expect(state.crmSync).toEqual([{ recordId: 'reg', recordType: 'sponsor', eventId: 'event' }]);
  });

  it('scopes holder cleanup to the registration event on every model with an eventId', async () => {
    const protectedRows = Object.fromEntries(eventScopedModels.map((model) => {
      const row = { ...structuredClone(state[model][0]), id: `foreign-${model}`, eventId: 'other-event' };
      state[model].push(row);
      return [model, structuredClone(row)];
    }));
    expect(await transferTicket(input)).toMatchObject({ data: { completed: true } });
    for (const model of eventScopedModels) {
      expect(state[model].filter((row) => row.eventId === 'other-event'), model).toEqual([protectedRows[model]]);
      expect(state[model].filter((row) => row.eventId === 'event' && row.registrationId === 'reg'), model).toEqual([]);
    }
  });

  it('rolls the identity, all deletes and audit back if any cleanup write fails', async () => {
    const before = structuredClone(state);
    seam.failAt = 'directoryProfile';
    expect(await transferTicket(input)).toEqual({ error: 'The ticket could not be transferred. Please try again.' });
    expect(state).toEqual(before);
  });

  it('does not delete answers written by the new holder when a transfer link is replayed', async () => {
    await transferTicket(input);
    state.registrationAnswer.push({ id: 'new-answer', registrationId: 'reg', value: 'New answer' });
    state.directoryProfile.push({ id: 'new-profile', registrationId: 'reg', bio: 'New bio' });
    const before = structuredClone(state);
    expect(await transferTicket(input)).toEqual({ data: { completed: true } });
    expect(state).toEqual(before);
  });

  it.each(['wrong-event', 'expired', 'checked-in', 'bad-token'])('leaves personal data untouched for %s', async (reason) => {
    const request = { ...input };
    if (reason === 'wrong-event') request.eventSlug = 'different-event';
    if (reason === 'expired') state.registration[0].transferTokenExpiresAt = new Date('2026-01-01');
    if (reason === 'checked-in') state.registration[0].checkInAt = now;
    if (reason === 'bad-token') request.token = 'B'.repeat(43);
    const before = structuredClone(state);
    expect((await transferTicket(request)).error).toBeDefined();
    expect(state).toEqual(before);
  });
});

it.each([null, 'anon_guest', 'anon_transfer_holder', 'user_owner'])('offers sign-out guidance instead of unauthorized controls for owner %s', async (owner) => {
  state.registration[0].clerkUserId = owner;
  seam.actor = 'different-account';
  const token = issueConfirmationToken('reg', input.eventSlug)!;
  const page = await ConfirmationPage({ params: Promise.resolve({ eventSlug: input.eventSlug }), searchParams: Promise.resolve({ token }) });
  const nodes: React.ReactElement[] = [];
  const walk = (node: React.ReactNode): void => { React.Children.forEach(node, child => {
    if (React.isValidElement<{ children?: React.ReactNode }>(child)) { nodes.push(child); walk(child.props.children); }
  }); };
  walk(page);
  expect(nodes.filter(node => typeof node.type === 'function' && ['ContactVerification', 'RequestTransferLink'].includes(node.type.name))).toHaveLength(0);
  expect(nodes.find(node => (node.props as { role?: string }).role === 'status')?.props).toMatchObject({ children: 'To verify contact details or request a ticket transfer, sign out and reopen this confirmation link, or sign in with the registration account or a verified email that matches the registration.' });
});

it.each([null, 'old-clerk', 'verified-email-account'])('keeps authorized verification and transfer controls for %s', async (actor) => {
  seam.actor = actor;
  seam.actorEmail = actor === 'verified-email-account' ? 'old@example.com' : '';
  const token = issueConfirmationToken('reg', input.eventSlug)!;
  const page = await ConfirmationPage({ params: Promise.resolve({ eventSlug: input.eventSlug }), searchParams: Promise.resolve({ token }) });
  const names: string[] = [];
  const walk = (node: React.ReactNode): void => { React.Children.forEach(node, child => {
    if (React.isValidElement<{ children?: React.ReactNode }>(child)) {
      if (typeof child.type === 'function') names.push(child.type.name);
      walk(child.props.children);
    }
  }); };
  walk(page);
  expect(names).toContain('ContactVerification');
  expect(names).toContain('RequestTransferLink');
});


it.each([true, false])('transfer keeps three attempts and shared bounded backoff (exhaust=%s)', async exhaust => {
  const realTransaction = seam.db.$transaction as (run: (tx: unknown) => Promise<unknown>, options: unknown) => Promise<unknown>;
  const conflict = new Prisma.PrismaClientKnownRequestError('private detail', { code: 'P2034', clientVersion: 'test' });
  const transaction = vi.fn().mockRejectedValue(conflict);
  if (!exhaust) transaction.mockRejectedValueOnce(conflict).mockImplementationOnce(realTransaction);
  seam.db.$transaction = transaction;
  const timer = vi.spyOn(globalThis, 'setTimeout');
  const promise = transferTicket(input);
  await vi.runAllTimersAsync();
  const result = await promise;
  expect(transaction).toHaveBeenCalledTimes(exhaust ? 3 : 2);
  if (exhaust) {
    expect(result.error).toBe('The ticket could not be transferred. Please try again.');
    expect(state.auditLog).toHaveLength(0);
    expect(seam.deliveries).toEqual([]);
  } else {
    expect(result.data).toEqual({ completed: true });
    expect(state.auditLog).toHaveLength(1);
  }
  const delays = timer.mock.calls.map(call => call[1]);
  expect(delays).toHaveLength(exhaust ? 2 : 1);
  delays.forEach((delay, i) => {
    expect(delay).toBeGreaterThanOrEqual(25 * (i + 1));
    expect(delay).toBeLessThanOrEqual(25 * (i + 1) + 25);
  });
  for (const [, options] of transaction.mock.calls) expect(options).toEqual({ isolationLevel: 'Serializable', timeout: 15000 });
});
