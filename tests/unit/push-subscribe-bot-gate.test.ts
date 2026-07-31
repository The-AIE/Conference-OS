/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 item 4 / #965 finding 3 — POST /api/push/subscribe accepted a
 * signed-in-or-preference-token identity and upserted a push subscription
 * with no rate-limit-adjacent BotID check. Proves the gate is now wired in
 * and short-circuits before identity resolution or any DB write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkRateLimitPreset: vi.fn(),
  clientIpFromRequest: vi.fn(() => '203.0.113.10'),
  rateLimitResponse: vi.fn(
    () => new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 }),
  ),
  isWebPushConfigured: vi.fn(() => true),
  getCurrentUser: vi.fn(),
  verifyPreferenceToken: vi.fn(),
  isValidCommEmail: vi.fn(() => true),
  normalizeCommEmail: vi.fn((e: string) => e.trim().toLowerCase()),
  upsertPushSubscription: vi.fn(),
  deletePushSubscriptionByEndpoint: vi.fn(),
  asPushSubscriptionDb: vi.fn((db: unknown) => db),
  assertNotBot: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimitPreset: mocks.checkRateLimitPreset,
  clientIpFromRequest: mocks.clientIpFromRequest,
  rateLimitResponse: mocks.rateLimitResponse,
}));

vi.mock('@/lib/web-push', () => ({
  isWebPushConfigured: mocks.isWebPushConfigured,
}));

vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));

vi.mock('@/lib/comm-preferences', () => ({
  isValidCommEmail: mocks.isValidCommEmail,
  normalizeCommEmail: mocks.normalizeCommEmail,
  verifyPreferenceToken: mocks.verifyPreferenceToken,
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));

vi.mock('@/lib/push-subscriptions', () => ({
  upsertPushSubscription: mocks.upsertPushSubscription,
  deletePushSubscriptionByEndpoint: mocks.deletePushSubscriptionByEndpoint,
  asPushSubscriptionDb: mocks.asPushSubscriptionDb,
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));

import { NextRequest } from 'next/server';
import { POST } from '../../src/app/api/push/subscribe/route';

function makeRequest(body: unknown) {
  return new NextRequest('https://app.example/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  endpoint: 'https://push.example/ep1',
  keys: { p256dh: 'p256dh', auth: 'auth' },
  token: 'tok-1',
};

describe('POST /api/push/subscribe (#963 item 4 / #965 finding 3 bot gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRateLimitPreset.mockResolvedValue({
      allowed: true,
      remaining: 10,
      resetAt: Date.now() + 60_000,
      limit: 10,
    });
    mocks.isWebPushConfigured.mockReturnValue(true);
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'jane@example.com' });
    mocks.upsertPushSubscription.mockResolvedValue({ ok: true, id: 'sub_1' });
  });

  it('rejects a rate-limited request before the bot gate or any identity/DB work', async () => {
    mocks.checkRateLimitPreset.mockResolvedValue({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      limit: 10,
    });

    const res = await POST(makeRequest(VALID_BODY));

    expect(res.status).toBe(429);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.upsertPushSubscription).not.toHaveBeenCalled();
  });

  it('rejects a bot-classified request before any identity resolution or DB write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const res = await POST(makeRequest(VALID_BODY));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe('blocked');
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.verifyPreferenceToken).not.toHaveBeenCalled();
    expect(mocks.upsertPushSubscription).not.toHaveBeenCalled();
  });

  it('proceeds past both gates when rate limit and BotID both allow the request', async () => {
    const res = await POST(makeRequest(VALID_BODY));
    const json = await res.json();

    expect(mocks.checkRateLimitPreset).toHaveBeenCalledTimes(1);
    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.upsertPushSubscription).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: true, id: 'sub_1' });
  });

  it('still returns 503 (web push not configured) before ever reaching the bot gate', async () => {
    mocks.isWebPushConfigured.mockReturnValue(false);

    const res = await POST(makeRequest(VALID_BODY));

    expect(res.status).toBe(503);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });
});
