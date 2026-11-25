/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — completePartnerOnboardingRedeemAction awaits
 * requirePageActor before redeemPartnerOnboardingInvite. A missing session
 * returns session_missing and does not load the invite.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  redeemPartnerOnboardingInvite: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock('@/lib/partner-onboarding-server', () => ({
  redeemPartnerOnboardingInvite: mocks.redeemPartnerOnboardingInvite,
}));

import { completePartnerOnboardingRedeemAction } from '../../src/app/(public)/partner-onboarding/redeem/redeem-actions';

const INPUT = { inviteId: 'invite_1', ticketPresented: false };

describe('completePartnerOnboardingRedeemAction session gate (#387)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePageActor.mockResolvedValue({
      id: 'user_1',
      email: 'ada@example.com',
      role: 'sponsor',
    });
    mocks.redeemPartnerOnboardingInvite.mockResolvedValue({
      ok: true,
      redirectTo: '/sponsor/onboarding/invite_1',
    });
  });

  it('returns session_missing and does not redeem when the gate denies', async () => {
    mocks.requirePageActor.mockResolvedValue(null);

    const result = await completePartnerOnboardingRedeemAction(INPUT);

    expect(result).toEqual({
      ok: false,
      code: 'session_missing',
      message: 'Sign-in did not complete. Request a new invitation.',
    });
    expect(mocks.requirePageActor).toHaveBeenCalledWith(
      '/partner-onboarding/redeem'
    );
    expect(mocks.redeemPartnerOnboardingInvite).not.toHaveBeenCalled();
  });

  it('does not redeem when the session gate throws', async () => {
    mocks.requirePageActor.mockRejectedValue(new Error('NEXT_REDIRECT'));

    const result = await completePartnerOnboardingRedeemAction(INPUT);

    expect(result).toMatchObject({ ok: false, code: 'session_missing' });
    expect(mocks.redeemPartnerOnboardingInvite).not.toHaveBeenCalled();
  });

  it('redeems only after the session gate', async () => {
    const result = await completePartnerOnboardingRedeemAction(INPUT);

    expect(result).toEqual({
      ok: true,
      redirectTo: '/sponsor/onboarding/invite_1',
    });
    expect(
      mocks.requirePageActor.mock.invocationCallOrder[0]
    ).toBeLessThan(
      mocks.redeemPartnerOnboardingInvite.mock.invocationCallOrder[0]
    );
    expect(mocks.redeemPartnerOnboardingInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        inviteId: 'invite_1',
        sessionUserId: 'user_1',
        sessionEmail: 'ada@example.com',
        ticketPresented: false,
      })
    );
  });
});
