/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public registration actions return an allowlist, not the source row.
 * Adversarial person fields on the mocked row must not appear in the result,
 * and writes stay on the caller's registration, order, or seat.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TERMS_TEMPLATE_VERSION_TOKEN } from '@/lib/terms-acceptance';
import { hashTransferToken } from '@/lib/ticket-transfer';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertPublicActionRateLimit: vi.fn(),
  getCurrentUserOrTestIdentity: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
  discountCodeFindFirst: vi.fn(),
  discountCodeCreate: vi.fn(),
  discountCodeUpdate: vi.fn(),
  discountCodeDelete: vi.fn(),
  registrationCreate: vi.fn(),
  registrationCount: vi.fn(),
  registrationUpdate: vi.fn(),
  registrationUpdateMany: vi.fn(),
  registrationFindFirst: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationDelete: vi.fn(),
  ticketOrderFindUnique: vi.fn(),
  ticketOrderCreate: vi.fn(),
  ticketOrderUpdate: vi.fn(),
  ticketOrderDelete: vi.fn(),
  groupOrderFindUnique: vi.fn(),
  groupOrderCreate: vi.fn(),
  groupOrderUpdate: vi.fn(),
  groupSeatUpdate: vi.fn(),
  groupSeatUpdateMany: vi.fn(),
  groupSeatCreate: vi.fn(),
  groupSeatDelete: vi.fn(),
  auditLogFindFirst: vi.fn(),
  auditLogCreate: vi.fn(),
  transaction: vi.fn(),
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
  sendEmail: vi.fn(),
  captureSponsorConsent: vi.fn(),
  loadEventSponsorTierScope: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
  captureCommunity: vi.fn(),
  issueConfirmationToken: vi.fn(),
  issueAndSendContactVerification: vi.fn(),
  linkPublicRegistrationToCrmSafe: vi.fn(),
  linkGroupOrderRegistrationsToCrmSafe: vi.fn(),
  validateRegistrationAnswers: vi.fn(),
  toRegistrationAnswerCreateRows: vi.fn(),
  registrationAttributionData: vi.fn(),
  notifySlack: vi.fn(),
  notifyDiscord: vi.fn(),
  recordActivity: vi.fn(),
  claimImported: vi.fn(),
  tryAttributeReferral: vi.fn(),
  readReferralCookieCode: vi.fn(),
  onWebinar: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: async () => ({ status: 'ok', subject: 'user_owner', actor: { id: 'user_owner' } }) }));
vi.mock('@/lib/registration-owner-proof', () => ({ readAnonymousOwnerProof: async () => false }));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/demo-mode-guard', () => {
  class DemoModeMutationError extends Error {
    constructor() {
      super('Demo Mode');
      this.name = 'DemoModeMutationError';
    }
  }
  return {
    DemoModeMutationError,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
    assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
  };
});
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: mocks.assertPublicActionRateLimit,
}));
vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUserOrTestIdentity,
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: mocks.validateRegistrationAnswers,
}));
vi.mock('@/lib/registration-answer-encryption', () => ({
  toRegistrationAnswerCreateRows: mocks.toRegistrationAnswerCreateRows,
}));
vi.mock('@/lib/marketing-attribution-server', () => ({
  registrationAttributionData: mocks.registrationAttributionData,
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlack,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: mocks.notifyDiscord,
}));
vi.mock('@/lib/registration-verify-server', () => ({
  issueAndSendContactVerification: mocks.issueAndSendContactVerification,
}));
vi.mock('@/lib/referral', () => ({
  tryAttributeReferralOnRegistration: mocks.tryAttributeReferral,
}));
vi.mock('@/lib/referral-click-server', () => ({
  readReferralCookieCode: mocks.readReferralCookieCode,
}));
vi.mock('@/lib/sponsor-consent-server', () => ({
  // #329: the badge-scan reference read at submit; none means the
  // registration's own choice stands.
  badgeScanReferenceAtSubmit: vi.fn().mockResolvedValue(undefined),
  captureSponsorConsentAfterRegistration: mocks.captureSponsorConsent,
  loadEventSponsorTierScope: mocks.loadEventSponsorTierScope,
  resolveConsentSourceIp: mocks.resolveConsentSourceIp,
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: mocks.captureCommunity,
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('@/lib/esp/webinar-registrant-dispatch', () => ({
  onRegistrationConfirmedForWebinarSync: mocks.onWebinar,
}));
vi.mock('@/lib/registration-claim', () => ({
  claimImportedRegistrationsForCurrentUser: mocks.claimImported,
}));
vi.mock('@/lib/confirmation-token', () => ({
  issueConfirmationToken: mocks.issueConfirmationToken,
}));
vi.mock('@/lib/crm/contact-spine', () => ({
  linkPublicRegistrationToCrmSafe: mocks.linkPublicRegistrationToCrmSafe,
  linkGroupOrderRegistrationsToCrmSafe: mocks.linkGroupOrderRegistrationsToCrmSafe,
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({
    get: (name: string) =>
      name.toLowerCase() === 'user-agent' ? 'VitestAgent/1.0' : null,
  })),
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction,
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findFirst: mocks.ticketTypeFindFirst },
    discountCode: {
      findFirst: mocks.discountCodeFindFirst,
      create: mocks.discountCodeCreate,
      update: mocks.discountCodeUpdate,
      delete: mocks.discountCodeDelete,
    },
    registration: {
      findFirst: mocks.registrationFindFirst,
      findUnique: mocks.registrationFindUnique,
      create: mocks.registrationCreate,
      count: mocks.registrationCount,
      update: mocks.registrationUpdate,
      updateMany: mocks.registrationUpdateMany,
      delete: mocks.registrationDelete,
    },
    ticketOrder: {
      findUnique: mocks.ticketOrderFindUnique,
      create: mocks.ticketOrderCreate,
      update: mocks.ticketOrderUpdate,
      delete: mocks.ticketOrderDelete,
    },
    groupOrder: {
      findUnique: mocks.groupOrderFindUnique,
      create: mocks.groupOrderCreate,
      update: mocks.groupOrderUpdate,
    },
    groupSeat: {
      update: mocks.groupSeatUpdate,
      updateMany: mocks.groupSeatUpdateMany,
      create: mocks.groupSeatCreate,
      delete: mocks.groupSeatDelete,
    },
    auditLog: {
      findFirst: mocks.auditLogFindFirst,
      create: mocks.auditLogCreate,
    },
  },
}));
vi.mock('../../src/app/(public)/events/[eventSlug]/register/inventory', () => ({
  createRegistrationInInventoryTransaction:
    mocks.createRegistrationInInventoryTransaction,
  occupyingInventoryWhere: vi.fn().mockReturnValue({}),
  runInventoryTransaction: mocks.runInventoryTransaction,
  TicketInventoryError: class TicketInventoryError extends Error {},
}));

