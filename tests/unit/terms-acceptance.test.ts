/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #20 TermsAcceptance clickwrap — pure helpers + purchase-path gates.
 *
 * Failure paths matter: without the hard gate, registration must proceed;
 * with it, false/omitted termsAccepted rejects before any Registration or
 * TermsAcceptance write. Snapshot binding rejects stale form versions; the
 * catch only soft-falls for P2021/P1001/ECONNREFUSED.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertTermsAccepted,
  createManyTermsAcceptancesInTransaction,
  createTermsAcceptanceInTransaction,
  getTermsDocumentUpdatedAtForForm,
  resolveTermsSnapshot,
  TERMS_ACCEPTANCE_REQUIRED_ERROR,
  TERMS_TEMPLATE_VERSION_TOKEN,
  TERMS_UPDATED_WHILE_REGISTERING_ERROR,
  TermsDocumentStaleError,
} from '@/lib/terms-acceptance';
import {
  TERMS_OF_SERVICE_TEMPLATE_TEXT,
  TERMS_TEMPLATE_DOCUMENT_UPDATED_AT,
} from '@/lib/terms-template-content';

// ─── Pure gate + snapshot helpers ────────────────────────

describe('assertTermsAccepted', () => {
  it('accepts only the literal true', () => {
    expect(assertTermsAccepted(true)).toEqual({ ok: true });
  });

  it('rejects false (unchecked checkbox)', () => {
    expect(assertTermsAccepted(false)).toEqual({
      ok: false,
      error: TERMS_ACCEPTANCE_REQUIRED_ERROR,
    });
  });

  it('rejects omitted / undefined', () => {
    expect(assertTermsAccepted(undefined)).toEqual({
      ok: false,
      error: TERMS_ACCEPTANCE_REQUIRED_ERROR,
    });
  });

  it('rejects truthy non-booleans (string "true", 1)', () => {
    expect(assertTermsAccepted('true')).toEqual({
      ok: false,
      error: TERMS_ACCEPTANCE_REQUIRED_ERROR,
    });
    expect(assertTermsAccepted(1)).toEqual({
      ok: false,
      error: TERMS_ACCEPTANCE_REQUIRED_ERROR,
    });
  });
});

