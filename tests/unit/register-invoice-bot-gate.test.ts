/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 (BotID Phase 3) — requestInvoiceRegistration was the only public
 * registration-creating action in this file missing `assertNotBot()`,
 * unlike its sibling `createRegistration`. Proves the gate is wired in
 * and short-circuits before any DB read/write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindFirst: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findFirst: mocks.ticketTypeFindFirst },
    discountCode: { findFirst: vi.fn() },
  },
}));
vi.mock('@/lib/person-avatar', () => ({
  snapshotRegistrationIdentity: vi.fn().mockReturnValue({}),
  resolveAvatarUrl: vi.fn(),
}));
vi.mock('@/lib/registration-contact', () => ({
  parseRegistrationSmsPreferences: vi.fn().mockReturnValue({
    ok: true,
    value: { phone: null, smsConsent: false },
  }),
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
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
  loadEventSponsorTierScope: vi.fn(),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/external-ticket', () => ({
  nativePaidCheckoutBlockedReason: vi.fn().mockReturnValue(null),
}));
vi.mock('nanoid', () => ({ nanoid: vi.fn().mockReturnValue('mock-nanoid') }));

import { requestInvoiceRegistration } from '../../src/app/(public)/events/[eventSlug]/register/actions';

const VALID_INPUT = {
  eventId: 'evt-1',
  ticketTypeId: 'tt-1',
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  billingCompany: 'Acme Corp',
  billingContactName: 'Jane Doe',
  billingEmail: 'billing@example.com',
  billingAddress: '123 Main St',
  requestKey: 'a'.repeat(20),
  termsAccepted: true,
  termsDocumentUpdatedAt: 'template',
};

describe('requestInvoiceRegistration (#963 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue({ externalTicketUrl: null });
    mocks.ticketTypeFindFirst.mockResolvedValue({ price: 100 });
  });

  it('rejects a bot-classified request before any read or write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await requestInvoiceRegistration(VALID_INPUT);

    expect(result).toEqual({ error: 'blocked' });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.ticketTypeFindFirst).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    const result = await requestInvoiceRegistration(VALID_INPUT);

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    // Downstream event lookup was reached — proves the gate did not block.
    expect(mocks.eventFindUnique).toHaveBeenCalled();
    expect(result.error).not.toBe('blocked');
  });
});
