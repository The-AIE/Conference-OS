/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 item 2 / #965 — claimCfpReviewerInviteAction now runs behind
 * `assertNotBot()`, and the reviewer-invite page no longer calls it on a
 * mere GET render (see `[token]/confirm-client.tsx`) — a human must click
 * "Confirm & start reviewing" first. This proves the action-level gate is
 * wired in and short-circuits before any DB read.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  verifyCfpReviewerInviteToken: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    cfpReviewer: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: vi.fn().mockResolvedValue(null),
  isClerkConfigured: false,
}));
vi.mock('@/lib/cfp-reviewer-access', () => ({
  normalizeCfpReviewerEmail: vi.fn((e: string) => e.trim().toLowerCase()),
}));
vi.mock('@/lib/cfp-reviewer-invite', () => ({
  cfpReviewerInviteUnavailableReason: vi.fn().mockReturnValue(null),
  verifyCfpReviewerInviteToken: mocks.verifyCfpReviewerInviteToken,
}));
vi.mock('@/lib/cfp-reviewer-session-server', () => ({
  setCfpReviewerSessionCookie: vi.fn(),
}));

import { claimCfpReviewerInviteAction } from '../../src/app/(public)/events/[eventSlug]/reviewer-invite/actions';

describe('claimCfpReviewerInviteAction (#963/#965 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.verifyCfpReviewerInviteToken.mockReturnValue({
      eid: 'evt-1',
      rid: 'rev-1',
      jti: 'jti-1',
    });
  });

  it('rejects a bot-classified request before any DB read', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    await claimCfpReviewerInviteAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).toHaveBeenCalled();
  });
});
