/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #965 finding 2 — saveCommPreferencesAction (token-authorized, up to
 * 90-day lifetime) had no rate limiting and no `assertNotBot()`. Proves
 * both are now wired in and the gate short-circuits before any DB write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertPublicActionRateLimit: vi.fn(),
  getCurrentUser: vi.fn(),
  verifyPreferenceToken: vi.fn(),
  upsertCommPreference: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: mocks.assertPublicActionRateLimit,
}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/twilio', () => ({ normalizePhone: vi.fn((p: string) => p) }));
vi.mock('@/lib/comm-preferences', () => ({
  COMM_CATEGORIES: ['event', 'marketing'],
  COMM_CHANNELS: ['email', 'sms'],
  isCommCategory: vi.fn().mockReturnValue(true),
  isCommChannel: vi.fn().mockReturnValue(true),
  isValidCommEmail: vi.fn().mockReturnValue(true),
  normalizeCommEmail: vi.fn((e: string) => e.trim().toLowerCase()),
  upsertCommPreference: mocks.upsertCommPreference,
  verifyPreferenceToken: mocks.verifyPreferenceToken,
}));

import { saveCommPreferencesAction } from '../../src/app/(public)/preferences/actions';

const VALID_INPUT = {
  token: 'tok-1',
  updates: [{ channel: 'email' as const, category: 'marketing' as const, optedIn: false }],
};

describe('saveCommPreferencesAction (#965 rate-limit + bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'jane@example.com' });
    mocks.upsertCommPreference.mockResolvedValue({ ok: true });
  });

  it('rejects a rate-limited request before the bot gate or any DB write', async () => {
    mocks.assertPublicActionRateLimit.mockResolvedValue({
      ok: false,
      error: 'rate limited',
    });

    const result = await saveCommPreferencesAction(VALID_INPUT);

    expect(result).toEqual({ success: false, error: 'rate limited' });
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.upsertCommPreference).not.toHaveBeenCalled();
  });

  it('rejects a bot-classified request before any DB write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await saveCommPreferencesAction(VALID_INPUT);

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.upsertCommPreference).not.toHaveBeenCalled();
  });

  it('proceeds past both gates when rate limit and BotID both allow the request', async () => {
    const result = await saveCommPreferencesAction(VALID_INPUT);

    expect(mocks.assertPublicActionRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.upsertCommPreference).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ success: true });
  });
});
