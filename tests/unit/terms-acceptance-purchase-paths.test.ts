/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #20 TermsAcceptance — requestInvoiceRegistration + createGroupOrder gates.
 *
 * Companion to terms-acceptance.test.ts (createRegistration). These paths
 * share the clickwrap gate, version-binding, and atomic snapshot write.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TERMS_ACCEPTANCE_REQUIRED_ERROR,
  TERMS_TEMPLATE_VERSION_TOKEN,
  TERMS_UPDATED_WHILE_REGISTERING_ERROR,
} from '@/lib/terms-acceptance';
import { TERMS_OF_SERVICE_TEMPLATE_TEXT } from '@/lib/terms-template-content';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
  discountCodeFindFirst: vi.fn(),
  ticketOrderFindUnique: vi.fn(),
  groupOrderFindUnique: vi.fn(),
  registrationFindUnique: vi.fn(),
  organizationFindFirst: vi.fn(),
  organizationLegalDocumentFindUnique: vi.fn(),
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
  registrationCreate: vi.fn(),
  termsAcceptanceCreate: vi.fn(),
  termsAcceptanceCreateMany: vi.fn(),
  groupOrderCreate: vi.fn(),
  groupSeatCreate: vi.fn(),
  ticketOrderCreate: vi.fn(),
  txRegistrationFindFirst: vi.fn(),
  txTicketOrderFindUnique: vi.fn(),
  scheduleRecovery: vi.fn(),
}));