import {
  createRegistration,
  requestInvoiceRegistration,
  validateDiscountCode,
} from '../../src/app/(public)/events/[eventSlug]/register/actions';
import {
  claimGroupSeat,
  createGroupOrder,
  updateGroupSeat,
} from '../../src/app/(public)/events/[eventSlug]/register/group/actions';
import {
  requestTicketTransferLink,
  transferTicket,
} from '../../src/app/(public)/events/[eventSlug]/register/transfer/actions';

const OTHER_PERSON = 'other-person@example.com';
const SECRET = 'secret-note';

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort();
}

function expectNoLeak(value: unknown, needles: string[]) {
  const json = JSON.stringify(value);
  for (const needle of needles) {
    expect(json).not.toContain(needle);
  }
}

function futureEventStart(): Date {
  return new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);
}

function termsClient() {
  return {
    organization: { findFirst: vi.fn(async () => null) },
    organizationLegalDocument: { findUnique: vi.fn(async () => null) },
  };
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  mocks.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  mocks.getCurrentUserOrTestIdentity.mockResolvedValue(null);
  mocks.eventFindUnique.mockResolvedValue({
    externalTicketUrl: null,
    name: 'Test Event',
    slug: 'test-event',
  });
  mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'GA' });
  mocks.discountCodeFindFirst.mockResolvedValue(null);
  mocks.registrationCount.mockResolvedValue(0);
  mocks.ticketOrderFindUnique.mockResolvedValue(null);
  mocks.groupOrderFindUnique.mockResolvedValue(null);
  mocks.registrationFindUnique.mockResolvedValue(null);
  mocks.registrationFindFirst.mockResolvedValue(null);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.issueConfirmationToken.mockReturnValue('confirm-token-test');
  mocks.registrationAttributionData.mockResolvedValue({});
  mocks.validateRegistrationAnswers.mockReturnValue({ ok: true, values: [] });
  mocks.toRegistrationAnswerCreateRows.mockImplementation(
    (
      registrationId: string,
      values: Array<{ questionId: string; value: unknown }>
    ) =>
      values.map((entry) => ({
        registrationId,
        questionId: entry.questionId,
        value: entry.value,
      }))
  );
  mocks.loadEventSponsorTierScope.mockResolvedValue('all');
  mocks.resolveConsentSourceIp.mockResolvedValue(null);
  mocks.captureSponsorConsent.mockResolvedValue(undefined);
  mocks.captureCommunity.mockResolvedValue({ written: false });
  mocks.readReferralCookieCode.mockResolvedValue(null);
  mocks.claimImported.mockResolvedValue({ claimed: 0 });
});

