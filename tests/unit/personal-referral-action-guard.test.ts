/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — getOrCreatePersonalReferralLink awaits
 * requirePageActor before ensureReferral. A signed-out caller does not
 * create a referral row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  getCurrentUser: vi.fn(),
  ensureReferral: vi.fn(),
  headers: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requirePageActor: mocks.requirePageActor,
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/referral', () => ({
  ensureReferral: mocks.ensureReferral,
  isReferralChannel: (channel: string) => channel === 'link',
  recordShareIntent: vi.fn(),
  buildTrackedShareUrl: (base: string, code: string) => `${base}?ref=${code}`,
}));

vi.mock('next/headers', () => ({
  headers: mocks.headers,
}));

import { getOrCreatePersonalReferralLink } from '../../src/app/(public)/events/[eventSlug]/share-actions';

const INPUT = { eventId: 'event_1', eventSlug: 'acme-2027' };

describe('getOrCreatePersonalReferralLink session gate (#387)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePageActor.mockResolvedValue({ id: 'user_1' });
    mocks.headers.mockResolvedValue(
      new Headers({ host: 'example.test', 'x-forwarded-proto': 'https' })
    );
    mocks.ensureReferral.mockResolvedValue({
      code: 'ref_1',
      clicks: 0,
      conversions: 0,
    });
  });

  it('refuses a signed-out caller before creating a referral', async () => {
    mocks.requirePageActor.mockResolvedValue(null);

    const result = await getOrCreatePersonalReferralLink(INPUT);

    expect(result).toEqual({
      ok: false,
      error: 'Sign in to get a personal referral link',
    });
    expect(mocks.requirePageActor).toHaveBeenCalledWith(
      '/events/acme-2027/register'
    );
    expect(mocks.ensureReferral).not.toHaveBeenCalled();
    expect(mocks.headers).not.toHaveBeenCalled();
  });

  it('does not create a referral when the session gate throws', async () => {
    mocks.requirePageActor.mockRejectedValue(new Error('NEXT_REDIRECT'));

    const result = await getOrCreatePersonalReferralLink(INPUT);

    expect(result).toEqual({
      ok: false,
      error: 'Sign in to get a personal referral link',
    });
    expect(mocks.ensureReferral).not.toHaveBeenCalled();
  });

  it('creates the referral only after the session gate', async () => {
    const result = await getOrCreatePersonalReferralLink(INPUT);

    expect(result).toEqual({
      ok: true,
      code: 'ref_1',
      url: 'https://example.test/events/acme-2027/register?ref=ref_1',
      clicks: 0,
      conversions: 0,
    });
    expect(mocks.requirePageActor.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.ensureReferral.mock.invocationCallOrder[0]
    );
    expect(mocks.ensureReferral).toHaveBeenCalledWith({
      referrerClerkId: 'user_1',
      eventId: 'event_1',
      channel: 'link',
    });
  });
});
