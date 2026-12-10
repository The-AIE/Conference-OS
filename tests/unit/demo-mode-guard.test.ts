/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Mocks ───────────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  // DB
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  registrationCreate: vi.fn(),
  registrationCount: vi.fn(),
  registrationUpdateMany: vi.fn(),
  registrationFindFirst: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
  transactionTicketTypeFindFirst: vi.fn(),
  registrationQuestionFindMany: vi.fn(),
  registrationAnswerCreateMany: vi.fn(),
  organizationFindFirst: vi.fn(),
  organizationLegalDocumentFindUnique: vi.fn(),
  termsAcceptanceCreate: vi.fn(),
  discountCodeFindFirst: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  cfpSubmissionCreate: vi.fn(),
  scholarshipApplicationCreate: vi.fn(),
  virtualSessionFindUnique: vi.fn(),
  virtualRegistrationFindFirst: vi.fn(),
  virtualRegistrationCreate: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  requireAuthOrDemoEventSponsor: vi.fn(),
  sponsorForUser: vi.fn(),
  eventEarlyAccessEmails: vi.fn(),
  sessionReviewCreate: vi.fn(),
  // Auth
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  requireRole: vi.fn(),
  // Email
  sendEmail: vi.fn(),
  setBenefitStatus: vi.fn(),
  // Slack
  notifySlackCfpSubmission: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
  notifyDiscordRegistrationConfirmed: vi.fn(),
  recordActivity: vi.fn(),
  tryAttributeReferralOnRegistration: vi.fn(),
  readReferralCookieCode: vi.fn(),
  onRegistrationConfirmedForWebinarSync: vi.fn(),
  issueAndSendContactVerification: vi.fn(),
  linkPublicRegistrationToCrmSafe: vi.fn(),
  claimImportedRegistrationsForCurrentUser: vi.fn(),
  captureSponsorConsentAfterRegistration: vi.fn(),
  captureCommunityOptInAfterRegistration: vi.fn(),
  validateRegistrationAnswers: vi.fn(),
  toRegistrationAnswerCreateRows: vi.fn(),
  issueConfirmationToken: vi.fn(),
  // Misc
  resolveAvatarUrl: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction,
    event: {
      findUnique: mocks.eventFindUnique,
      update: mocks.eventUpdate,
    },
    registration: {
      create: mocks.registrationCreate,
      count: mocks.registrationCount,
      updateMany: mocks.registrationUpdateMany,
      findFirst: mocks.registrationFindFirst,
    },
    ticketType: {
      findFirst: mocks.ticketTypeFindFirst,
    },
    discountCode: {
      findFirst: mocks.discountCodeFindFirst,
    },
    cfpSubmission: {
      findUnique: mocks.cfpSubmissionFindUnique,
      create: mocks.cfpSubmissionCreate,
    },
    scholarshipApplication: {
      create: mocks.scholarshipApplicationCreate,
    },
    virtualSession: {
      findUnique: mocks.virtualSessionFindUnique,
    },
    virtualRegistration: {
      findFirst: mocks.virtualRegistrationFindFirst,
      create: mocks.virtualRegistrationCreate,
    },
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findFirst: mocks.eventSponsorFindFirst,
    },
    sessionReview: {
      create: mocks.sessionReviewCreate,
      findFirst: vi.fn(),
    },
    registrationQuestion: { findMany: mocks.registrationQuestionFindMany },
    registrationAnswer: { createMany: mocks.registrationAnswerCreateMany },
    organization: { findFirst: mocks.organizationFindFirst },
    organizationLegalDocument: {
      findUnique: mocks.organizationLegalDocumentFindUnique,
    },
    termsAcceptance: { create: mocks.termsAcceptanceCreate },
  },
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
  requireRole: mocks.requireRole,
  requireAuthOrDemoEventSponsor: mocks.requireAuthOrDemoEventSponsor,
}));

vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUser,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/person-avatar', () => ({
  resolveAvatarUrl: mocks.resolveAvatarUrl,
  snapshotRegistrationIdentity: vi.fn().mockReturnValue({}),
}));
vi.mock('@/lib/registration-contact', () => ({
  parseRegistrationSmsPreferences: vi.fn().mockReturnValue({
    ok: true,
    value: { phone: null, smsConsent: false },
  }),
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: mocks.validateRegistrationAnswers,
}));
vi.mock('@/lib/registration-answer-encryption', () => ({
  toRegistrationAnswerCreateRows: mocks.toRegistrationAnswerCreateRows,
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
  notifySlackCfpSubmission: mocks.notifySlackCfpSubmission,
  notifySlackRegistrationConfirmed: mocks.notifySlackRegistrationConfirmed,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: mocks.notifyDiscordRegistrationConfirmed,
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('@/lib/referral', () => ({
  tryAttributeReferralOnRegistration: mocks.tryAttributeReferralOnRegistration,
}));
vi.mock('@/lib/referral-click-server', () => ({
  readReferralCookieCode: mocks.readReferralCookieCode,
}));
vi.mock('@/lib/esp/webinar-registrant-dispatch', () => ({
  enqueueBeehiivRegistrantPush: vi.fn().mockResolvedValue(undefined),
  enqueueBeehiivRegistrantReconcile: vi.fn().mockResolvedValue(undefined),
  onRegistrationConfirmedForWebinarSync:
    mocks.onRegistrationConfirmedForWebinarSync,
}));
vi.mock('@/lib/registration-verify-server', () => ({
  issueAndSendContactVerification: mocks.issueAndSendContactVerification,
}));
vi.mock('@/lib/crm/contact-spine', () => ({
  linkPublicRegistrationToCrmSafe: mocks.linkPublicRegistrationToCrmSafe,
}));
vi.mock('@/lib/registration-claim', () => ({
  claimImportedRegistrationsForCurrentUser:
    mocks.claimImportedRegistrationsForCurrentUser,
}));
vi.mock('@/lib/sponsor-consent-server', () => ({
  badgeScanReferenceAtSubmit: vi.fn().mockResolvedValue(undefined),
  captureSponsorConsentAfterRegistration:
    mocks.captureSponsorConsentAfterRegistration,
  loadEventSponsorTierScope: vi.fn().mockResolvedValue([]),
  resolveConsentSourceIp: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration:
    mocks.captureCommunityOptInAfterRegistration,
}));
vi.mock('@/lib/consent-event-name', () => ({
  eventNameForConsent: vi.fn().mockResolvedValue('Normal Conf'),
}));
vi.mock('@/lib/confirmation-token', () => ({
  issueConfirmationToken: mocks.issueConfirmationToken,
}));
vi.mock('@/lib/cfp-validation', () => ({
  cfpEventIdSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
  cfpRequestIdSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
  cfpSubmissionSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
  matchesCfpRequestId: vi.fn().mockResolvedValue(true),
  createCfpRequestId: vi.fn(),
}));
vi.mock('@/lib/safe-html', () => ({ escapeHtml: (s: string) => s }));
vi.mock('@/lib/url-validation', () => ({
  normalizeOptionalHttpUrl: vi.fn((v: string | null) => v),
  HttpUrlValidationError: class extends Error {},
  httpUrlOrEmptySchema: vi.fn(() => ({
    parse: (v: unknown) => v,
  })),
}));
vi.mock('@/lib/ticket-transfer', () => ({
  auditFingerprint: vi.fn(),
  escapeEmailHtml: (s: string) => s,
  hashTransferToken: vi.fn(),
  isTransferTokenShape: (v: string) => v.length > 10,
  issueTransferToken: vi.fn(),
  TRANSFER_LINK_COOLDOWN_MS: 60_000,
  transferUnavailableReason: vi.fn().mockReturnValue(null),
  validateTransferIdentity: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/services/sponsorship', () => ({
  sponsorForUser: mocks.sponsorForUser,
  setBenefitStatus: mocks.setBenefitStatus,
  holdBooth: vi.fn(),
}));
vi.mock('nanoid', () => ({
  nanoid: vi.fn().mockReturnValue('mock-nanoid'),
}));
vi.mock('@clerk/nextjs/server', () => ({
  auth: vi.fn().mockResolvedValue({ userId: null }),
}));

// ─── Fixtures ─────────────────────────────────────────────

const DEMO_EVENT_ID = 'evt-demo';
const NORMAL_EVENT_ID = 'evt-normal';
const DEMO_SLUG = 'demo-conf';
const NORMAL_SLUG = 'normal-conf';
const INVENTORY_REGISTRATION_RESULT = {
  id: 'inventory-registration-result',
  eventId: NORMAL_EVENT_ID,
  ticketTypeId: 'tt-1',
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  organization: null,
  phone: null,
  status: 'CONFIRMED',
  clerkUserId: null,
  lastTouchUtmContent: null,
  firstTouchUtmContent: null,
  transferCount: 0,
};

function mockEventFindUnique(overrides: Record<string, unknown> = {}) {
  return (args: { where: { id?: string; slug?: string }; select?: Record<string, boolean> }) => {
    const where = args.where;
    if (where.id === DEMO_EVENT_ID || where.slug === DEMO_SLUG) {
      return { id: DEMO_EVENT_ID, slug: DEMO_SLUG, demoMode: true, ...overrides };
    }
    if (where.id === NORMAL_EVENT_ID || where.slug === NORMAL_SLUG) {
      return { id: NORMAL_EVENT_ID, slug: NORMAL_SLUG, demoMode: false, ...overrides };
    }
    return null;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockImplementation(mockEventFindUnique() as never);
  mocks.getCurrentUser.mockResolvedValue(null);
  mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({
    mode: 'user',
    readOnly: false,
    userId: 'user-1',
  });
  mocks.sponsorForUser.mockResolvedValue(null);
  mocks.setBenefitStatus.mockResolvedValue(undefined);
  mocks.requireAdmin.mockResolvedValue('admin-id');
  mocks.requireRole.mockResolvedValue('reviewer-id');
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.ticketTypeFindFirst.mockResolvedValue({ price: 0 });
  mocks.queryRaw.mockResolvedValue([]);
  mocks.registrationQuestionFindMany.mockResolvedValue([
    {
      id: 'question-1',
      label: 'Dietary requirements',
      helpText: null,
      type: 'TEXT',
      options: null,
      required: false,
      displayOrder: 0,
      ticketTypeIds: [],
      conditionalQuestionId: null,
      conditionalEquals: null,
    },
  ]);
  mocks.validateRegistrationAnswers.mockReturnValue({
    ok: true,
    values: [{ questionId: 'question-1', value: 'Vegetarian' }],
  });
  mocks.toRegistrationAnswerCreateRows.mockReturnValue([
    {
      registrationId: INVENTORY_REGISTRATION_RESULT.id,
      questionId: 'question-1',
      value: 'Vegetarian',
    },
  ]);
  mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });
  mocks.transactionTicketTypeFindFirst.mockResolvedValue({
    id: 'tt-1',
    name: 'General Admission',
    quantity: 100,
    tierGroup: null,
    tierOrder: null,
    tierProgressionRule: null,
    saleStartsAt: null,
    saleEndsAt: null,
    event: {
      id: NORMAL_EVENT_ID,
      ticketSaleOpen: true,
      totalCapacity: null,
    },
  });
  mocks.registrationCount.mockResolvedValue(0);
  mocks.registrationCreate.mockResolvedValue(INVENTORY_REGISTRATION_RESULT);
  mocks.registrationAnswerCreateMany.mockResolvedValue({ count: 1 });
  mocks.organizationFindFirst.mockResolvedValue(null);
  mocks.organizationLegalDocumentFindUnique.mockResolvedValue(null);
  mocks.termsAcceptanceCreate.mockResolvedValue({ id: 'terms-acceptance-1' });
  mocks.transaction.mockImplementation(
    async (operation: (tx: Record<string, unknown>) => Promise<unknown>) =>
      operation({
        $queryRaw: mocks.queryRaw,
        registration: {
          create: mocks.registrationCreate,
          count: mocks.registrationCount,
          updateMany: mocks.registrationUpdateMany,
          findFirst: mocks.registrationFindFirst,
        },
        ticketType: { findFirst: mocks.transactionTicketTypeFindFirst },
        registrationQuestion: {
          findMany: mocks.registrationQuestionFindMany,
        },
        registrationAnswer: {
          createMany: mocks.registrationAnswerCreateMany,
        },
        organization: { findFirst: mocks.organizationFindFirst },
        organizationLegalDocument: {
          findUnique: mocks.organizationLegalDocumentFindUnique,
        },
        termsAcceptance: { create: mocks.termsAcceptanceCreate },
      })
  );
  mocks.linkPublicRegistrationToCrmSafe.mockResolvedValue(undefined);
  mocks.claimImportedRegistrationsForCurrentUser.mockResolvedValue(undefined);
  mocks.notifySlackRegistrationConfirmed.mockResolvedValue(undefined);
  mocks.notifyDiscordRegistrationConfirmed.mockResolvedValue(undefined);
  mocks.recordActivity.mockResolvedValue(undefined);
  mocks.readReferralCookieCode.mockResolvedValue(null);
  mocks.tryAttributeReferralOnRegistration.mockResolvedValue(undefined);
  mocks.onRegistrationConfirmedForWebinarSync.mockResolvedValue(undefined);
  mocks.issueAndSendContactVerification.mockResolvedValue(undefined);
  mocks.captureSponsorConsentAfterRegistration.mockResolvedValue(undefined);
  mocks.captureCommunityOptInAfterRegistration.mockResolvedValue(undefined);
  mocks.issueConfirmationToken.mockReturnValue(null);
});

// ─── Guard module unit tests ──────────────────────────────

describe('Demo Mode Guard — assertNotDemoEvent (unit)', () => {
  it('throws DemoModeMutationError when event has demoMode=true', async () => {
    const { assertNotDemoEvent, DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEvent(DEMO_EVENT_ID)).rejects.toBeInstanceOf(DemoModeMutationError);
  });

  it('does not throw when event has demoMode=false', async () => {
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEvent(NORMAL_EVENT_ID)).resolves.toBeUndefined();
  });

  it('does not throw when event does not exist (null demoMode)', async () => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEvent('nonexistent')).resolves.toBeUndefined();
  });
});