describe('validateDiscountCode allowlist', () => {
  it('returns only id and the two price fields and writes nothing', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({
      id: 'disc-1',
      discountPercent: 25,
      discountAmount: null,
      createdByEmail: 'staff@example.com',
      uses: 3,
      maxUses: 10,
      _count: { registrations: 1 },
      code: 'SAVE20',
      expiresAt: null,
      eventId: 'evt-1',
    });

    const result = await validateDiscountCode({
      eventId: 'evt-1',
      code: 'save20',
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual([
      'discountAmount',
      'discountPercent',
      'id',
    ]);
    expect(result.data).toEqual({
      id: 'disc-1',
      discountPercent: 25,
      discountAmount: null,
    });
    expectNoLeak(result, ['staff@example.com', 'SAVE20']);
    expect(mocks.discountCodeCreate).not.toHaveBeenCalled();
    expect(mocks.discountCodeUpdate).not.toHaveBeenCalled();
    expect(mocks.discountCodeDelete).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.registrationDelete).not.toHaveBeenCalled();
    expect(mocks.ticketOrderCreate).not.toHaveBeenCalled();
    expect(mocks.ticketOrderUpdate).not.toHaveBeenCalled();
    expect(mocks.ticketOrderDelete).not.toHaveBeenCalled();
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
    expect(mocks.groupSeatCreate).not.toHaveBeenCalled();
    expect(mocks.groupSeatUpdate).not.toHaveBeenCalled();
    expect(mocks.groupSeatUpdateMany).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });
});

describe('createRegistration allowlist', () => {
  it('returns id, status, confirmationToken, and offerKarmaStep only', async () => {
    const answerCreateMany = vi.fn(async () => ({ count: 1 }));
    const termsCreate = vi.fn(async () => ({ id: 'ta-1' }));
    mocks.validateRegistrationAnswers.mockReturnValue({
      ok: true,
      values: [{ questionId: 'q1', value: 'Analytical Engines' }],
    });
    mocks.createRegistrationInInventoryTransaction.mockResolvedValue({
      id: 'reg-ada',
      status: 'CONFIRMED',
      email: 'ada@example.com',
      internalNote: SECRET,
      billingEmail: OTHER_PERSON,
      linkedRegistrationId: 'reg-other',
      eventId: 'evt-1',
      ticketTypeId: 'tt-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      clerkUserId: 'anon_test',
      organization: null,
      phone: null,
      lastTouchUtmContent: null,
      firstTouchUtmContent: null,
    });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(async () => []),
          registration: { findFirst: vi.fn(async () => null) },
          registrationQuestion: { findMany: vi.fn(async () => []) },
          registrationAnswer: { createMany: answerCreateMany },
          ...termsClient(),
          termsAcceptance: { create: termsCreate },
        })
    );

    const result = await createRegistration({
      eventId: 'evt-1',
      ticketTypeId: 'tt-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
      answers: { q1: 'Analytical Engines' },
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual([
      'confirmationToken',
      'id',
      'offerKarmaStep',
      'status',
    ]);
    expect(result.data).toEqual({
      id: 'reg-ada',
      status: 'CONFIRMED',
      confirmationToken: 'confirm-token-test',
      offerKarmaStep: false,
    });
    expectNoLeak(result, [SECRET, 'ada@example.com', OTHER_PERSON, 'reg-other']);

    const written = mocks.createRegistrationInInventoryTransaction.mock.calls[0][1];
    expect(written.data.email).toBe('ada@example.com');
    expect(written.data.eventId).toBe('evt-1');
    expect(written.data.email).not.toBe(OTHER_PERSON);
    expect(JSON.stringify(written)).not.toContain('reg-other');
    expect(mocks.toRegistrationAnswerCreateRows).toHaveBeenCalledWith(
      'reg-ada',
      expect.any(Array),
      expect.any(Array)
    );
    expect(answerCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          registrationId: 'reg-ada',
          questionId: 'q1',
        }),
      ],
    });
    expect(termsCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ registrationId: 'reg-ada' }),
    });
    expect(mocks.issueAndSendContactVerification).toHaveBeenCalledWith({
      registrationId: 'reg-ada',
    });
    expect(mocks.captureSponsorConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-1',
        attendeeEmail: 'ada@example.com',
      })
    );
    expect(mocks.captureCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ attendeeEmail: 'ada@example.com' })
    );
    expect(mocks.linkPublicRegistrationToCrmSafe).toHaveBeenCalledWith(
      expect.objectContaining({
        registrationId: 'reg-ada',
        email: 'ada@example.com',
      })
    );
    expect(JSON.stringify(mocks.captureSponsorConsent.mock.calls)).not.toContain(
      OTHER_PERSON
    );
    expect(JSON.stringify(mocks.linkPublicRegistrationToCrmSafe.mock.calls)).not.toContain(
      'reg-other'
    );
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });
});

