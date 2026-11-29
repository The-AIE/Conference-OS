/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashTransferToken } from '@/lib/ticket-transfer';
import { Prisma } from '@prisma/client';

const seam = vi.hoisted(() => ({ db: {} as Record<string, unknown>, failAt: '' }));
vi.mock('@/lib/db', () => ({ prisma: seam.db }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/resend', () => ({ sendEmail: async () => ({ success: true }) }));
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
      if ('gte' in filter) return (row[key] as Date) >= (filter.gte as Date);
      return matches(row[key] as Row, filter);
    }
    return row[key] === value;
  });
}

// Transaction-local storage commits only when the real action callback succeeds.
function database(storage: State) {
  return Object.fromEntries(Object.keys(storage).map((model) => [model, {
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
  seam.failAt = '';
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
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('transfer holder privacy', () => {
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