describe('resolveTermsSnapshot', () => {
  it('returns published OrganizationLegalDocument body when present', async () => {
    const updatedAt = new Date('2026-06-15T12:00:00.000Z');
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue({
          body: '# Custom Terms\n\nOrganizer counsel review.',
          isPublished: true,
          updatedAt,
        }),
      },
    };

    const snapshot = await resolveTermsSnapshot(db, updatedAt.toISOString());
    expect(snapshot.docType).toBe('TERMS');
    expect(snapshot.contentSnapshot).toBe(
      '# Custom Terms\n\nOrganizer counsel review.'
    );
    expect(snapshot.documentUpdatedAt).toEqual(updatedAt);
    // No {{REFUND_DEADLINE}} in this body, so nothing to bind.
    expect(snapshot.versionToken).toBe(updatedAt.toISOString());
  });

  it('resolves {{REFUND_DEADLINE}} from the featured event when snapshotting TERMS', async () => {
    const updatedAt = new Date('2026-06-15T12:00:00.000Z');
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'org-1',
          featuredEventId: 'evt-1',
        }),
      },
      event: {
        findUnique: vi.fn().mockResolvedValue({
          startDate: new Date('2026-03-27T13:00:00.000Z'),
          timezone: 'America/New_York',
        }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue({
          body: 'Transfers close on {{REFUND_DEADLINE}}.',
          isPublished: true,
          updatedAt,
        }),
      },
    };

    const snapshot = await resolveTermsSnapshot(
      db,
      `${updatedAt.toISOString()}|deadline=March 20, 2026`
    );
    expect(snapshot.contentSnapshot).toBe(
      'Transfers close on March 20, 2026.'
    );
    expect(db.event.findUnique).toHaveBeenCalled();
  });

  it('binds the resolved deadline into the version token, so moving the featured event invalidates an in-flight acceptance (#1129)', async () => {
    const updatedAt = new Date('2026-06-15T12:00:00.000Z');
    const dbFor = (startDate: string) => ({
      organization: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ id: 'org-1', featuredEventId: 'evt-1' }),
      },
      event: {
        findUnique: vi.fn().mockResolvedValue({
          startDate: new Date(startDate),
          timezone: 'America/New_York',
        }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue({
          body: 'Transfers close on {{REFUND_DEADLINE}}.',
          isPublished: true,
          updatedAt,
        }),
      },
    });

    const march = await resolveTermsSnapshot(
      dbFor('2026-03-27T13:00:00.000Z'),
      `${updatedAt.toISOString()}|deadline=March 20, 2026`
    );
    const april = await resolveTermsSnapshot(
      dbFor('2026-04-17T13:00:00.000Z'),
      `${updatedAt.toISOString()}|deadline=April 10, 2026`
    );

    expect(march.contentSnapshot).toBe('Transfers close on March 20, 2026.');
    expect(april.contentSnapshot).toBe('Transfers close on April 10, 2026.');

    // Same document, same updatedAt — versioning on updatedAt alone would make
    // these identical and let the April text be stored against a March consent.
    expect(march.versionToken).not.toBe(april.versionToken);

    // A buyer who saw "March 20" cannot have "April 10" stored under them.
    await expect(
      resolveTermsSnapshot(dbFor('2026-04-17T13:00:00.000Z'), march.versionToken)
    ).rejects.toThrow();
  });

  it('falls back to in-repo template when no org doc exists (non-empty)', async () => {
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    const snapshot = await resolveTermsSnapshot(
      db,
      TERMS_TEMPLATE_VERSION_TOKEN
    );
    expect(snapshot.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);
    expect(snapshot.contentSnapshot.trim().length).toBeGreaterThan(0);
    expect(snapshot.documentUpdatedAt).toEqual(
      TERMS_TEMPLATE_DOCUMENT_UPDATED_AT
    );
    expect(snapshot.versionToken).toBe(TERMS_TEMPLATE_VERSION_TOKEN);
  });

  it('falls back when org is missing', async () => {
    const db = {
      organization: { findFirst: vi.fn().mockResolvedValue(null) },
      organizationLegalDocument: {
        findUnique: vi.fn(),
      },
    };

    const snapshot = await resolveTermsSnapshot(
      db,
      TERMS_TEMPLATE_VERSION_TOKEN
    );
    expect(snapshot.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);
    expect(db.organizationLegalDocument.findUnique).not.toHaveBeenCalled();
  });

  it('falls back when org doc is unpublished or empty', async () => {
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      organizationLegalDocument: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            body: 'draft only',
            isPublished: false,
            updatedAt: new Date(),
          })
          .mockResolvedValueOnce({
            body: '   ',
            isPublished: true,
            updatedAt: new Date(),
          }),
      },
    };

    const unpublished = await resolveTermsSnapshot(
      db,
      TERMS_TEMPLATE_VERSION_TOKEN
    );
    expect(unpublished.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);

    const empty = await resolveTermsSnapshot(db, TERMS_TEMPLATE_VERSION_TOKEN);
    expect(empty.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);
  });

  it('does not throw when the legal-document table is missing (P2021)', async () => {
    const db = {
      organization: {
        findFirst: vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('missing'), { code: 'P2021' })
          ),
      },
      organizationLegalDocument: {
        findUnique: vi.fn(),
      },
    };

    const snapshot = await resolveTermsSnapshot(
      db,
      TERMS_TEMPLATE_VERSION_TOKEN
    );
    expect(snapshot.contentSnapshot.trim().length).toBeGreaterThan(0);
  });

  it('falls back for P1001 and ECONNREFUSED only among soft-degrade codes', async () => {
    for (const code of ['P1001', 'ECONNREFUSED'] as const) {
      const db = {
        organization: {
          findFirst: vi
            .fn()
            .mockRejectedValue(Object.assign(new Error(code), { code })),
        },
        organizationLegalDocument: { findUnique: vi.fn() },
      };
      const snapshot = await resolveTermsSnapshot(
        db,
        TERMS_TEMPLATE_VERSION_TOKEN
      );
      expect(snapshot.versionToken).toBe(TERMS_TEMPLATE_VERSION_TOKEN);
    }
  });

  it('rethrows unexpected DB errors (fail closed — no silent template swap)', async () => {
    const db = {
      organization: {
        findFirst: vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('permission denied'), { code: 'P1010' })
          ),
      },
      organizationLegalDocument: { findUnique: vi.fn() },
    };

    await expect(
      resolveTermsSnapshot(db, TERMS_TEMPLATE_VERSION_TOKEN)
    ).rejects.toThrow(/permission denied/);
  });

  it('rejects when submitted version token mismatches the live document', async () => {
    const updatedAt = new Date('2026-06-15T12:00:00.000Z');
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue({
          body: 'Current published terms',
          isPublished: true,
          updatedAt,
        }),
      },
    };

    await expect(
      resolveTermsSnapshot(db, '2020-01-01T00:00:00.000Z')
    ).rejects.toBeInstanceOf(TermsDocumentStaleError);

    await expect(
      resolveTermsSnapshot(db, TERMS_TEMPLATE_VERSION_TOKEN)
    ).rejects.toThrow(TERMS_UPDATED_WHILE_REGISTERING_ERROR);
  });
});