describe('requestInvoiceRegistration allowlist', () => {
  it('returns registrationId and invoiceToken and does not attach another person billing email', async () => {
    const termsCreate = vi.fn(async () => ({ id: 'ta-inv' }));
    mocks.ticketTypeFindFirst.mockResolvedValue({
      price: 5000,
      billingEmail: OTHER_PERSON,
    });
    mocks.registrationFindUnique.mockResolvedValue({
      clerkUserId: 'anon_test',
      email: OTHER_PERSON,
      internalNote: SECRET,
    });
    mocks.ticketOrderCreate.mockImplementation(async () => ({
      id: 'order-1',
      billingEmail: OTHER_PERSON,
      purchaserEmail: 'someone-else@example.com',
      internalNote: SECRET,
      invoice: {
        accessToken: 'inv-token-1',
        billingEmail: OTHER_PERSON,
      },
    }));
    mocks.createRegistrationInInventoryTransaction.mockResolvedValue({
      id: 'reg-invoice-ada',
      email: 'ada@example.com',
      internalNote: SECRET,
      billingEmail: OTHER_PERSON,
      clerkUserId: 'anon_test',
    });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(async () => []),
          registration: { findFirst: vi.fn(async () => null) },
          registrationQuestion: { findMany: vi.fn(async () => []) },
          registrationAnswer: { createMany: vi.fn() },
          ticketOrder: {
            findUnique: mocks.ticketOrderFindUnique,
            create: mocks.ticketOrderCreate,
          },
          ...termsClient(),
          termsAcceptance: { create: termsCreate },
        })
    );

    const result = await requestInvoiceRegistration({
      eventId: 'evt-1',
      ticketTypeId: 'tt-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      requestKey: 'a'.repeat(20),
      billingCompany: 'Analytical Engines',
      billingContactName: 'Ada Lovelace',
      billingEmail: 'billing@example.com',
      billingAddress: '1 Analytical Way',
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['invoiceToken', 'registrationId']);
    expect(result.data).toEqual({
      registrationId: 'reg-invoice-ada',
      invoiceToken: 'inv-token-1',
    });
    expectNoLeak(result, [
      OTHER_PERSON,
      'someone-else@example.com',
      SECRET,
      'ada@example.com',
      'billing@example.com',
    ]);

    expect(mocks.ticketOrderCreate).toHaveBeenCalledTimes(1);
    const orderData = mocks.ticketOrderCreate.mock.calls[0][0].data;
    expect(orderData.billingEmail).toBe('billing@example.com');
    expect(orderData.purchaserEmail).toBe('ada@example.com');
    expect(JSON.stringify(orderData)).not.toContain(OTHER_PERSON);

    expect(mocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(1);
    const regData = mocks.createRegistrationInInventoryTransaction.mock.calls[0][1].data;
    expect(regData.email).toBe('ada@example.com');
    expect(regData.email).not.toBe('billing@example.com');
    expect(regData.ticketOrderId).toBe('order-1');
    expect(termsCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ registrationId: 'reg-invoice-ada' }),
    });
    expect(mocks.captureSponsorConsent).toHaveBeenCalledWith(
      expect.objectContaining({ attendeeEmail: 'ada@example.com' })
    );
    expect(JSON.stringify(mocks.captureSponsorConsent.mock.calls)).not.toContain(
      OTHER_PERSON
    );
    expect(JSON.stringify(mocks.captureSponsorConsent.mock.calls)).not.toContain(
      'billing@example.com'
    );
    expect(mocks.linkPublicRegistrationToCrmSafe).toHaveBeenCalledWith(
      expect.objectContaining({
        registrationId: 'reg-invoice-ada',
        email: 'ada@example.com',
      })
    );
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
  });
});