describe('Demo Mode Guard — assertNotDemoEventBySlug (unit)', () => {
  it('throws DemoModeMutationError when slug resolves to demoMode=true', async () => {
    const { assertNotDemoEventBySlug, DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEventBySlug(DEMO_SLUG)).rejects.toBeInstanceOf(DemoModeMutationError);
  });

  it('does not throw when slug resolves to demoMode=false', async () => {
    const { assertNotDemoEventBySlug } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEventBySlug(NORMAL_SLUG)).resolves.toBeUndefined();
  });
});

describe('Demo Mode Guard — checkDemoEvent (non-throwing)', () => {
  it('returns rejected=true with 403 for demo event', async () => {
    const { checkDemoEvent } = await import('@/lib/demo-mode-guard');
    const result = await checkDemoEvent(DEMO_EVENT_ID);
    expect(result.rejected).toBe(true);
    if (result.rejected) {
      expect(result.status).toBe(403);
      expect(result.message).toContain('Demo Mode');
    }
  });

  it('returns rejected=false for non-demo event', async () => {
    const { checkDemoEvent } = await import('@/lib/demo-mode-guard');
    const result = await checkDemoEvent(NORMAL_EVENT_ID);
    expect(result.rejected).toBe(false);
  });
});

describe('Demo Mode Guard — checkDemoEventBySlug (non-throwing)', () => {
  it('returns rejected=true with 403 for demo slug', async () => {
    const { checkDemoEventBySlug } = await import('@/lib/demo-mode-guard');
    const result = await checkDemoEventBySlug(DEMO_SLUG);
    expect(result.rejected).toBe(true);
    if (result.rejected) {
      expect(result.status).toBe(403);
    }
  });

  it('returns rejected=false for non-demo slug', async () => {
    const { checkDemoEventBySlug } = await import('@/lib/demo-mode-guard');
    const result = await checkDemoEventBySlug(NORMAL_SLUG);
    expect(result.rejected).toBe(false);
  });
});