describe('getTermsDocumentUpdatedAtForForm', () => {
  it('returns "template" when no published TERMS doc exists', async () => {
    const db = {
      organization: { findFirst: vi.fn().mockResolvedValue(null) },
      organizationLegalDocument: { findUnique: vi.fn() },
    };
    await expect(getTermsDocumentUpdatedAtForForm(db)).resolves.toBe(
      TERMS_TEMPLATE_VERSION_TOKEN
    );
  });

  it('returns published updatedAt ISO when a published TERMS doc exists', async () => {
    const updatedAt = new Date('2026-05-01T08:30:00.000Z');
    const db = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      organizationLegalDocument: {
        findUnique: vi.fn().mockResolvedValue({
          body: 'Published body',
          isPublished: true,
          updatedAt,
        }),
      },
    };
    // The form field carries the version token. This body interpolates no
    // deadline, so the token stays the plain updatedAt — binding it here
    // would reject buyers over a value their terms never showed (#1129).
    await expect(getTermsDocumentUpdatedAtForForm(db)).resolves.toBe(
      updatedAt.toISOString()
    );
  });
});

describe('createTermsAcceptanceInTransaction', () => {
  it('writes a TermsAcceptance row with non-empty snapshot', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'ta-1' });
    const tx = {
      termsAcceptance: { create },
    } as never;

    await createTermsAcceptanceInTransaction(tx, {
      registrationId: 'reg-1',
      contentSnapshot: 'Accepted terms body',
      documentUpdatedAt: new Date('2026-07-26T00:00:00.000Z'),
      ip: '203.0.113.10',
      userAgent: 'TestAgent/1.0',
      stripeSessionId: null,
    });

    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data.registrationId).toBe('reg-1');
    expect(data.contentSnapshot).toBe('Accepted terms body');
    expect(data.docType).toBe('TERMS');
    expect(data.stripeSessionId).toBeNull();
    expect(data.ip).toBe('203.0.113.10');
    expect(data.userAgent).toBe('TestAgent/1.0');
  });

  it('rejects empty contentSnapshot (never store a blank legal record)', async () => {
    const create = vi.fn();
    const tx = { termsAcceptance: { create } } as never;

    await expect(
      createTermsAcceptanceInTransaction(tx, {
        registrationId: 'reg-1',
        contentSnapshot: '   ',
        documentUpdatedAt: new Date(),
      })
    ).rejects.toThrow(/non-empty/i);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('createManyTermsAcceptancesInTransaction', () => {
  it('issues one createMany for all seat rows', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 3 });
    const tx = { termsAcceptance: { createMany } } as never;
    const documentUpdatedAt = TERMS_TEMPLATE_DOCUMENT_UPDATED_AT;

    await createManyTermsAcceptancesInTransaction(tx, [
      {
        registrationId: 'reg-1',
        contentSnapshot: TERMS_OF_SERVICE_TEMPLATE_TEXT,
        documentUpdatedAt,
      },
      {
        registrationId: 'reg-2',
        contentSnapshot: TERMS_OF_SERVICE_TEMPLATE_TEXT,
        documentUpdatedAt,
      },
      {
        registrationId: 'reg-3',
        contentSnapshot: TERMS_OF_SERVICE_TEMPLATE_TEXT,
        documentUpdatedAt,
      },
    ]);

    expect(createMany).toHaveBeenCalledTimes(1);
    const data = createMany.mock.calls[0][0].data;
    expect(data).toHaveLength(3);
    expect(data.map((r: { registrationId: string }) => r.registrationId)).toEqual(
      ['reg-1', 'reg-2', 'reg-3']
    );
  });

  it('no-ops on empty input', async () => {
    const createMany = vi.fn();
    const tx = { termsAcceptance: { createMany } } as never;
    await createManyTermsAcceptancesInTransaction(tx, []);
    expect(createMany).not.toHaveBeenCalled();
  });
});

// ─── createRegistration integration (mocked inventory tx) ─

const actionMocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
  registrationCreate: vi.fn(),
  termsAcceptanceCreate: vi.fn(),
  organizationFindFirst: vi.fn(),
  organizationLegalDocumentFindUnique: vi.fn(),
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
  claimImported: vi.fn(),
  issueConfirmationToken: vi.fn(),
  registrationFindFirst: vi.fn(),
  scheduleRecovery: vi.fn(),
}));

