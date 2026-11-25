/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  assertPublicActionRateLimit: vi.fn(),
  getCurrentUser: vi.fn(),
  requirePageActor: vi.fn(),
  requireAuth: vi.fn(),
  recordShareIntent: vi.fn(),
  headers: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: state.assertPublicActionRateLimit,
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: state.getCurrentUser,
  requirePageActor: state.requirePageActor,
  requireAuth: state.requireAuth,
}));

vi.mock('@/lib/referral', () => ({
  ensureReferral: vi.fn(),
  isReferralChannel: (channel: string) =>
    channel === 'linkedin' ||
    channel === 'x' ||
    channel === 'facebook' ||
    channel === 'link',
  recordShareIntent: state.recordShareIntent,
}));

vi.mock('next/headers', () => ({
  headers: state.headers,
}));

import { shareEventIntent } from '../../src/app/(public)/events/[eventSlug]/share-actions';

const INPUT = {
  eventId: 'event_1',
  eventSlug: 'summit',
  channel: 'link',
};

const ALLOWED_KEYS = [
  'code',
  'karmaAwarded',
  'ok',
  'platformUrl',
  'signedIn',
  'trackedUrl',
];

beforeEach(() => {
  vi.clearAllMocks();
  state.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  state.getCurrentUser.mockResolvedValue({
    id: 'user_1',
    email: 'signer@example.com',
  });
  state.headers.mockResolvedValue(
    new Headers({ host: 'example.test', 'x-forwarded-proto': 'https' })
  );
  state.recordShareIntent.mockResolvedValue({
    ok: true,
    trackedUrl: 'https://example.test/events/summit?ref=CODE1',
    platformUrl: 'https://platform.example/share',
    code: 'CODE1',
    karmaAwarded: true,
    anonymous: false,
    referrerEmail: 'victim@example.com',
  });
});

describe('shareEventIntent public allowlist', () => {
  it('returns only the share fields and drops referrerEmail', async () => {
    const result = await shareEventIntent(INPUT);

    expect(Object.keys(result).sort()).toEqual(ALLOWED_KEYS);
    expect(result).toEqual({
      ok: true,
      trackedUrl: 'https://example.test/events/summit?ref=CODE1',
      platformUrl: 'https://platform.example/share',
      code: 'CODE1',
      karmaAwarded: true,
      signedIn: true,
    });
    expect(JSON.stringify(result)).not.toContain('victim@example.com');
    expect(JSON.stringify(result)).not.toContain('signer@example.com');
    expect(state.requireAuth).not.toHaveBeenCalled();
    expect(state.requirePageActor).not.toHaveBeenCalled();
    expect(state.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(state.recordShareIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        clerkUserId: 'user_1',
        eventId: 'event_1',
        channel: 'link',
      })
    );
    expect(state.assertPublicActionRateLimit.mock.invocationCallOrder[0]).toBeLessThan(
      state.getCurrentUser.mock.invocationCallOrder[0]
    );
    expect(state.getCurrentUser.mock.invocationCallOrder[0]).toBeLessThan(
      state.recordShareIntent.mock.invocationCallOrder[0]
    );
  });

  it('lets an anonymous caller through with an untracked result and no karma', async () => {
    state.getCurrentUser.mockResolvedValue(null);
    state.recordShareIntent.mockResolvedValue({
      ok: true,
      trackedUrl: 'https://example.test/events/summit',
      platformUrl: null,
      code: null,
      karmaAwarded: false,
      anonymous: true,
      referrerEmail: 'victim@example.com',
    });

    const result = await shareEventIntent(INPUT);

    expect(Object.keys(result).sort()).toEqual(ALLOWED_KEYS);
    expect(result).toEqual({
      ok: true,
      trackedUrl: 'https://example.test/events/summit',
      platformUrl: null,
      code: null,
      karmaAwarded: false,
      signedIn: false,
    });
    expect(JSON.stringify(result)).not.toContain('victim@example.com');
    expect(state.recordShareIntent).toHaveBeenCalledWith(
      expect.objectContaining({ clerkUserId: null })
    );
    expect(state.requireAuth).not.toHaveBeenCalled();
    expect(state.requirePageActor).not.toHaveBeenCalled();
  });

  it('does not record a share when the rate limit denies the request', async () => {
    state.assertPublicActionRateLimit.mockResolvedValue({
      ok: false,
      error: 'slow down',
    });

    const result = await shareEventIntent(INPUT);

    expect(result).toEqual({ ok: false, error: 'slow down' });
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:share-intent',
      'publicForm'
    );
    expect(state.recordShareIntent).not.toHaveBeenCalled();
    expect(state.getCurrentUser).not.toHaveBeenCalled();
  });

  it('is marked public for the event share control', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/events/[eventSlug]/share-actions.ts'),
      'utf8'
    );
    const marker = source
      .slice(0, source.indexOf('export async function shareEventIntent'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(
      '// server-action-guard: public — public event share control on /events/[eventSlug] calls assertPublicActionRateLimit; anonymous callers get an untracked URL and no karma'
    );
    expect(source).not.toContain('requireAuth(');
  });
});