describe('createGroupOrder allowlist', () => {
  const groupInput = {
    requestKey: 'group-req-key-1',
    eventId: 'evt-1',
    eventSlug: 'test-event',
    ticketTypeId: 'tt-1',
    purchaserFirstName: 'Ada',
    purchaserLastName: 'Lovelace',
    purchaserEmail: 'ada@example.com',
    quantity: 2,
    paymentMethod: 'STRIPE' as const,
    claimExpiryDays: 14,
    termsAccepted: true,
    termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
  };

  it('replay returns only the caller access token', async () => {
    mocks.groupOrderFindUnique.mockResolvedValue({
      accessToken: 'replay-token',
      eventId: 'evt-1',
      purchaserEmail: OTHER_PERSON,
      internalNote: SECRET,
      id: 'go-other',
    });

    const result = await createGroupOrder(groupInput);

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['accessToken']);
    expect(result.data).toEqual({ accessToken: 'replay-token' });
    expectNoLeak(result, [OTHER_PERSON, SECRET, 'ada@example.com']);
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
    expect(mocks.groupSeatCreate).not.toHaveBeenCalled();
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
  });

  it('fresh order returns accessToken and invoiceToken and writes only that order', async () => {
    const termsCreateMany = vi.fn(
      async (args: { data: Array<{ registrationId: string }> }) => {
        void args;
        return { count: 2 };
      }
    );
    mocks.ticketTypeFindFirst.mockResolvedValue({
      price: 0,
      name: 'Team pass',
      purchaserEmail: OTHER_PERSON,
    });
    mocks.groupOrderCreate.mockResolvedValue({
      id: 'go-1',
      accessToken: 'group-access-1',
      purchaserEmail: 'ada@example.com',
      internalNote: SECRET,
      billingEmail: OTHER_PERSON,
    });
    let created = 0;
    mocks.createRegistrationInInventoryTransaction.mockImplementation(async () => {
      created += 1;
      return {
        id: `reg-group-${created}`,
        email: 'ada@example.com',
        internalNote: SECRET,
        otherRegistrationId: 'reg-other',
      };
    });
    mocks.groupSeatCreate.mockImplementation(async () => ({ id: `seat-${created}` }));
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          ...termsClient(),
          groupOrder: {
            create: mocks.groupOrderCreate,
            update: mocks.groupOrderUpdate,
          },
          groupSeat: { create: mocks.groupSeatCreate },
          ticketOrder: { create: mocks.ticketOrderCreate },
          termsAcceptance: { createMany: termsCreateMany },
        })
    );

    const result = await createGroupOrder(groupInput);

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['accessToken', 'invoiceToken']);
    expect(result.data).toEqual({
      accessToken: 'group-access-1',
      invoiceToken: undefined,
    });
    expectNoLeak(result, [SECRET, OTHER_PERSON, 'ada@example.com', 'reg-other']);

    expect(mocks.groupOrderCreate).toHaveBeenCalledTimes(1);
    const orderData = mocks.groupOrderCreate.mock.calls[0][0].data;
    expect(orderData.purchaserEmail).toBe('ada@example.com');
    expect(JSON.stringify(orderData)).not.toContain(OTHER_PERSON);
    expect(mocks.groupOrderUpdate).not.toHaveBeenCalled();
    expect(mocks.groupSeatCreate).toHaveBeenCalledTimes(2);
    for (const call of mocks.groupSeatCreate.mock.calls) {
      expect(call[0].data.groupOrderId).toBe('go-1');
      expect(call[0].data.groupOrderId).not.toBe('go-other');
    }
    expect(mocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(2);
    for (const call of mocks.createRegistrationInInventoryTransaction.mock.calls) {
      expect(call[1].data.email).toBe('ada@example.com');
      expect(call[1].data.eventId).toBe('evt-1');
      expect(String(call[1].data.clerkUserId)).toMatch(/^group_go-1_/);
      expect(String(call[1].data.clerkUserId)).not.toContain('go-other');
    }
    const termsCall = termsCreateMany.mock.calls[0];
    expect(termsCall).toBeDefined();
    const rows = termsCall![0].data;
    expect(rows.map((row) => row.registrationId)).toEqual([
      'reg-group-1',
      'reg-group-2',
    ]);
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
  });
});

describe('claimGroupSeat allowlist', () => {
  it('returns only confirmationToken and updates the claimed seat registration', async () => {
    const seat = {
      id: 'seat-caller',
      registrationId: 'reg-seat-caller',
      revokedAt: null,
      claimedAt: null,
      claimToken: 'claim-token',
      inviteEmail: null,
      email: OTHER_PERSON,
      internalNote: SECRET,
      otherSeatId: 'seat-other',
      registration: {
        id: 'reg-other',
        email: OTHER_PERSON,
        internalNote: SECRET,
      },
      groupOrder: {
        id: 'go-caller',
        eventId: 'evt-1',
        ticketTypeId: 'tt-1',
        status: 'ACTIVE',
        paymentStatus: 'PAID',
        claimExpiresAt: new Date(Date.now() + 86_400_000),
        purchaserEmail: 'buyer@example.com',
        otherRegistrationId: 'reg-other',
      },
    };
    mocks.groupSeatUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(async () => []),
          groupSeat: {
            findUnique: vi.fn(async () => seat),
            updateMany: mocks.groupSeatUpdateMany,
          },
          registrationQuestion: { findMany: vi.fn(async () => []) },
          registrationAnswer: { createMany: vi.fn() },
          registration: {
            updateMany: mocks.registrationUpdateMany,
            findFirst: mocks.registrationFindFirst,
          },
        })
    );

    const result = await claimGroupSeat('claim-token', {
      firstName: 'Grace',
      lastName: 'Hopper',
      email: ' Grace@Example.com ',
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['confirmationToken']);
    expect(result.data).toEqual({ confirmationToken: 'confirm-token-test' });
    expectNoLeak(result, [
      SECRET,
      OTHER_PERSON,
      'grace@example.com',
      'buyer@example.com',
      'reg-other',
      'group_claim_',
    ]);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'reg-seat-caller', status: 'GROUP_RESERVED' },
        data: expect.objectContaining({ email: 'grace@example.com' }),
      })
    );
    expect(mocks.registrationUpdateMany.mock.calls[0][0].where.id).not.toBe('reg-other');
    expect(mocks.groupSeatUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'seat-caller', claimedAt: null, revokedAt: null },
      })
    );
    expect(mocks.groupSeatUpdateMany.mock.calls[0][0].where.id).not.toBe('seat-other');
    expect(mocks.issueConfirmationToken).toHaveBeenCalledWith(
      'reg-seat-caller',
      'test-event'
    );
  });
});

