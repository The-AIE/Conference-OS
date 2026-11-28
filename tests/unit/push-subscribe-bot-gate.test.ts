/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  findUniquePushSubscription: vi.fn(),
  deleteManyPushSubscriptions: vi.fn(),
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

vi.mock('@/lib/db', () => ({
  prisma: {
    pushSubscription: {
      findUnique: mocks.findUniquePushSubscription,
      deleteMany: mocks.deleteManyPushSubscriptions,
    },
  },
}));

vi.mock('@/lib/push-subscriptions', () => ({
  upsertPushSubscription: mocks.upsertPushSubscription,
  deletePushSubscriptionByEndpoint: mocks.deletePushSubscriptionByEndpoint,
  asPushSubscriptionDb: mocks.asPushSubscriptionDb,
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));

import { NextRequest } from 'next/server';
import { DELETE, POST } from '../../src/app/api/push/subscribe/route';

function makeRequest(body: unknown) {
  return new NextRequest('https://app.example/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeDeleteRequest(body: unknown) {
  return new NextRequest('https://app.example/api/push/subscribe', {
    method: 'DELETE',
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
    expect(json).toEqual({ ok: true });
  });

  it('conceals an ownership refusal behind the normal success response', async () => {
    mocks.upsertPushSubscription.mockResolvedValue({
      ok: false,
      reason: 'not_owner',
    });

    const response = await POST(makeRequest(VALID_BODY));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('still returns 503 (web push not configured) before ever reaching the bot gate', async () => {
    mocks.isWebPushConfigured.mockReturnValue(false);

    const res = await POST(makeRequest(VALID_BODY));

    expect(res.status).toBe(503);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/push/subscribe ownership (#472)', () => {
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
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'owner@example.com' });
    mocks.deletePushSubscriptionByEndpoint.mockResolvedValue(1);
  });

  it('conceals an email ownership mismatch as a no-op', async () => {
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'attacker@example.com' });
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: 'owner@example.com',
      clerkUserId: null,
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner', token: 'attacker-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });

  it('conceals an empty stored email as a no-op', async () => {
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: '',
      clerkUserId: null,
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/unowned', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });

  it('conceals a Clerk ownership mismatch as a no-op', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_attacker',
      email: 'shared@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: 'shared@example.com',
      clerkUserId: 'user_owner',
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });

  it('does not treat an endpoint alone as deletion authorization', async () => {
    mocks.verifyPreferenceToken.mockReturnValue(null);

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(401);
    expect(mocks.findUniquePushSubscription).not.toHaveBeenCalled();
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });

  it('allows the owner with the same non-null Clerk id', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_owner',
      email: 'current@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: 'old@example.com',
      clerkUserId: 'user_owner',
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(mocks.deletePushSubscriptionByEndpoint).toHaveBeenCalledWith(
      'https://push.example/owner',
      expect.anything()
    );
  });

  it('allows the same verified email when the stored row has no Clerk id', async () => {
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: ' Owner@Example.com ',
      clerkUserId: null,
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(mocks.deletePushSubscriptionByEndpoint).toHaveBeenCalledTimes(1);
  });

  it('returns the same no-op response when the endpoint does not exist', async () => {
    mocks.findUniquePushSubscription.mockResolvedValue(null);

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/missing', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });

  it('does not delete when ownership changes before the conditional write', async () => {
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: 'owner@example.com',
      clerkUserId: null,
    });
    // A concurrent update transfers the endpoint after the ownership read.
    // The ownership-scoped delete therefore matches no rows.
    mocks.deleteManyPushSubscriptions.mockResolvedValue({ count: 0 });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/raced', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deleteManyPushSubscriptions).toHaveBeenCalledWith({
      where: {
        endpoint: 'https://push.example/raced',
        OR: [
          {
            clerkUserId: null,
            email: 'owner@example.com',
          },
        ],
      },
    });
  });

  it('blocks the POST takeover and the attacker still cannot DELETE the victim row', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_attacker',
      email: 'attacker@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);
    mocks.upsertPushSubscription.mockResolvedValue({
      ok: false,
      reason: 'not_owner',
    });
    mocks.findUniquePushSubscription.mockResolvedValue({
      email: 'victim@example.com',
      clerkUserId: 'user_victim',
    });

    const postResponse = await POST(
      makeRequest({
        endpoint: 'https://push.example/victim',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
      })
    );
    const deleteResponse = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/victim' })
    );

    expect(postResponse.status).toBe(200);
    expect(await postResponse.json()).toEqual({ ok: true });
    expect(deleteResponse.status).toBe(200);
    expect(await deleteResponse.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.deletePushSubscriptionByEndpoint).not.toHaveBeenCalled();
  });
});
