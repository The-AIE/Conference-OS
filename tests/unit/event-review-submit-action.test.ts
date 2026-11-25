/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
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
  requirePageActor: mocks.requirePageActor,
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
    mocks.requirePageActor.mockResolvedValue({
      id: 'user_1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      role: 'attendee',
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event_1', slug: 'acme-2027' });
  });

  it('rejects a signed-out caller before the classifier or any database call', async () => {
    mocks.requirePageActor.mockResolvedValue(null);

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({
      success: false,
      error: 'Sign in to leave a conference review.',
      needsSignIn: true,
    });
    expect(mocks.requirePageActor).toHaveBeenCalledWith('/events/acme-2027/review');
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });

  it('rejects a thrown session gate before the classifier or any database call', async () => {
    mocks.requirePageActor.mockRejectedValue(new Error('NEXT_REDIRECT'));

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({
      success: false,
      error: 'Sign in to leave a conference review.',
      needsSignIn: true,
    });
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('rejects a bot-classified request before any read or write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.requirePageActor).toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });

  it('proceeds to the sign-in check when BotID classifies the request as human', async () => {
    mocks.requirePageActor.mockResolvedValue(null);

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({
      success: false,
      error: 'Sign in to leave a conference review.',
      needsSignIn: true,
    });
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });

  it('reads the event only after the session gate', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);

    const result = await submitEventReview('acme-2027', validInput);

    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.requirePageActor.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]
    );
    expect(mocks.reviewUpsert).not.toHaveBeenCalled();
  });
});