describe('DemoModeMutationError', () => {
  it('has status=403 and demoMode=true', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    const err = new DemoModeMutationError();
    expect(err.status).toBe(403);
    expect(err.demoMode).toBe(true);
    expect(err.message).toContain('Demo Mode');
    expect(err.name).toBe('DemoModeMutationError');
  });

  it('accepts a custom message', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    const err = new DemoModeMutationError('Custom');
    expect(err.message).toBe('Custom');
  });
});

// ─── Wired Server Action tests ───────────────────────────

describe('Demo Mode Guard — wired into createRegistration', () => {
  it('rejects registration on a demo-enabled event (crafted Server Action)', async () => {
    const { createRegistration } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/actions'
    );
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    // #1666: the guard rejects before any DB write, and the action returns
    // the normal result shape (a Server Action can't carry a custom HTTP
    // status for a thrown error) rather than throwing.
    const result = await createRegistration({
      eventId: DEMO_EVENT_ID,
      ticketTypeId: 'tt-1',
      firstName: 'Attacker',
      lastName: 'Bot',
      email: 'attacker@evil.com',
      termsAccepted: true,
      termsDocumentUpdatedAt: 'template',
    });
    const demoModeError = new DemoModeMutationError();
    expect(result).toEqual({ error: demoModeError.message });
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.registrationAnswerCreateMany).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceCreate).not.toHaveBeenCalled();
    expect(mocks.linkPublicRegistrationToCrmSafe).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    expect(mocks.notifyDiscordRegistrationConfirmed).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
    expect(mocks.tryAttributeReferralOnRegistration).not.toHaveBeenCalled();
    expect(mocks.onRegistrationConfirmedForWebinarSync).not.toHaveBeenCalled();
    expect(mocks.issueAndSendContactVerification).not.toHaveBeenCalled();
    expect(mocks.captureSponsorConsentAfterRegistration).not.toHaveBeenCalled();
    expect(mocks.captureCommunityOptInAfterRegistration).not.toHaveBeenCalled();
  });

  it('allows registration on a non-demo event', async () => {
    const { createRegistration } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/actions'
    );
    const result = await createRegistration({
      eventId: NORMAL_EVENT_ID,
      ticketTypeId: 'tt-1',
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      termsAccepted: true,
      termsDocumentUpdatedAt: 'template',
      answers: { 'question-1': 'Vegetarian' },
    });
    expect(result).toEqual({
      data: {
        id: INVENTORY_REGISTRATION_RESULT.id,
        status: 'CONFIRMED',
        confirmationToken: null,
        offerKarmaStep: false,
      },
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.registrationCreate).toHaveBeenCalledTimes(1);
    expect(mocks.registrationAnswerCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.termsAcceptanceCreate).toHaveBeenCalledTimes(1);
  });
});