describe('updateGroupSeat allowlist', () => {
  function callerOrder() {
    return {
      id: 'go-caller',
      accessToken: 'token-caller',
      claimExpiresAt: new Date(Date.now() + 86_400_000),
      status: 'ACTIVE',
      purchaserEmail: 'buyer@example.com',
      otherGroupOrderId: 'go-other',
      event: { slug: 'summit', name: 'Summit' },
      seats: [
        {
          id: 'seat-caller',
          claimedAt: null,
          revokedAt: null,
          claimToken: 'claim-caller',
          inviteEmail: null,
          registrationId: 'reg-caller',
          email: 'ada@example.com',
          internalNote: SECRET,
        },
        {
          id: 'seat-other',
          claimedAt: null,
          revokedAt: null,
          claimToken: 'claim-other',
          inviteEmail: OTHER_PERSON,
          registrationId: 'reg-other',
          email: OTHER_PERSON,
          internalNote: SECRET,
        },
      ],
    };
  }

  it('revoke returns success and updates only the caller seat', async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(callerOrder());
    mocks.groupSeatUpdateMany.mockResolvedValue({ count: 1 });

    const result = await updateGroupSeat('token-caller', 'seat-caller', 'revoke');

    expect(result).toEqual({ success: true });
    expect(sortedKeys(result)).toEqual(['success']);
    expectNoLeak(result, [SECRET, OTHER_PERSON, 'ada@example.com', 'buyer@example.com']);
    expect(mocks.groupSeatUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.groupSeatUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'seat-caller',
        groupOrderId: 'go-caller',
        claimedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.groupSeatUpdateMany.mock.calls[0][0].where.id).not.toBe('seat-other');
    expect(mocks.groupSeatUpdateMany.mock.calls[0][0].where.groupOrderId).not.toBe(
      'go-other'
    );
    expect(mocks.groupSeatUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('resend returns success and writes the invite on the caller seat only', async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(callerOrder());
    mocks.groupSeatUpdate.mockResolvedValue({});

    const result = await updateGroupSeat(
      'token-caller',
      'seat-caller',
      'resend',
      'colleague@example.com'
    );

    expect(result).toEqual({ success: true });
    expect(sortedKeys(result)).toEqual(['success']);
    expectNoLeak(result, [
      SECRET,
      OTHER_PERSON,
      'ada@example.com',
      'colleague@example.com',
    ]);
    expect(mocks.groupSeatUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.groupSeatUpdate).toHaveBeenCalledWith({
      where: { id: 'seat-caller' },
      data: { inviteEmail: 'colleague@example.com' },
    });
    expect(mocks.groupSeatUpdate.mock.calls[0][0].where.id).not.toBe('seat-other');
    expect(mocks.groupSeatUpdateMany).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'colleague@example.com' })
    );
    expect(mocks.sendEmail.mock.calls[0][0].to).not.toBe(OTHER_PERSON);
  });
});