vi.mock('@/lib/registrations/recovery-email', () => ({
  scheduleRegistrationRecoveryEmail: actionMocks.scheduleRecovery,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: actionMocks.assertNotBot,
}));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: actionMocks.assertNotDemoEvent,
}));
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
  badgeScanReferenceAtSubmit: vi.fn(),
  loadEventSponsorTierScope: vi.fn().mockResolvedValue('all'),
  resolveConsentSourceIp: actionMocks.resolveConsentSourceIp,
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/external-ticket', () => ({
  nativePaidCheckoutBlockedReason: vi.fn().mockReturnValue(null),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn(),
}));
vi.mock('@/lib/esp/webinar-registrant-dispatch', () => ({
  onRegistrationConfirmedForWebinarSync: vi.fn(),
}));
vi.mock('@/lib/registration-claim', () => ({
  claimImportedRegistrationsForCurrentUser: actionMocks.claimImported,
}));
vi.mock('@/lib/confirmation-token', () => ({
  issueConfirmationToken: actionMocks.issueConfirmationToken,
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
    event: { findUnique: actionMocks.eventFindUnique },
    ticketType: { findFirst: actionMocks.ticketTypeFindFirst },
    discountCode: { findFirst: vi.fn() },
    registration: {
      create: actionMocks.registrationCreate,
      findUnique: vi.fn(),
    },
    organization: { findFirst: actionMocks.organizationFindFirst },
    organizationLegalDocument: {
      findUnique: actionMocks.organizationLegalDocumentFindUnique,
    },
    termsAcceptance: { create: actionMocks.termsAcceptanceCreate },
  },
}));

vi.mock('../../src/app/(public)/events/[eventSlug]/register/inventory', () => ({
  createRegistrationInInventoryTransaction:
    actionMocks.createRegistrationInInventoryTransaction,
  occupyingInventoryWhere: vi.fn().mockReturnValue({}),
  runInventoryTransaction: actionMocks.runInventoryTransaction,
  TicketInventoryError: class TicketInventoryError extends Error {},
}));

import { createRegistration } from '../../src/app/(public)/events/[eventSlug]/register/actions';
import { badgeScanReferenceAtSubmit, captureSponsorConsentAfterRegistration } from '@/lib/sponsor-consent-server';
import { ALREADY_REGISTERED_MESSAGE } from '@/lib/registrations/existing';
import { validateRegistrationAnswers } from '@/lib/registration-questions';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

const BASE_INPUT = {
  eventId: 'evt-1',
  ticketTypeId: 'tt-1',
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  termsDocumentUpdatedAt: TERMS_TEMPLATE_VERSION_TOKEN,
};