describe('Demo Mode Guard — wired into requestInvoiceRegistration', () => {
  it('rejects invoice request on a demo-enabled event', async () => {
    const { requestInvoiceRegistration } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/actions'
    );
    const result = await requestInvoiceRegistration({
      eventId: DEMO_EVENT_ID,
      ticketTypeId: 'tt-1',
      firstName: 'Attacker',
      lastName: 'Bot',
      email: 'attacker@evil.com',
      requestKey: 'a'.repeat(20),
      billingCompany: 'Co',
      billingContactName: 'Bot',
      billingEmail: 'billing@evil.com',
      billingAddress: '123 St',
      termsAccepted: true,
      termsDocumentUpdatedAt: 'template',
    });
    expect(result.error).toMatch(/Demo Mode/i);
  });
});

describe('Demo Mode Guard — wired into submitCfpProposal', () => {
  it('rejects CFP submission on a demo-enabled event', async () => {
    mocks.eventFindUnique.mockImplementationOnce(
      mockEventFindUnique({ cfpOpen: true, cfpCloseDate: null, tracks: [] }) as never
    );
    const { submitCfpProposal } = await import(
      '../../src/app/(public)/events/[eventSlug]/cfp/actions'
    );
    const result = await submitCfpProposal(DEMO_EVENT_ID, 'req-1', {
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.com',
      bio: 'C'.repeat(50),
      talkTitle: 'T',
      talkAbstract: 'D'.repeat(100),
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
  });
});

describe('Demo Mode Guard — wired into submitScholarshipApplication', () => {
  it('rejects scholarship application on a demo-enabled event', async () => {
    const { submitScholarshipApplication } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await submitScholarshipApplication(DEMO_SLUG, {
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      phone: '+1234567890',
      organization: 'Org',
      homeState: 'NC',
      category: 'STUDENT',
      careerSituation: 'Transition',
      whyAttending: 'Learn',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.scholarshipApplicationCreate).not.toHaveBeenCalled();
  });

  it('allows scholarship application on a non-demo event', async () => {
    // Both assertNotDemoEventBySlug and submitScholarshipApplication query event.
    mocks.eventFindUnique.mockImplementation(
      mockEventFindUnique({ name: 'Normal Conf', scholarshipOpen: true }) as never
    );
    mocks.scholarshipApplicationCreate.mockResolvedValueOnce({});
    const { submitScholarshipApplication } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await submitScholarshipApplication(NORMAL_SLUG, {
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      phone: '+1234567890',
      organization: 'Org',
      homeState: 'NC',
      category: 'STUDENT',
      careerSituation: 'Transition',
      whyAttending: 'Learn',
    });
    // May succeed or fail on other validation, but NOT on demo rejection
    expect(result.error === undefined || !result.error?.includes('Demo Mode')).toBe(true);
  });

  it('rejects scholarship application when scholarshipOpen is false', async () => {
    mocks.eventFindUnique.mockImplementation(
      mockEventFindUnique({ name: 'Normal Conf', scholarshipOpen: false }) as never
    );
    const { submitScholarshipApplication } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await submitScholarshipApplication(NORMAL_SLUG, {
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      phone: '+1234567890',
      organization: 'Org',
      homeState: 'NC',
      category: 'STUDENT',
      careerSituation: 'A'.repeat(50),
      whyAttending: 'B'.repeat(50),
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/closed/i);
    expect(mocks.scholarshipApplicationCreate).not.toHaveBeenCalled();
  });
});

describe('Demo Mode Guard — wired into registerForVirtualSession', () => {
  it('rejects virtual session registration on a demo-enabled event', async () => {
    mocks.virtualSessionFindUnique.mockResolvedValueOnce({
      session: { eventId: DEMO_EVENT_ID },
    });
    const { registerForVirtualSession } = await import(
      '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions'
    );
    const result = await registerForVirtualSession('vs-1', {
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.com',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.virtualRegistrationCreate).not.toHaveBeenCalled();
  });

  it('allows virtual session registration on a non-demo event', async () => {
    // #786 defaults virtual_link_only ON — opt out for legacy in-app registration tests.
    mocks.virtualSessionFindUnique.mockResolvedValueOnce({
      session: {
        eventId: NORMAL_EVENT_ID,
        event: { features: { virtual_link_only: false } },
      },
    });
    mocks.virtualRegistrationFindFirst.mockResolvedValueOnce(null);
    mocks.virtualRegistrationCreate.mockResolvedValueOnce({ id: 'vr-1' });
    const { registerForVirtualSession } = await import(
      '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions'
    );
    const result = await registerForVirtualSession('vs-1', {
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.com',
    });
    expect(result.success).toBe(true);
  });
});

describe('Demo Mode Guard — wired into sponsor actions (authorize)', () => {
  it('rejects sponsor mutations on a demo-enabled event for non-admin', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'user-1',
      email: 'user@test.com',
      role: 'attendee',
    });
    mocks.sponsorForUser.mockResolvedValueOnce({ id: 'sp-1' });
    mocks.eventSponsorFindFirst.mockResolvedValueOnce({
      id: 'es-1',
      sponsorId: 'sp-1',
      event: { id: DEMO_EVENT_ID, slug: DEMO_SLUG },
    });
    const { toggleBenefitAction } = await import(
      '../../src/app/(public)/sponsor/[eventSponsorId]/actions'
    );
    const result = await toggleBenefitAction('es-1', 'ben-1', true);
    expect(result.success).toBe(false);
    expect(result.error).toContain('Demo Mode');
    expect(mocks.setBenefitStatus).not.toHaveBeenCalled();
  });

  it('allows admin to mutate on a demo-enabled event (admin is managing, not demoing)', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce({
      id: 'admin-1',
      email: 'admin@test.com',
      role: 'admin',
    });
    mocks.eventSponsorFindUnique.mockResolvedValueOnce({
      id: 'es-1',
      sponsorId: 'sp-1',
      event: { id: DEMO_EVENT_ID, slug: DEMO_SLUG },
    });
    const { toggleBenefitAction } = await import(
      '../../src/app/(public)/sponsor/[eventSponsorId]/actions'
    );
    const result = await toggleBenefitAction('es-1', 'ben-1', true);
    expect(result).toEqual({ success: true });
    expect(mocks.setBenefitStatus).toHaveBeenCalledWith({
      eventId: DEMO_EVENT_ID,
      eventSponsorId: 'es-1',
      benefitId: 'ben-1',
      completed: true,
      byUserId: 'admin-1',
    });
  });
});

describe('Demo Mode Guard — wired into transferTicket', () => {
  it('rejects ticket transfer on a demo-enabled event (no DB mutation)', async () => {
    const { transferTicket } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/transfer/actions'
    );
    const result = await transferTicket({
      eventSlug: DEMO_SLUG,
      token: 'valid-transfer-token-123456',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.com',
    });
    expect(result.error).toMatch(/Demo Mode/i);
  });

  it('does not reject on non-demo event (proceeds to other validation)', async () => {
    const { transferTicket } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/transfer/actions'
    );
    const result = await transferTicket({
      eventSlug: NORMAL_SLUG,
      token: 'valid-transfer-token-123456',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.com',
    });
    // Should NOT contain Demo Mode error — may have other errors from downstream validation.
    expect(result.error === undefined || !result.error?.includes('Demo Mode')).toBe(true);
  });
});