vi.mock('@/lib/registrations/recovery-email', () => ({
  scheduleRegistrationRecoveryEmail: mocks.scheduleRecovery,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
  };
});
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/person-avatar', () => ({
  snapshotRegistrationIdentity: vi.fn().mockReturnValue({
    clerkUserId: 'anon_test',
    avatarUrl: null,
  }),
}));
vi.mock('@/lib/registration-contact', () => ({
  parseRegistrationSmsPreferences: vi.fn().mockReturnValue({
    ok: true,
    value: {
      phone: null,
      smsConsent: false,
      smsConsentAt: null,
      smsConsentSource: null,
    },
  }),
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
}));
vi.mock('@/lib/registration-answer-encryption', () => ({
  toRegistrationAnswerCreateRows: vi.fn().mockReturnValue([]),
}));
vi.mock('@/lib/marketing-attribution-server', () => ({
  registrationAttributionData: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/sponsor-consent-server', () => ({
  captureSponsorConsentAfterRegistration: vi.fn(),
  badgeScanReferenceAtSubmit: vi.fn(),
  loadEventSponsorTierScope: vi.fn().mockResolvedValue('all'),
  resolveConsentSourceIp: mocks.resolveConsentSourceIp,
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/external-ticket', () => ({
  nativePaidCheckoutBlockedReason: vi.fn().mockReturnValue(null),
}));
vi.mock('@/lib/access-token', () => ({
  generateAccessToken: vi.fn().mockReturnValue('access-token-test'),
}));
vi.mock('@/lib/group-registration', () => ({
  groupUnitPrice: vi.fn(
    (price: number) => price
  ),
  validateGroupOrderSize: vi.fn().mockReturnValue(null),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({
    get: (name: string) =>
      name.toLowerCase() === 'user-agent' ? 'VitestAgent/1.0' : null,
  }),
}));
vi.mock('nanoid', () => ({ nanoid: vi.fn().mockReturnValue('mock-nanoid') }));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findFirst: mocks.ticketTypeFindFirst },
    discountCode: { findFirst: mocks.discountCodeFindFirst },
    ticketOrder: { findUnique: mocks.ticketOrderFindUnique },
    groupOrder: { findUnique: mocks.groupOrderFindUnique },
    registration: { findUnique: mocks.registrationFindUnique },
    organization: { findFirst: mocks.organizationFindFirst },
    organizationLegalDocument: {
      findUnique: mocks.organizationLegalDocumentFindUnique,
    },
    termsAcceptance: {
      create: mocks.termsAcceptanceCreate,
      createMany: mocks.termsAcceptanceCreateMany,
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

import { requestInvoiceRegistration } from '../../src/app/(public)/events/[eventSlug]/register/actions';
import { badgeScanReferenceAtSubmit, captureSponsorConsentAfterRegistration } from '@/lib/sponsor-consent-server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { snapshotRegistrationIdentity } from '@/lib/person-avatar';
import { createGroupOrder } from '../../src/app/(public)/events/[eventSlug]/register/group/actions';
import { ALREADY_REGISTERED_MESSAGE } from '@/lib/registrations/existing';

const INVOICE_INPUT = {
  eventId: 'evt-1',
  ticketTypeId: 'tt-1',
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  requestKey: 'a'.repeat(20),
  billingCompany: 'Acme Corp',
  billingContactName: 'Jane Doe',
  billingEmail: 'billing@example.com',
  billingAddress: '123 Main St',
  termsAccepted: true as boolean,
  termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
};

const GROUP_INPUT = {
  requestKey: 'group-req-key-1',
  eventId: 'evt-1',
  eventSlug: 'test-event',
  ticketTypeId: 'tt-1',
  purchaserFirstName: 'Ada',
  purchaserLastName: 'Lovelace',
  purchaserEmail: 'ada@example.com',
  quantity: 3,
  paymentMethod: 'STRIPE' as const,
  claimExpiryDays: 14,
  termsAccepted: true as boolean,
  termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
};

describe('requestInvoiceRegistration termsAccepted gate (#20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({
      externalTicketUrl: null,
      name: 'Test Event',
    });
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 5000 });
    mocks.discountCodeFindFirst.mockResolvedValue(null);
    mocks.ticketOrderFindUnique.mockResolvedValue(null);
    mocks.organizationFindFirst.mockResolvedValue(null);
    mocks.organizationLegalDocumentFindUnique.mockResolvedValue(null);
    mocks.resolveConsentSourceIp.mockResolvedValue('203.0.113.50');
    mocks.termsAcceptanceCreate.mockResolvedValue({ id: 'ta-1' });

    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const termsRows: Array<Record<string, unknown>> = [];
        const tx = {
          $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
          registration: { findFirst: mocks.txRegistrationFindFirst },
          ticketOrder: {
            findUnique: mocks.txTicketOrderFindUnique,
            create: vi.fn().mockResolvedValue({
              id: 'order-1',
              invoice: { accessToken: 'inv-token-1' },
            }),
          },
          registrationQuestion: {
            findMany: vi.fn().mockResolvedValue([]),
          },
          registrationAnswer: { createMany: vi.fn() },
          organization: { findFirst: mocks.organizationFindFirst },
          organizationLegalDocument: {
            findUnique: mocks.organizationLegalDocumentFindUnique,
          },
          termsAcceptance: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
              termsRows.push(data);
              mocks.termsAcceptanceCreate(data);
              return { id: `ta-${termsRows.length}`, ...data };
            }),
          },
        };
        mocks.createRegistrationInInventoryTransaction.mockImplementation(
          async () => {
            const reg = {
              id: 'reg-invoice-1',
              clerkUserId: 'anon_test',
            };
            mocks.registrationCreate(reg);
            return reg;
          }
        );
        return fn(tx);
      }
    );
  });

  it('rejects termsAccepted: false with no Registration or TermsAcceptance write', async () => {
    const result = await requestInvoiceRegistration({
      ...INVOICE_INPUT,
      termsAccepted: false,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreate).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('rejects when termsAccepted is omitted — same error, no writes', async () => {
    const result = await requestInvoiceRegistration({
      ...INVOICE_INPUT,
      termsAccepted: undefined as unknown as boolean,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreate).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('rejects stale termsDocumentUpdatedAt with re-prompt error and no writes', async () => {
    const liveUpdatedAt = new Date('2026-08-01T00:00:00.000Z');
    mocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.organizationLegalDocumentFindUnique.mockResolvedValue({
      body: 'Live published invoice terms',
      isPublished: true,
      updatedAt: liveUpdatedAt,
    });

    const result = await requestInvoiceRegistration({
      ...INVOICE_INPUT,
      termsAccepted: true,
      termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
    });

    expect(result).toEqual({ error: TERMS_UPDATED_WHILE_REGISTERING_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreate).not.toHaveBeenCalled();
  });

  describe('duplicate guard and idempotent retries (#2001)', () => {
    const existingRow = { id: 'reg-existing', clerkUserId: null, status: 'CONFIRMED' };
    const committedOrderA = {
      eventId: 'evt-1',
      invoice: { accessToken: 'inv-token-A' },
      registrations: [{ id: 'reg-A' }],
    };

    it("replays A's committed order when B's transaction sees it by requestKey", async () => {
      mocks.txTicketOrderFindUnique.mockResolvedValueOnce(committedOrderA);

      const result = await requestInvoiceRegistration(INVOICE_INPUT);

      expect(result).toEqual({ data: { registrationId: 'reg-A', invoiceToken: 'inv-token-A' } });
      expect(mocks.txRegistrationFindFirst).not.toHaveBeenCalled();
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
      expect(mocks.scheduleRecovery).not.toHaveBeenCalled();
    });

    it("returns A's order, not ALREADY_REGISTERED, when B's guard sees A's registration", async () => {
      mocks.txRegistrationFindFirst.mockResolvedValueOnce(existingRow);
      mocks.ticketOrderFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(committedOrderA);

      const result = await requestInvoiceRegistration(INVOICE_INPUT);

      expect(result).toEqual({ data: { registrationId: 'reg-A', invoiceToken: 'inv-token-A' } });
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
      expect(mocks.scheduleRecovery).not.toHaveBeenCalled();
    });

    function storedRegistration(status: string) {
      mocks.txRegistrationFindFirst.mockImplementation(
        async ({ where }: { where: { status: { in: string[] } } }) =>
          where.status.in.includes(status) ? { id: 'reg-existing', clerkUserId: null, status } : null
      );
    }

    afterEach(() => {
      mocks.txRegistrationFindFirst.mockReset();
    });

    it('anonymous duplicate with no order for this requestKey: explicit message, code, recovery email', async () => {
      mocks.txRegistrationFindFirst.mockResolvedValueOnce(existingRow);

      const result = await requestInvoiceRegistration(INVOICE_INPUT);

      expect(result).toEqual({ error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED' });
      expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
    });

    it('an unpaid PENDING registration for the email does not block a new invoice request', async () => {
      storedRegistration('PENDING');

      const result = await requestInvoiceRegistration(INVOICE_INPUT);

      expect(result).toEqual({ data: { registrationId: 'reg-invoice-1', invoiceToken: 'inv-token-1' } });
      expect(mocks.txRegistrationFindFirst).toHaveBeenCalledTimes(1);
      expect(mocks.registrationCreate).toHaveBeenCalledTimes(1);
      expect(mocks.scheduleRecovery).not.toHaveBeenCalled();
    });

    it('dates consent capture from the submit, before the registration commits (#329 r4689212152)', async () => {
      storedRegistration('PENDING');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const submitted = new Date('2026-11-24T18:00:00.000Z');
        vi.setSystemTime(submitted);
        mocks.registrationCreate.mockImplementation(() => {
          vi.setSystemTime(new Date(Date.now() + 5_000));
        });

        const result = await requestInvoiceRegistration(INVOICE_INPUT);

        expect(result.data?.registrationId).toBe('reg-invoice-1');
        const capture = vi.mocked(captureSponsorConsentAfterRegistration);
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0][0].submittedAt).toEqual(submitted);
      } finally {
        mocks.registrationCreate.mockReset();
        vi.useRealTimers();
      }
    });

    it('captures consent with the account the insert wrote, not a lookup after the commit (#329 r4697804083)', async () => {
      storedRegistration('PENDING');
      vi.mocked(snapshotRegistrationIdentity).mockReturnValueOnce({ clerkUserId: 'user_ada', avatarUrl: null });
      // A read of the new registration after the commit would fail.
      mocks.registrationFindUnique.mockRejectedValue(new Error('connection reset'));
      try {
        const result = await requestInvoiceRegistration({ ...INVOICE_INPUT, sponsorDataSharingConsent: true });

        expect(result.data?.registrationId).toBe('reg-invoice-1');
        const capture = vi.mocked(captureSponsorConsentAfterRegistration);
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0][0]).toMatchObject({ clerkUserId: 'user_ada', sponsorDataSharingConsent: true });
      } finally {
        mocks.registrationFindUnique.mockReset();
      }
    });

    it('takes the submit together with the reference read, right after the bot check (#329 r4690457882)', async () => {
      storedRegistration('PENDING');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const submitted = new Date('2026-11-24T18:00:01.000Z');
        vi.setSystemTime(new Date('2026-11-24T18:00:00.000Z'));
        mocks.assertNotBot.mockImplementationOnce(async () => {
          vi.setSystemTime(submitted);
          return { ok: true };
        });
        vi.mocked(badgeScanReferenceAtSubmit).mockImplementationOnce(async () => {
          vi.setSystemTime(new Date(submitted.getTime() + 5_000));
          return undefined;
        });

        const result = await requestInvoiceRegistration({ ...INVOICE_INPUT, badgeScanOptOut: true });

        expect(result.data?.registrationId).toBe('reg-invoice-1');
        const bot = mocks.assertNotBot.mock.invocationCallOrder.at(-1)!;
        expect(bot).toBeGreaterThan(vi.mocked(assertPublicActionRateLimit).mock.invocationCallOrder.at(-1)!);
        expect(vi.mocked(badgeScanReferenceAtSubmit).mock.invocationCallOrder.at(-1)!).toBeGreaterThan(bot);
        expect(vi.mocked(captureSponsorConsentAfterRegistration).mock.calls.at(-1)![0].submittedAt).toEqual(submitted);
      } finally {
        vi.useRealTimers();
      }
    });

    it('reads no badge-scan reference for a submit the bot check refuses, even with an opt-out and a bad email', async () => {
      mocks.assertNotBot.mockResolvedValueOnce({ ok: false, error: 'Request blocked' });

      const result = await requestInvoiceRegistration({
        ...INVOICE_INPUT,
        email: 'not-an-email',
        badgeScanOptOut: true,
      });

      expect(result.error).toBe('Request blocked');
      expect(badgeScanReferenceAtSubmit).not.toHaveBeenCalled();
      expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
      expect(captureSponsorConsentAfterRegistration).not.toHaveBeenCalled();
    });

    it('a CONFIRMED registration for the email still blocks the invoice request', async () => {
      storedRegistration('CONFIRMED');

      const result = await requestInvoiceRegistration(INVOICE_INPUT);

      expect(result).toEqual({ error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED' });
      expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
    });
  });
});

describe('createGroupOrder termsAccepted gate (#20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue({ externalTicketUrl: null });
    mocks.groupOrderFindUnique.mockResolvedValue(null);
    mocks.ticketTypeFindFirst.mockResolvedValue({
      price: 0,
      name: 'Team pass',
    });
    mocks.discountCodeFindFirst.mockResolvedValue(null);
    mocks.organizationFindFirst.mockResolvedValue(null);
    mocks.organizationLegalDocumentFindUnique.mockResolvedValue(null);
    mocks.resolveConsentSourceIp.mockResolvedValue('203.0.113.50');
    mocks.termsAcceptanceCreateMany.mockResolvedValue({ count: 3 });

    mocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const termsRows: Array<Record<string, unknown>> = [];
        const registrations: Array<{ id: string }> = [];
        let seatCount = 0;
        const tx = {
          groupOrder: {
            create: vi.fn().mockResolvedValue({
              id: 'go-1',
              accessToken: 'group-access-1',
            }),
            update: vi.fn(),
          },
          groupSeat: {
            create: vi.fn(async () => {
              seatCount += 1;
              mocks.groupSeatCreate();
              return { id: `seat-${seatCount}` };
            }),
          },
          ticketOrder: { create: vi.fn() },
          organization: { findFirst: mocks.organizationFindFirst },
          organizationLegalDocument: {
            findUnique: mocks.organizationLegalDocumentFindUnique,
          },
          termsAcceptance: {
            createMany: vi.fn(
              async ({ data }: { data: Array<Record<string, unknown>> }) => {
                for (const row of data) {
                  termsRows.push(row);
                }
                mocks.termsAcceptanceCreateMany(data);
                return { count: data.length };
              }
            ),
          },
          _termsRows: termsRows,
          _registrations: registrations,
        };
        mocks.createRegistrationInInventoryTransaction.mockImplementation(
          async () => {
            const reg = {
              id: `reg-group-${registrations.length + 1}`,
            };
            registrations.push(reg);
            mocks.registrationCreate(reg);
            return reg;
          }
        );
        return fn(tx);
      }
    );
  });

  it('rejects termsAccepted: false with no Registration or TermsAcceptance write', async () => {
    const result = await createGroupOrder({
      ...GROUP_INPUT,
      termsAccepted: false,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreateMany).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('rejects when termsAccepted is omitted — same error, no writes', async () => {
    const result = await createGroupOrder({
      ...GROUP_INPUT,
      termsAccepted: undefined as unknown as boolean,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreateMany).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('refuses a demoMode paid group order before inventory or Stripe (#1425)', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    mocks.assertNotDemoEvent.mockRejectedValueOnce(new DemoModeMutationError());
    mocks.ticketTypeFindFirst.mockResolvedValue({
      price: 19900,
      name: 'Demo GA',
    });

    // #1666: a Server Action can't carry a custom HTTP status for a thrown
    // error, so the guard rejection now returns the normal result shape
    // instead of propagating as an uncaught throw.
    const result = await createGroupOrder({
      ...GROUP_INPUT,
      paymentMethod: 'STRIPE',
      termsAccepted: true,
      quantity: 5,
    });
    expect(result.error).toMatch(/Demo Mode/i);

    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith('evt-1');
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(mocks.groupOrderFindUnique).not.toHaveBeenCalled();
  });

  it('happy path: one acceptance row per seat via a single createMany', async () => {
    const result = await createGroupOrder({
      ...GROUP_INPUT,
      termsAccepted: true,
      quantity: 3,
    });

    expect(result).toEqual({
      data: { accessToken: 'group-access-1', invoiceToken: undefined },
    });
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith('evt-1');
    expect(mocks.registrationCreate).toHaveBeenCalledTimes(3);
    expect(mocks.groupSeatCreate).toHaveBeenCalledTimes(3);
    expect(mocks.termsAcceptanceCreateMany).toHaveBeenCalledTimes(1);

    const rows = mocks.termsAcceptanceCreateMany.mock.calls[0][0] as Array<{
      registrationId: string;
      contentSnapshot: string;
      docType: string;
    }>;
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.registrationId)).toEqual([
      'reg-group-1',
      'reg-group-2',
      'reg-group-3',
    ]);
    for (const row of rows) {
      expect(row.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);
      expect(row.docType).toBe('TERMS');
    }
  });

  it('rejects stale termsDocumentUpdatedAt with re-prompt error and no writes', async () => {
    const liveUpdatedAt = new Date('2026-08-01T00:00:00.000Z');
    mocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.organizationLegalDocumentFindUnique.mockResolvedValue({
      body: 'Live published group terms',
      isPublished: true,
      updatedAt: liveUpdatedAt,
    });

    const result = await createGroupOrder({
      ...GROUP_INPUT,
      termsAccepted: true,
      termsDocumentUpdatedAt: '2025-01-01T00:00:00.000Z',
    });

    expect(result).toEqual({ error: TERMS_UPDATED_WHILE_REGISTERING_ERROR });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreateMany).not.toHaveBeenCalled();
  });
});
