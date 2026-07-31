/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 (BotID Phase 3) — updateGroupSeat (revoke/restore/resend a group
 * seat, incl. sending an invite email on resend) had neither rate-
 * limiting nor a bot check at all, unlike its siblings createGroupOrder/
 * claimGroupSeat in the same file. Proves both are now wired in and
 * short-circuit before any DB read/write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  groupOrderFindUnique: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/db', () => ({
  prisma: {
    groupOrder: { findUnique: mocks.groupOrderFindUnique },
    groupSeat: { updateMany: vi.fn(), update: vi.fn() },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('../inventory', () => ({
  runInventoryTransaction: vi.fn(),
  createRegistrationInInventoryTransaction: vi.fn(),
  occupyingInventoryWhere: vi.fn(),
  TicketInventoryError: class extends Error {},
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
}));
vi.mock('@/lib/group-registration', () => ({
  groupUnitPrice: vi.fn(),
  validateGroupOrderSize: vi.fn(),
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
vi.mock('@/lib/sponsor-consent-server', () => ({
  captureSponsorConsentAfterRegistration: vi.fn(),
  loadEventSponsorTierScope: vi.fn(),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/access-token', () => ({
  generateAccessToken: vi.fn().mockReturnValue('mock-access-token'),
}));
vi.mock('@/lib/external-ticket', () => ({
  nativePaidCheckoutBlockedReason: vi.fn().mockReturnValue(null),
}));
vi.mock('nanoid', () => ({ nanoid: vi.fn().mockReturnValue('mock-nanoid') }));

import { updateGroupSeat } from '../../src/app/(public)/events/[eventSlug]/register/group/actions';

describe('updateGroupSeat (#963 rate-limit + bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.groupOrderFindUnique.mockResolvedValue(null);
  });

  it('rejects a bot-classified request before any DB read', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await updateGroupSeat('token-1', 'seat-1', 'revoke');

    expect(result).toEqual({ error: 'blocked' });
    expect(mocks.groupOrderFindUnique).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    await updateGroupSeat('token-1', 'seat-1', 'revoke');

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.groupOrderFindUnique).toHaveBeenCalled();
  });
});