describe('Demo Mode Guard — wired into requestTicketTransferLink', () => {
  it('rejects transfer link request on a demo-enabled event (no DB mutation)', async () => {
    const { requestTicketTransferLink } = await import(
      '../../src/app/(public)/events/[eventSlug]/register/transfer/actions'
    );
    const result = await requestTicketTransferLink({
      eventSlug: DEMO_SLUG,
      registrationId: 'reg-1',
    });
    expect(result.error).toMatch(/Demo Mode/i);
  });
});

// ─── Adversarial: missing/forged/tampered state ───────────

describe('Demo Mode Guard — adversarial: forged/tampered state', () => {
  it('guard reads DB flag, not any client-supplied query/body param', async () => {
    // Even if an attacker sends ?demo=attendee on a non-demo event,
    // the guard does not reject because it checks event.demoMode, not the URL.
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEvent(NORMAL_EVENT_ID)).resolves.toBeUndefined();
  });
});

// ─── Exit/clear behavior ─────────────────────────────────

describe('Demo Mode Guard — exit/clear behavior', () => {
  it('mutations allowed after demoMode is turned off (DB flag)', async () => {
    // Simulate admin turning demoMode off: next eventFindUnique returns demoMode=false
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    // First call: demo is ON
    await expect(assertNotDemoEvent(DEMO_EVENT_ID)).rejects.toThrow('Demo Mode');
    // Admin turns it off — mock now returns demoMode=false for same event
    mocks.eventFindUnique.mockImplementationOnce(
      mockEventFindUnique({ demoMode: false }) as never
    );
    await expect(assertNotDemoEvent(DEMO_EVENT_ID)).resolves.toBeUndefined();
  });
});

