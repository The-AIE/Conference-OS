/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #965 finding 1 — verifyEmailTokenAction now runs behind `assertNotBot()`,
 * and `verify/email/page.tsx` no longer calls `applyEmailVerification`
 * directly on a GET render (see `verify-email-client.tsx`) — verification
 * only happens through this action, from a client component, after
 * hydration. Proves the action-level gate is wired in and short-circuits
 * before the actual verification DB write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  applyEmailVerification: vi.fn(),
  buildConfirmationUrl: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/confirmation-token', () => ({
  buildConfirmationUrl: mocks.buildConfirmationUrl,
}));
vi.mock('@/lib/registration-verify-server', () => ({
  applyEmailVerification: mocks.applyEmailVerification,
  applyPhoneVerification: vi.fn(),
  issueAndSendContactVerification: vi.fn(),
}));

import { verifyEmailTokenAction } from '../../src/app/(public)/events/[eventSlug]/verify/actions';

describe('verifyEmailTokenAction (#965 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.applyEmailVerification.mockResolvedValue({
      outcome: 'ok',
      registrationId: 'reg-1',
    });
    mocks.buildConfirmationUrl.mockReturnValue(
      '/events/acme-2027/confirmation/reg-1?ct=signed'
    );
  });

  it('rejects a bot-classified request before the verification DB write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await verifyEmailTokenAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(result).toEqual({ outcome: 'invalid', message: 'blocked' });
    expect(mocks.applyEmailVerification).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human, and builds the confirmation URL server-side', async () => {
    const result = await verifyEmailTokenAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.applyEmailVerification).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('ok');
    expect(mocks.buildConfirmationUrl).toHaveBeenCalledWith(
      'acme-2027',
      'reg-1'
    );
    expect(result.confirmationUrl).toBe(
      '/events/acme-2027/confirmation/reg-1?ct=signed'
    );
  });

  it('never mints a confirmation URL for an expired token, even though applyEmailVerification still returns a registrationId for it (#965 review note)', async () => {
    mocks.applyEmailVerification.mockResolvedValue({
      outcome: 'expired',
      registrationId: 'reg-1',
    });

    const result = await verifyEmailTokenAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(result.outcome).toBe('expired');
    expect(result.confirmationUrl).toBeUndefined();
    expect(mocks.buildConfirmationUrl).not.toHaveBeenCalled();
  });

  it('never mints a confirmation URL for a reused token, even though applyEmailVerification still returns a registrationId for it (#965 review note)', async () => {
    mocks.applyEmailVerification.mockResolvedValue({
      outcome: 'reused',
      registrationId: 'reg-1',
    });

    const result = await verifyEmailTokenAction({
      eventSlug: 'acme-2027',
      token: 'token-1',
    });

    expect(result.outcome).toBe('reused');
    expect(result.confirmationUrl).toBeUndefined();
    expect(mocks.buildConfirmationUrl).not.toHaveBeenCalled();
  });
});