describe('createRegistration termsAccepted gate (#20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actionMocks.assertNotBot.mockResolvedValue({ ok: true });
    actionMocks.assertNotDemoEvent.mockResolvedValue(undefined);
    actionMocks.eventFindUnique.mockResolvedValue({
      externalTicketUrl: null,
      name: 'Test Event',
      slug: 'test-event',
    });
    actionMocks.ticketTypeFindFirst.mockResolvedValue({ price: 0 });
    actionMocks.organizationFindFirst.mockResolvedValue(null);
    actionMocks.organizationLegalDocumentFindUnique.mockResolvedValue(null);
    actionMocks.resolveConsentSourceIp.mockResolvedValue('203.0.113.50');
    actionMocks.claimImported.mockResolvedValue(undefined);
    actionMocks.registrationFindFirst.mockResolvedValue(null);
    actionMocks.issueConfirmationToken.mockReturnValue('tok_test');
    actionMocks.termsAcceptanceCreate.mockResolvedValue({ id: 'ta-1' });

    // Simulate a real inventory transaction: run the callback with a tx
    // that records registration + termsAcceptance creates.
    actionMocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const registrations: Array<Record<string, unknown>> = [];
        const termsRows: Array<Record<string, unknown>> = [];
        const tx = {
          $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
          registration: { findFirst: actionMocks.registrationFindFirst },
          registrationQuestion: {
            findMany: vi.fn().mockResolvedValue([]),
          },
          registrationAnswer: {
            createMany: vi.fn(),
          },
          organization: {
            findFirst: actionMocks.organizationFindFirst,
          },
          organizationLegalDocument: {
            findUnique: actionMocks.organizationLegalDocumentFindUnique,
          },
          termsAcceptance: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
              termsRows.push(data);
              actionMocks.termsAcceptanceCreate(data);
              return { id: `ta-${termsRows.length}`, ...data };
            }),
          },
          // Expose for assertions in atomicity tests
          _registrations: registrations,
          _termsRows: termsRows,
        };
        actionMocks.createRegistrationInInventoryTransaction.mockImplementation(
          async () => {
            const reg = {
              id: `reg-${registrations.length + 1}`,
              eventId: BASE_INPUT.eventId,
              ticketTypeId: BASE_INPUT.ticketTypeId,
              firstName: BASE_INPUT.firstName,
              lastName: BASE_INPUT.lastName,
              email: BASE_INPUT.email,
              status: 'CONFIRMED',
              clerkUserId: 'anon_test',
              lastTouchUtmContent: null,
              firstTouchUtmContent: null,
            };
            registrations.push(reg);
            actionMocks.registrationCreate(reg);
            return reg;
          }
        );
        const result = await fn(tx);
        return result;
      }
    );
  });

  it('rejects termsAccepted: false with no Registration or TermsAcceptance write', async () => {
    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: false,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    expect(actionMocks.termsAcceptanceCreate).not.toHaveBeenCalled();
    expect(actionMocks.runInventoryTransaction).not.toHaveBeenCalled();
    // Gate is before ticket-type / pricing reads.
    expect(actionMocks.ticketTypeFindFirst).not.toHaveBeenCalled();
  });

  it('rejects when termsAccepted is omitted — same error, no writes', async () => {
    const result = await createRegistration({
      ...BASE_INPUT,
      // Simulate a client that never sent the field.
      termsAccepted: undefined as unknown as boolean,
    });

    expect(result).toEqual({ error: TERMS_ACCEPTANCE_REQUIRED_ERROR });
    expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    expect(actionMocks.termsAcceptanceCreate).not.toHaveBeenCalled();
    expect(actionMocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('succeeds when termsAccepted: true and writes TermsAcceptance with snapshot', async () => {
    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.data?.id).toMatch(/^reg-/);
    expect(actionMocks.registrationCreate).toHaveBeenCalledTimes(1);
    expect(actionMocks.termsAcceptanceCreate).toHaveBeenCalledTimes(1);

    const acceptance = actionMocks.termsAcceptanceCreate.mock.calls[0][0];
    expect(acceptance.contentSnapshot?.trim().length).toBeGreaterThan(0);
    expect(acceptance.docType).toBe('TERMS');
    expect(acceptance.registrationId).toMatch(/^reg-/);
    expect(acceptance.stripeSessionId).toBeNull();
    // acceptedAt is DB-default; create payload may omit it — documentUpdatedAt is set.
    expect(acceptance.documentUpdatedAt).toBeInstanceOf(Date);
  });

  it('dates consent capture from the submit, before the registration commits (#329 r4689212152)', async () => {
    // A lost badge-scan opt-out's retry is dated from submittedAt, so it must
    // come from before the registration exists: a transfer or privacy-page
    // choice after the commit then always counts as newer than the opt-out.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const submitted = new Date('2026-11-24T18:00:00.000Z');
      vi.setSystemTime(submitted);
      actionMocks.registrationCreate.mockImplementation(() => {
        vi.setSystemTime(new Date(Date.now() + 5_000));
      });

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true, badgeScanOptOut: true });

      expect(result.error).toBeUndefined();
      const capture = vi.mocked(captureSponsorConsentAfterRegistration);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls[0][0].submittedAt).toEqual(submitted);
      expect(capture.mock.calls[0][0].badgeScanOptOut).toBe(true);
    } finally {
      actionMocks.registrationCreate.mockReset();
      vi.useRealTimers();
    }
  });

  it('still captures consent when the event-name lookup after the commit fails (CodeRabbit review 6051129517)', async () => {
    const eventRow = await actionMocks.eventFindUnique();
    actionMocks.eventFindUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) => {
      // Only the consent wording lookup (name only) fails.
      if (args?.select && Object.keys(args.select).join() === 'name') throw new Error('connection reset');
      return eventRow;
    });

    const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true, badgeScanOptOut: true });

    expect(result.error).toBeUndefined();
    const capture = vi.mocked(captureSponsorConsentAfterRegistration);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][0]).toMatchObject({ eventName: 'this event', badgeScanOptOut: true });
  });

  it('reads the badge-scan reference before writing anything and passes it to capture (#329 r4690143370)', async () => {
    const reference = { badgeScan: new Date('2026-11-20T00:00:00.000Z'), sponsorSharing: null };
    vi.mocked(badgeScanReferenceAtSubmit).mockResolvedValue(reference);

    const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true, badgeScanOptOut: true });

    expect(result.error).toBeUndefined();
    expect(vi.mocked(badgeScanReferenceAtSubmit)).toHaveBeenCalledWith({
      eventId: BASE_INPUT.eventId,
      attendeeEmail: BASE_INPUT.email,
      badgeScanOptOut: true,
    });
    expect(vi.mocked(badgeScanReferenceAtSubmit).mock.invocationCallOrder[0]).toBeLessThan(
      actionMocks.registrationCreate.mock.invocationCallOrder[0]
    );
    expect(vi.mocked(captureSponsorConsentAfterRegistration).mock.calls[0][0].choicesBefore).toBe(reference);
  });

  it('takes the submit together with the reference read, right after the bot check (#329 r4690457882)', async () => {
    // The submit and the reference read are one point: nothing awaited between
    // them, so no choice can be saved after the submit yet before the read.
    // Both come after the bot check, so a bot takes no consent lock.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const submitted = new Date('2026-11-24T18:00:01.000Z');
      vi.setSystemTime(new Date('2026-11-24T18:00:00.000Z'));
      actionMocks.assertNotBot.mockImplementationOnce(async () => {
        vi.setSystemTime(submitted);
        return { ok: true };
      });
      vi.mocked(badgeScanReferenceAtSubmit).mockImplementationOnce(async () => {
        vi.setSystemTime(new Date(submitted.getTime() + 5_000));
        return undefined;
      });

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true, badgeScanOptOut: true });

      expect(result.error).toBeUndefined();
      expect(actionMocks.assertNotBot.mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(assertPublicActionRateLimit).mock.invocationCallOrder[0]
      );
      expect(vi.mocked(badgeScanReferenceAtSubmit).mock.invocationCallOrder[0]).toBeGreaterThan(
        actionMocks.assertNotBot.mock.invocationCallOrder[0]
      );
      expect(vi.mocked(captureSponsorConsentAfterRegistration).mock.calls[0][0].submittedAt).toEqual(submitted);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads no badge-scan reference for a submit the bot check refuses, even with an opt-out and a bad email', async () => {
    actionMocks.assertNotBot.mockResolvedValueOnce({ ok: false, error: 'Request blocked' });

    const result = await createRegistration({
      ...BASE_INPUT,
      email: 'not-an-email',
      termsAccepted: true,
      badgeScanOptOut: true,
    });

    expect(result.error).toBe('Request blocked');
    // The reference read is the only consent transaction before a write.
    expect(badgeScanReferenceAtSubmit).not.toHaveBeenCalled();
    expect(actionMocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(captureSponsorConsentAfterRegistration).not.toHaveBeenCalled();
  });

  it('offers the karma step only when the registrant resolved to an account', async () => {
    const anonymous = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
    });
    expect(anonymous.error).toBeUndefined();
    expect(anonymous.data?.confirmationToken).toBe('tok_test');
    // Anonymous registrants skip the /register/karma hop (it only redirects).
    expect(anonymous.data?.offerKarmaStep).toBe(false);

    vi.mocked(getCurrentUserOrTestIdentity).mockResolvedValueOnce({
      id: 'user_member',
      email: 'jane@example.com',
      verifiedEmails: ['jane@example.com'],
      firstName: 'Jane',
      lastName: 'Doe',
      imageUrl: null,
      role: 'attendee',
    });
    const member = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
    });
    expect(member.error).toBeUndefined();
    expect(member.data?.offerKarmaStep).toBe(true);
  });

  it('uses published org TERMS body when present (not template)', async () => {
    const orgUpdatedAt = new Date('2026-07-01T00:00:00.000Z');
    actionMocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    actionMocks.organizationLegalDocumentFindUnique.mockResolvedValue({
      body: 'Counsel-approved TERMS body for snapshot.',
      isPublished: true,
      updatedAt: orgUpdatedAt,
    });

    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
      termsDocumentUpdatedAt: orgUpdatedAt.toISOString(),
    });

    expect(result.error).toBeUndefined();
    const acceptance = actionMocks.termsAcceptanceCreate.mock.calls[0][0];
    expect(acceptance.contentSnapshot).toBe(
      'Counsel-approved TERMS body for snapshot.'
    );
    expect(acceptance.documentUpdatedAt).toEqual(orgUpdatedAt);
  });

  it('falls back to template snapshot when OrganizationLegalDocument is absent', async () => {
    actionMocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    actionMocks.organizationLegalDocumentFindUnique.mockResolvedValue(null);

    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
    });

    expect(result.error).toBeUndefined();
    const acceptance = actionMocks.termsAcceptanceCreate.mock.calls[0][0];
    expect(acceptance.contentSnapshot).toBe(TERMS_OF_SERVICE_TEMPLATE_TEXT);
    expect(acceptance.contentSnapshot.trim().length).toBeGreaterThan(0);
  });

  it('rejects stale termsDocumentUpdatedAt with re-prompt error and no writes', async () => {
    const orgUpdatedAt = new Date('2026-07-01T00:00:00.000Z');
    actionMocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    actionMocks.organizationLegalDocumentFindUnique.mockResolvedValue({
      body: 'Live published terms',
      isPublished: true,
      updatedAt: orgUpdatedAt,
    });

    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
      // Form loaded older revision (or template while published is live).
      termsDocumentUpdatedAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).toEqual({ error: TERMS_UPDATED_WHILE_REGISTERING_ERROR });
    expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    expect(actionMocks.termsAcceptanceCreate).not.toHaveBeenCalled();
  });

  it('atomicity: if TermsAcceptance create fails, the transaction rejects (no successful reg)', async () => {
    actionMocks.runInventoryTransaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          registrationQuestion: {
            findMany: vi.fn().mockResolvedValue([]),
          },
          registrationAnswer: { createMany: vi.fn() },
          organization: {
            findFirst: vi.fn().mockResolvedValue(null),
          },
          organizationLegalDocument: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
          termsAcceptance: {
            create: vi.fn().mockRejectedValue(new Error('terms write failed')),
          },
        };
        actionMocks.createRegistrationInInventoryTransaction.mockResolvedValue({
          id: 'reg-should-rollback',
          eventId: BASE_INPUT.eventId,
          ticketTypeId: BASE_INPUT.ticketTypeId,
          firstName: BASE_INPUT.firstName,
          lastName: BASE_INPUT.lastName,
          email: BASE_INPUT.email,
          status: 'CONFIRMED',
          clerkUserId: 'anon_test',
        });
        // Real runInventoryTransaction would roll back; we rethrow like Prisma.
        return fn(tx);
      }
    );

    const result = await createRegistration({
      ...BASE_INPUT,
      termsAccepted: true,
    });

    // createRegistration catches and returns a generic error — no data payload.
    expect(result.data).toBeUndefined();
    expect(result.error).toBeTruthy();
  });

  it('gate is load-bearing: without termsAccepted true the happy path cannot complete', async () => {
    // This would pass if the gate were deleted and registration still worked —
    // so we assert the inverse: false is rejected AND true is the only path
    // that invokes the inventory transaction.
    await createRegistration({ ...BASE_INPUT, termsAccepted: false });
    expect(actionMocks.runInventoryTransaction).not.toHaveBeenCalled();

    await createRegistration({ ...BASE_INPUT, termsAccepted: true });
    expect(actionMocks.runInventoryTransaction).toHaveBeenCalledTimes(1);
  });

  describe('duplicate registration guard (#2001)', () => {
    const jane = {
      id: 'user_member',
      email: 'jane@example.com',
      verifiedEmails: ['jane@example.com'],
      firstName: 'Jane',
      lastName: 'Doe',
      imageUrl: null,
      role: 'attendee',
    };
    const ALREADY_REGISTERED = { error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED' };

    /** Rows stored for this (event, email); the guard's status filter is applied to them. */
    let stored: Array<{ id: string; status: string }> = [];

    beforeEach(() => {
      stored = [];
      actionMocks.registrationFindFirst.mockImplementation(
        async ({ where }: { where: { status: { in: string[] } } }) => {
          const hit = stored.find((candidate) => where.status.in.includes(candidate.status));
          return hit ? { ...hit, clerkUserId: null } : null;
        }
      );
    });

    it('anonymous duplicate: explicit message and code, recovery email, no second registration', async () => {
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];

      const result = await createRegistration({
        ...BASE_INPUT,
        email: '  JANE@Example.COM ',
        termsAccepted: true,
      });

      expect(result).toEqual(ALREADY_REGISTERED);
      expect(ALREADY_REGISTERED_MESSAGE).toBe(
        "You're already registered for this event with this email. We've sent your ticket details to that address."
      );
      expect(actionMocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(actionMocks.registrationFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ eventId: 'evt-1', id: { in: ['email-match'] } }),
        })
      );
      expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
      expect(actionMocks.termsAcceptanceCreate).not.toHaveBeenCalled();
      expect(actionMocks.claimImported).not.toHaveBeenCalled();
    });

    it('signed in with a different email: explicit message and recovery email, but no claim', async () => {
      vi.mocked(getCurrentUserOrTestIdentity).mockResolvedValueOnce({
        ...jane,
        email: 'other@example.com',
        verifiedEmails: ['other@example.com'],
      });
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true });

      expect(result).toEqual(ALREADY_REGISTERED);
      expect(actionMocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(actionMocks.claimImported).not.toHaveBeenCalled();
    });

    it('verified owner: explicit message, recovery email, and the existing claim', async () => {
      vi.mocked(getCurrentUserOrTestIdentity).mockResolvedValueOnce(jane);
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];

      const result = await createRegistration({ ...BASE_INPUT, email: 'Jane@Example.com', termsAccepted: true });

      expect(result).toEqual(ALREADY_REGISTERED);
      expect(actionMocks.claimImported).toHaveBeenCalledTimes(1);
      expect(actionMocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    });

    const ada = {
      ...jane,
      id: 'user_ada',
      email: 'ada@personal.example',
      verifiedEmails: ['ada@personal.example', 'ada@work.example'],
      firstName: 'Ada',
      lastName: 'Lovelace',
    };

    it('verified secondary email: explicit message, recovery email, and the existing claim', async () => {
      vi.mocked(getCurrentUserOrTestIdentity).mockResolvedValueOnce(ada);
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];

      const result = await createRegistration({ ...BASE_INPUT, email: 'ada@work.example', termsAccepted: true });

      expect(result).toEqual(ALREADY_REGISTERED);
      expect(actionMocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(actionMocks.claimImported).toHaveBeenCalledTimes(1);
      expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    });

    it('address not in verifiedEmails: explicit message and recovery email, but no claim', async () => {
      vi.mocked(getCurrentUserOrTestIdentity).mockResolvedValueOnce(ada);
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];

      const result = await createRegistration({ ...BASE_INPUT, email: 'ada@unverified.example', termsAccepted: true });

      expect(result).toEqual(ALREADY_REGISTERED);
      expect(actionMocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
      expect(actionMocks.claimImported).not.toHaveBeenCalled();
    });

    it('checked-in and disputed registrations block like confirmed ones', async () => {
      for (const status of ['CHECKED_IN', 'DISPUTED']) {
        stored = [{ id: `reg-${status}`, status }];
        await expect(createRegistration({ ...BASE_INPUT, termsAccepted: true })).resolves.toEqual(ALREADY_REGISTERED);
        expect(actionMocks.scheduleRecovery).toHaveBeenLastCalledWith(`reg-${status}`);
      }
      expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    });

    it('no active duplicate: registers normally and sends nothing', async () => {
      stored = [{ id: 'reg-cancelled', status: 'CANCELLED' }];

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true });

      expect(result.error).toBeUndefined();
      expect(actionMocks.registrationCreate).toHaveBeenCalledTimes(1);
      expect(actionMocks.scheduleRecovery).not.toHaveBeenCalled();
    });

    it('cancelled paid checkout: returning to the form registers again and reaches checkout', async () => {
      actionMocks.ticketTypeFindFirst.mockResolvedValue({ price: 5000 });

      // 1. Paid ticket: a PENDING registration is created and the client goes to Stripe.
      const first = await createRegistration({ ...BASE_INPUT, termsAccepted: true });
      expect(first.error).toBeUndefined();
      expect(actionMocks.createRegistrationInInventoryTransaction.mock.calls[0][1].data.status).toBe('PENDING');
      // 2. They cancel in Stripe. The hold stays PENDING (still live) and they land back on the form.
      stored = [{ id: first.data!.id, status: 'PENDING' }];

      // 3. They submit again: no duplicate error, a new PENDING registration whose
      //    id register-client sends to /api/checkout.
      const retry = await createRegistration({ ...BASE_INPUT, termsAccepted: true });
      expect(retry.code).toBeUndefined();
      expect(retry.error).toBeUndefined();
      expect(retry.data?.id).toMatch(/^reg-/);
      expect(actionMocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(2);
      expect(actionMocks.createRegistrationInInventoryTransaction.mock.calls[1][1].data.status).toBe('PENDING');
      expect(actionMocks.scheduleRecovery).not.toHaveBeenCalled();

      // 4. Once a checkout is paid (CONFIRMED), the next attempt is a duplicate.
      stored = [{ id: first.data!.id, status: 'CONFIRMED' }];
      await expect(createRegistration({ ...BASE_INPUT, termsAccepted: true })).resolves.toEqual(ALREADY_REGISTERED);
      expect(actionMocks.createRegistrationInInventoryTransaction).toHaveBeenCalledTimes(2);
    });

    it('a missing required answer gets the validation error even when the email is registered', async () => {
      stored = [{ id: 'reg-existing', status: 'CONFIRMED' }];
      vi.mocked(validateRegistrationAnswers).mockReturnValueOnce({
        ok: false,
        error: 'Answer "Company" to continue.',
      } as never);

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true });

      expect(result).toEqual({ error: 'Answer "Company" to continue.' });
      expect(actionMocks.registrationFindFirst).not.toHaveBeenCalled();
      expect(actionMocks.scheduleRecovery).not.toHaveBeenCalled();
      expect(actionMocks.registrationCreate).not.toHaveBeenCalled();
    });

    it('no duplicate but registration fails for another reason: other error, nothing sent', async () => {
      actionMocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
      actionMocks.organizationLegalDocumentFindUnique.mockResolvedValue({
        body: 'Live terms',
        isPublished: true,
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
      });

      const result = await createRegistration({ ...BASE_INPUT, termsAccepted: true });

      expect(result.error).toBeTruthy();
      expect(result.error).not.toBe(ALREADY_REGISTERED_MESSAGE);
      expect(actionMocks.scheduleRecovery).not.toHaveBeenCalled();
    });
  });
});