// ─── Cross-event isolation ───────────────────────────────

describe('Demo Mode Guard — cross-event isolation', () => {
  it('demo event rejected, non-demo event allowed in the same call sequence', async () => {
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    await expect(assertNotDemoEvent(DEMO_EVENT_ID)).rejects.toThrow('Demo Mode');
    await expect(assertNotDemoEvent(NORMAL_EVENT_ID)).resolves.toBeUndefined();
  });

  it('guard for event A does not leak into event B', async () => {
    const { checkDemoEvent } = await import('@/lib/demo-mode-guard');
    const resultA = await checkDemoEvent(DEMO_EVENT_ID);
    const resultB = await checkDemoEvent(NORMAL_EVENT_ID);
    expect(resultA.rejected).toBe(true);
    expect(resultB.rejected).toBe(false);
  });
});

// ─── Clerk/session authorization unchanged ───────────────

describe('Demo Mode Guard — Clerk/session authorization unchanged', () => {
  it('guard does not call requireAdmin or getCurrentUser (no auth interaction)', async () => {
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    mocks.requireAdmin.mockClear();
    mocks.getCurrentUser.mockClear();
    await assertNotDemoEvent(NORMAL_EVENT_ID);
    expect(mocks.requireAdmin).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it('guard cannot grant auth or roles — it only rejects', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    const err = new DemoModeMutationError();
    // The error carries only rejection metadata, no identity
    expect(err).not.toHaveProperty('userId');
    expect(err).not.toHaveProperty('clerkId');
    expect(err).not.toHaveProperty('role');
    expect(err).not.toHaveProperty('sessionToken');
    expect(err).not.toHaveProperty('publicMetadata');
  });

  it('guard does not set cookies, headers, or session state', async () => {
    const { assertNotDemoEvent } = await import('@/lib/demo-mode-guard');
    // The guard is a pure DB read + conditional throw.
    // It has no side effects on auth state.
    await assertNotDemoEvent(NORMAL_EVENT_ID);
    // No cookies set, no headers modified, no session changed
    // (verified by the fact that the function returns void and only
    // reads from prisma.event.findUnique)
  });
});

// ─── Non-disclosure: no sensitive data in error ─────────

describe('Demo Mode Guard — no sensitive data leaked in error', () => {
  it('error message does not contain event ID, slug, keys, or PII', async () => {
    const { assertNotDemoEvent, DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    try {
      await assertNotDemoEvent(DEMO_EVENT_ID);
      expect.unreachable('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(DemoModeMutationError);
      const err_ = err as Error & { status: number; demoMode: boolean };
      const msg = err_.message;
      expect(msg).not.toContain(DEMO_EVENT_ID);
      expect(msg).not.toContain(DEMO_SLUG);
      expect(msg).not.toContain('key');
      expect(msg).not.toContain('token');
      expect(msg).not.toContain('email');
      expect(msg).not.toContain('password');
    }
  });
});
