/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  assertNotBot: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  eventFindUnique: vi.fn(),
  reviewUpsert: vi.fn(),
  reviewFindUnique: vi.fn(),
  tryAwardEligibleBadges: vi.fn(),
  tryAwardKarma: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    eventReview: {
      upsert: mocks.reviewUpsert,
      findUnique: mocks.reviewFindUnique,
    },
  },
}));

vi.mock('@/lib/badges', () => ({
  tryAwardEligibleBadges: mocks.tryAwardEligibleBadges,
}));

vi.mock('@/lib/karma', () => ({
  tryAwardKarma: mocks.tryAwardKarma,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { submitEventReview } from '../../src/app/(public)/events/[eventSlug]/review/actions';

const validInput = {
  rating: 5,
  comment: 'Great event, well organized.',
};

describe('submitEventReview (#960 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_1' });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event_1', slug: 'acme-2027' });
  });

  it('rejects a bot-classified request before any read or write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });

  it('proceeds to the sign-in check when BotID classifies the request as human', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const result = await submitEventReview('acme-2027', validInput);

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: false,
      error: 'Sign in to leave a conference review.',
      needsSignIn: true,
    });
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });
});
