/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  issueCfpReviewerInviteToken,
  verifyCfpReviewerInviteToken,
} from '../../src/lib/cfp-reviewer-invite';

const testEnv = {
  CFP_REVIEWER_INVITE_SECRET: 'unit-test-secret-for-hmac',
};

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  isClerkConfigured: true as boolean,
  findUniqueEvent: vi.fn(),
  findUniqueReviewer: vi.fn(),
  updateMany: vi.fn(),
  setCfpReviewerSessionCookie: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get getCurrentUser() {
    return mocks.getCurrentUser;
  },
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.findUniqueEvent },
    cfpReviewer: {
      findUnique: mocks.findUniqueReviewer,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('@/lib/cfp-reviewer-session-server', () => ({
  setCfpReviewerSessionCookie: (...args: unknown[]) =>
    mocks.setCfpReviewerSessionCookie(...args),
}));

// Force invite secret for verify inside claim action (uses process.env).
process.env.CFP_REVIEWER_INVITE_SECRET = testEnv.CFP_REVIEWER_INVITE_SECRET;

import { claimCfpReviewerInviteAction } from '../../src/app/(public)/events/[eventSlug]/reviewer-invite/actions';

// Issued at real "now" (not a fixed past date) so this stays valid against
// claimCfpReviewerInviteAction's real-clock verification indefinitely,
// instead of silently expiring CFP_REVIEWER_INVITE_TTL_MS after whenever
// this file was last edited.
const issued = issueCfpReviewerInviteToken(
  {
    reviewerId: 'cr_1',
    eventId: 'event_1',
    jti: 'jti_claim_1',
  },
  testEnv
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isClerkConfigured = true;
  mocks.getCurrentUser.mockResolvedValue(null);
  mocks.findUniqueEvent.mockResolvedValue({
    id: 'event_1',
    slug: 'cosmic-2027',
    name: 'Cosmic 2027',
  });
  mocks.findUniqueReviewer.mockResolvedValue({
    id: 'cr_1',
    email: 'rev@example.com',
    status: 'INVITED',
    clerkUserId: null,
    inviteTokenJti: issued.jti,
    inviteTokenExpiresAt: issued.expiresAt,
    inviteTokenUsedAt: null,
    eventId: 'event_1',
  });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.setCfpReviewerSessionCookie.mockResolvedValue(undefined);
});

describe('claimCfpReviewerInviteAction', () => {
  it('claims valid token without Clerk: ACTIVE + clears jti + session cookie', async () => {
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: issued.token,
    });
    expect(result).toEqual({
      success: true,
      eventSlug: 'cosmic-2027',
      eventName: 'Cosmic 2027',
      alreadyActive: false,
      linkedClerk: false,
    });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'cr_1',
        inviteTokenJti: issued.jti,
        inviteTokenUsedAt: null,
        status: { not: 'REMOVED' },
      },
      data: expect.objectContaining({
        status: 'ACTIVE',
        inviteTokenJti: null,
        inviteTokenExpiresAt: null,
        inviteTokenUsedAt: expect.any(Date),
      }),
    });
    expect(mocks.setCfpReviewerSessionCookie).toHaveBeenCalledWith({
      reviewerId: 'cr_1',
      eventId: 'event_1',
    });
  });

  it('links clerkUserId when signed in with matching email', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_rev',
      email: 'rev@example.com',
    });
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: issued.token,
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.linkedClerk).toBe(true);
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clerkUserId: 'user_rev',
          status: 'ACTIVE',
        }),
      })
    );
  });

  it('rejects bad HMAC / garbage token', async () => {
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: 'not.a.valid.token',
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('invalid');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('rejects expired token', async () => {
    const old = issueCfpReviewerInviteToken(
      {
        reviewerId: 'cr_1',
        eventId: 'event_1',
        jti: 'jti_old',
        now: new Date('2020-01-01T00:00:00.000Z'),
      },
      testEnv
    );
    // verify will fail on TTL before DB
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: old.token,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('invalid');
  });

  it('rejects REMOVED reviewer (single-use / revoke)', async () => {
    mocks.findUniqueReviewer.mockResolvedValue({
      id: 'cr_1',
      email: 'rev@example.com',
      status: 'REMOVED',
      clerkUserId: null,
      inviteTokenJti: issued.jti,
      inviteTokenExpiresAt: issued.expiresAt,
      inviteTokenUsedAt: null,
      eventId: 'event_1',
    });
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: issued.token,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('revoked');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('rejects already-used token (single-use)', async () => {
    mocks.findUniqueReviewer.mockResolvedValue({
      id: 'cr_1',
      email: 'rev@example.com',
      status: 'ACTIVE',
      clerkUserId: null,
      inviteTokenJti: null,
      inviteTokenExpiresAt: null,
      inviteTokenUsedAt: new Date('2026-07-22T00:00:00.000Z'),
      eventId: 'event_1',
    });
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: issued.token,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('used');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('rejects when updateMany race loses (already claimed)', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'cosmic-2027',
      token: issued.token,
    });
    expect(result.success).toBe(false);
    expect(mocks.setCfpReviewerSessionCookie).not.toHaveBeenCalled();
  });

  it('payload verifies against known jti for unit contract', () => {
    const parsed = verifyCfpReviewerInviteToken(issued.token, testEnv);
    expect(parsed?.jti).toBe('jti_claim_1');
  });
});