describe('transfer allowlist', () => {
  const previousAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://tickets.example';
  });

  afterEach(() => {
    if (previousAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previousAppUrl;
  });

  function ownedRegistration(extra: Record<string, unknown> = {}) {
    return {
      id: 'reg-owned',
      email: 'ada@example.com',
      internalNote: SECRET,
      otherRegistrationId: 'reg-victim',
      status: 'CONFIRMED',
      checkInAt: null,
      transferCount: 0,
      transferTokenHash: 'old-hash',
      transferLinkSentAt: null,
      transferTokenExpiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
      qrCode: 'qr-old-secret',
      firstName: 'Ada',
      lastName: 'Lovelace',
      ticketTypeId: 'tt-1',
      event: {
        id: 'evt-1',
        name: 'Summit',
        slug: 'summit-2027',
        ticketTransfersEnabled: true,
        startDate: futureEventStart(),
        timezone: 'UTC',
      },
      ticketType: { name: 'GA' },
      ...extra,
    };
  }

  it('requestTicketTransferLink returns only the generic message and updates the owned registration', async () => {
    mocks.registrationFindFirst.mockResolvedValue(ownedRegistration({ clerkUserId: 'user_owner' }));
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const result = await requestTicketTransferLink({
      eventSlug: 'summit-2027',
      registrationId: 'reg-owned',
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['message']);
    expect(result.data).toEqual({
      message:
        'If this ticket is eligible, a transfer link will be sent to its current attendee email.',
    });
    expectNoLeak(result, [
      SECRET,
      'ada@example.com',
      'qr-old-secret',
      'reg-victim',
    ]);
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'reg-owned', event: { slug: 'summit-2027' } },
      })
    );
    expect(mocks.registrationUpdateMany).toHaveBeenCalledTimes(1);
    const write = mocks.registrationUpdateMany.mock.calls[0][0];
    expect(write.where.id).toBe('reg-owned');
    expect(write.where.email).toBe('ada@example.com');
    expect(write.where.id).not.toBe('reg-victim');
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
  });

  it('transferTicket returns completed and emailWarning and updates only the token registration', async () => {
    const token = 'a'.repeat(43);
    const tokenHash = hashTransferToken(token);
    const owned = ownedRegistration({ transferTokenHash: tokenHash, transferCount: 1 });
    mocks.auditLogFindFirst.mockResolvedValue(null);
    mocks.registrationFindFirst.mockImplementation(
      async (args: { where?: { transferTokenHash?: string; id?: string } }) => {
        if (args.where?.id === 'reg-victim') {
          throw new Error('looked up a different registration');
        }
        if (args.where?.transferTokenHash === tokenHash) return owned;
        return null;
      }
    );
    mocks.registrationUpdateMany.mockImplementation(
      async (args: { where: { id: string } }) => {
        if (args.where.id !== 'reg-owned') {
          throw new Error(`updated ${args.where.id}`);
        }
        return { count: 1 };
      }
    );
    mocks.auditLogCreate.mockResolvedValue({ id: 'audit-1' });
    // This allowlist fixture has no holder-owned child rows to clean up.
    const emptyChildTables = Object.fromEntries([
      'registrationAnswer', 'directoryProfile', 'sessionSignup', 'virtualRegistration',
      'sessionReview', 'eventReview', 'broadcastRecipient', 'pushSubscription',
      'directoryConnectToken', 'ceParticipantProfile', 'sessionAttendanceEvidence',
      'attendanceException', 'termsAcceptance', 'messageReport', 'messageBlock',
      'attendeeMessage', 'directoryConnection', 'groupSeat', 'sponsorCompTicket',
      'scholarshipApplication', 'mediaRegistration', 'invitee', 'crmContactLink',
      'crmNote', 'crmTask', 'crmTagAssignment', 'crmActivity', 'crmDeliverable',
      'crmContactCollision', 'supportCase', 'espSync', 'crmSync',
    ].map((model) => [model, {
      deleteMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 0 }),
    }]));
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          ...emptyChildTables,
          registration: {
            findFirst: mocks.registrationFindFirst,
            updateMany: mocks.registrationUpdateMany,
          },
          auditLog: { create: mocks.auditLogCreate },
        })
    );

    const result = await transferTicket({
      eventSlug: 'summit-2027',
      token,
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'new.person@example.com',
    });

    expect(result.error).toBeUndefined();
    expect(sortedKeys(result.data!)).toEqual(['completed', 'emailWarning']);
    expect(result.data).toEqual({ completed: true, emailWarning: undefined });
    expectNoLeak(result, [
      SECRET,
      'ada@example.com',
      'new.person@example.com',
      'qr-old-secret',
      'reg-victim',
    ]);

    expect(mocks.registrationUpdateMany).toHaveBeenCalledTimes(1);
    const write = mocks.registrationUpdateMany.mock.calls[0][0];
    expect(write.where.id).toBe('reg-owned');
    expect(write.where.transferTokenHash).toBe(tokenHash);
    expect(write.where.id).not.toBe('reg-victim');
    expect(String(write.data.qrCode)).toMatch(/^transfer_/);
    expect(JSON.stringify(result)).not.toContain(write.data.qrCode);
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ entityId: 'reg-owned' }),
      })
    );
    expect(mocks.auditLogCreate.mock.calls[0][0].data.entityId).not.toBe('reg-victim');

    const html = mocks.sendEmail.mock.calls.map((call) => String(call[0].html)).join('\n');
    const issued = html.match(/transfer\/([A-Za-z0-9_-]{43})/);
    expect(issued?.[1]).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain(issued![1]);
  });
});

describe('discount cap is enforced inside the inventory transaction (#410)', () => {
  const usableCode = {
    id: 'disc-1',
    code: 'SAVE25',
    eventId: 'evt-1',
    discountPercent: 10,
    discountAmount: null,
    maxUses: 1,
    expiresAt: null,
  };

  it('returns the usage-limit error when the in-transaction count is full', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue(usableCode);
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 5000 });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(async () => []),
          registration: {
            findFirst: vi.fn(async () => null),
            count: vi.fn(async () => 1),
          },
          registrationQuestion: { findMany: vi.fn(async () => []) },
          discountCode: { findFirst: mocks.discountCodeFindFirst },
          ...termsClient(),
        })
    );

    const result = await createRegistration({
      eventId: 'evt-1',
      ticketTypeId: 'tt-1',
      discountCodeId: 'disc-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    });

    expect(result).toEqual({
      error: 'This discount code has reached its usage limit',
    });
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
  });

  it('rejects an invoice before creating the order when the in-transaction cap is full', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 5000 });
    mocks.ticketOrderFindUnique.mockResolvedValue(null);
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          ticketOrder: { findUnique: mocks.ticketOrderFindUnique, create: mocks.ticketOrderCreate },
          registration: { count: vi.fn(async () => 2) },
          discountCode: { findFirst: mocks.discountCodeFindFirst },
        })
    );

    const result = await requestInvoiceRegistration({
      eventId: 'evt-1',
      ticketTypeId: 'tt-1',
      discountCodeId: 'disc-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      requestKey: 'b'.repeat(20),
      billingCompany: 'Analytical Engines',
      billingContactName: 'Ada Lovelace',
      billingEmail: 'billing@example.com',
      billingAddress: '1 Analytical Way',
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    });

    expect(result).toEqual({
      error: 'This discount code has reached its usage limit',
    });
    expect(mocks.ticketOrderCreate).not.toHaveBeenCalled();
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
  });

  it('rejects a group order for every seat before inserting the order', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'Team' });
    mocks.groupOrderFindUnique.mockResolvedValue(null);
    const groupOrderCreate = mocks.groupOrderCreate;
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          discountCode: { findFirst: mocks.discountCodeFindFirst },
          registration: { count: vi.fn(async () => 1) },
          groupOrder: { create: groupOrderCreate },
        })
    );

    const result = await createGroupOrder({
      requestKey: 'group-discount-cap',
      eventId: 'evt-1',
      eventSlug: 'test-event',
      ticketTypeId: 'tt-1',
      purchaserFirstName: 'Ada',
      purchaserLastName: 'Lovelace',
      purchaserEmail: 'ada@example.com',
      quantity: 2,
      discountCode: 'save25',
      paymentMethod: 'STRIPE',
      claimExpiryDays: 14,
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    });

    expect(result).toEqual({
      error: 'Discount code does not have enough uses remaining',
    });
    expect(groupOrderCreate).not.toHaveBeenCalled();
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
  });

  function groupCapInput(requestKey: string) {
    return {
      requestKey,
      eventId: 'evt-1',
      eventSlug: 'test-event',
      ticketTypeId: 'tt-1',
      purchaserFirstName: 'Ada',
      purchaserLastName: 'Lovelace',
      purchaserEmail: 'ada@example.com',
      quantity: 2,
      discountCode: 'save25',
      paymentMethod: 'STRIPE' as const,
      claimExpiryDays: 14,
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    };
  }

  it('returns the committed same-event order when a replay loses the in-transaction cap', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'Team' });
    mocks.groupOrderFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        accessToken: 'replay-token',
        eventId: 'evt-1',
        purchaserEmail: OTHER_PERSON,
        internalNote: SECRET,
      });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          discountCode: { findFirst: mocks.discountCodeFindFirst },
          registration: { count: vi.fn(async () => 1) },
          groupOrder: { create: mocks.groupOrderCreate },
        })
    );

    const result = await createGroupOrder(groupCapInput('group-replay-cap'));

    expect(result).toEqual({ data: { accessToken: 'replay-token' } });
    expectNoLeak(result, [OTHER_PERSON, SECRET, 'ada@example.com']);
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
    expect(mocks.createRegistrationInInventoryTransaction).not.toHaveBeenCalled();
  });

  it('returns the committed same-event order when a replay loses the advisory cap', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(2);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'Team' });
    mocks.groupOrderFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        accessToken: 'replay-token',
        eventId: 'evt-1',
        purchaserEmail: OTHER_PERSON,
        internalNote: SECRET,
      });

    const result = await createGroupOrder(groupCapInput('group-replay-advisory'));

    expect(result).toEqual({ data: { accessToken: 'replay-token' } });
    expectNoLeak(result, [OTHER_PERSON, SECRET, 'ada@example.com']);
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
  });

  it('keeps the usage-limit error when the cap is full and the request key has no order', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'Team' });
    mocks.groupOrderFindUnique.mockResolvedValue(null);
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          discountCode: { findFirst: mocks.discountCodeFindFirst },
          registration: { count: vi.fn(async () => 1) },
          groupOrder: { create: mocks.groupOrderCreate },
        })
    );

    const result = await createGroupOrder(groupCapInput('group-cap-full'));

    expect(result).toEqual({
      error: 'Discount code does not have enough uses remaining',
    });
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
  });

  it('does not return another event order when a replay loses the cap', async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...usableCode, maxUses: 2 });
    mocks.registrationCount.mockResolvedValue(0);
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0, name: 'Team' });
    mocks.groupOrderFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        accessToken: 'other-event-token',
        eventId: 'evt-other',
        purchaserEmail: OTHER_PERSON,
      });
    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          discountCode: { findFirst: mocks.discountCodeFindFirst },
          registration: { count: vi.fn(async () => 1) },
          groupOrder: { create: mocks.groupOrderCreate },
        })
    );

    const result = await createGroupOrder(groupCapInput('group-other-event'));

    expect(result).toEqual({
      error: 'Discount code does not have enough uses remaining',
    });
    expect(JSON.stringify(result)).not.toContain('other-event-token');
    expect(mocks.groupOrderCreate).not.toHaveBeenCalled();
  });
});
