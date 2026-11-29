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
  asPushSubscriptionDb: vi.fn((db: unknown) => db),
  assertNotBot: vi.fn(),
  executeRawPushSubscriptions: vi.fn(),
}));

const deleteRows = new Map<
  string,
  { endpoint: string; email: string | null; clerkUserId: string | null }
>();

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
    $executeRaw: mocks.executeRawPushSubscriptions,
  },
}));

vi.mock('@/lib/push-subscriptions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/push-subscriptions')>(
    '@/lib/push-subscriptions'
  );
  return {
    upsertPushSubscription: mocks.upsertPushSubscription,
    asPushSubscriptionDb: mocks.asPushSubscriptionDb,
    deleteOwnedPushSubscription: actual.deleteOwnedPushSubscription,
  };
});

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

  it.each([
    ['email', { ...VALID_BODY, email: null }],
    ['token', { ...VALID_BODY, token: null }],
  ])('treats a null %s as absent', async (field, body) => {
    if (field === 'token') {
      mocks.getCurrentUser.mockResolvedValue({
        id: 'user_owner',
        email: 'owner@example.com',
      });
    }

    const response = await POST(makeRequest(body));

    expect(response.status).toBe(200);
    expect(mocks.upsertPushSubscription).toHaveBeenCalledTimes(1);
  });

  it('lets a signed-in caller claim an unlinked row for their own email', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_owner',
      email: 'Owner@Example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);

    const response = await POST(
      makeRequest({
        endpoint: 'https://push.example/own',
        keys: { p256dh: 'p256dh', auth: 'auth' },
        token: undefined,
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.upsertPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'owner@example.com',
        clerkUserId: 'user_owner',
        claimUnlinkedClerkId: true,
      }),
      expect.anything()
    );
  });

  it('does not let a forwarded preferences token claim an unlinked row for the signed-in Clerk id', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_attacker',
      email: 'attacker@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'victim@example.com' });

    const response = await POST(
      makeRequest({
        endpoint: 'https://push.example/unlinked',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        token: 'victim-token',
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.upsertPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'victim@example.com',
        clerkUserId: 'user_attacker',
        claimUnlinkedClerkId: false,
      }),
      expect.anything()
    );
  });

  it('keeps Clerk ownership when a Clerk-only caller uses a token for another email', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_owner',
      email: undefined,
    });
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'forwarded@example.com' });

    const response = await POST(
      makeRequest({
        endpoint: 'https://push.example/clerk-token',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        token: 'forwarded-token',
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.upsertPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'forwarded@example.com',
        clerkUserId: 'user_owner',
        claimUnlinkedClerkId: false,
      }),
      expect.anything()
    );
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

  it('does not report success when a subscribe write stays unresolved', async () => {
    mocks.upsertPushSubscription.mockResolvedValue({
      ok: false,
      reason: 'persistence_failure',
    });

    const response = await POST(makeRequest(VALID_BODY));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      code: 'ERR_API_004',
      error: 'Internal server error',
    });
  });

  it.each([
    ['POST', () => POST(makeRequest({ ...VALID_BODY, endpoint: 123 }))],
    ['DELETE', () => DELETE(makeDeleteRequest({ endpoint: 123, token: 'tok-1' }))],
  ])('returns 422 for a non-string endpoint on %s', async (_method, request) => {
    const response = await request();

    expect(response.status).toBe(422);
    expect(mocks.upsertPushSubscription).not.toHaveBeenCalled();
    expect(mocks.executeRawPushSubscriptions).not.toHaveBeenCalled();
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
    deleteRows.clear();
    deleteRows.set('https://push.example/owner', {
      endpoint: 'https://push.example/owner',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
    deleteRows.set('https://push.example/owner-secondary', {
      endpoint: 'https://push.example/owner-secondary',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
    deleteRows.set('https://push.example/unowned', {
      endpoint: 'https://push.example/unowned',
      email: '',
      clerkUserId: null,
    });
    deleteRows.set('https://push.example/raced', {
      endpoint: 'https://push.example/raced',
      email: 'new-owner@example.com',
      clerkUserId: 'user_new_owner',
    });
    deleteRows.set('https://push.example/victim', {
      endpoint: 'https://push.example/victim',
      email: 'victim@example.com',
      clerkUserId: 'user_victim',
    });
    mocks.executeRawPushSubscriptions.mockImplementation(async (query) => {
      const values = query.values as unknown[];
      const text = (query.strings as string[]).join(' ');
      if (!/WHERE\s+"endpoint"\s*=\s+AND\s*\(/.test(text)) {
        throw new Error('DELETE must conjoin endpoint and ownership predicates');
      }
      const endpoint = String(values[0]);
      const row = deleteRows.get(endpoint);
      const clerkCompared = text.includes('"clerkUserId" =');
      const emailCompared = text.includes('lower(btrim');
      const clerkUserId = clerkCompared ? String(values[1]) : null;
      const email = emailCompared ? String(values.at(-1)) : null;
      const owns = row != null && (
        (clerkUserId !== null && clerkUserId !== '' && row.clerkUserId === clerkUserId) ||
        (
          email !== null &&
          email.trim() !== '' &&
          row.email?.trim().toLowerCase() === email.trim().toLowerCase()
        )
      );
      if (!row || !owns) return 0;
      deleteRows.delete(endpoint);
      return 1;
    });
  });

  it('conceals an email ownership mismatch as a no-op', async () => {
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'attacker@example.com' });
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner', token: 'attacker-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
    expect(deleteRows.has('https://push.example/owner')).toBe(true);
  });

  it('conceals an empty stored email as a no-op', async () => {
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/unowned', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
    expect(deleteRows.has('https://push.example/unowned')).toBe(true);
  });

  it('conceals a Clerk ownership mismatch as a no-op', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_attacker',
      email: 'shared@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
    expect(deleteRows.has('https://push.example/owner')).toBe(true);
  });

  it('does not treat an endpoint alone as deletion authorization', async () => {
    mocks.verifyPreferenceToken.mockReturnValue(null);

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(401);
    expect(mocks.executeRawPushSubscriptions).not.toHaveBeenCalled();
  });

  it('allows the owner with the same non-null Clerk id', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_owner',
      email: 'current@example.com',
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/owner')).toBe(false);
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('deletes only the requested endpoint when one owner has two endpoints', async () => {
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/owner')).toBe(false);
    expect(deleteRows.has('https://push.example/owner-secondary')).toBe(true);
  });

  it.each([
    ['email', { endpoint: 'https://push.example/owner', token: 'owner-token', email: null }],
    ['token', { endpoint: 'https://push.example/owner', token: null }],
  ])('treats a null %s as absent', async (field, body) => {
    if (field === 'token') {
      mocks.getCurrentUser.mockResolvedValue({
        id: 'user_owner',
        email: 'owner@example.com',
      });
    }

    const response = await DELETE(makeDeleteRequest(body));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
  });

  it('keeps Clerk delete ownership when a Clerk-only caller uses a token for another email', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_owner',
      email: undefined,
    });
    mocks.verifyPreferenceToken.mockReturnValue({ email: 'forwarded@example.com' });

    const response = await DELETE(
      makeDeleteRequest({
        endpoint: 'https://push.example/owner',
        token: 'forwarded-token',
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/owner')).toBe(false);
  });

  it('ignores unrelated invalid fields when deleting an owned endpoint', async () => {
    const response = await DELETE(
      makeDeleteRequest({
        endpoint: 'https://push.example/owner',
        token: 'owner-token',
        registrationId: 123,
        keys: 'unused',
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/owner')).toBe(false);
  });

  it('allows a preference token to delete a Clerk-linked row with the same email', async () => {
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/owner', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/owner')).toBe(false);
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('returns the same no-op response when the endpoint does not exist', async () => {
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/missing', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
    expect(deleteRows.has('https://push.example/missing')).toBe(false);
  });

  it('does not delete when ownership changes before the conditional write', async () => {
    // This is what the former ownership read would have observed. A
    // concurrent update transfers the endpoint before the conditional write,
    // so the ownership-scoped delete matches no rows.
    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/raced', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 0 });
    expect(deleteRows.has('https://push.example/raced')).toBe(true);
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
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
    expect(mocks.executeRawPushSubscriptions).toHaveBeenCalledTimes(1);
    expect(deleteRows.has('https://push.example/victim')).toBe(true);
  });

  it('deletes a stored owner email case- and whitespace-insensitively', async () => {
    deleteRows.set('https://push.example/legacy-email', {
      endpoint: 'https://push.example/legacy-email',
      email: ' Owner@Example.com',
      clerkUserId: 'user_owner',
    });

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/legacy-email', token: 'owner-token' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/legacy-email')).toBe(false);
  });

  it('lets a Clerk-only owner delete and refresh their own subscription', async () => {
    deleteRows.set('https://push.example/clerk-only', {
      endpoint: 'https://push.example/clerk-only',
      email: 'stored@example.com',
      clerkUserId: 'user_clerk_only',
    });
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_clerk_only',
      email: undefined,
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);

    const refresh = await POST(
      makeRequest({
        endpoint: 'https://push.example/clerk-only',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
      })
    );
    expect(refresh.status).toBe(200);
    expect(mocks.upsertPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        email: undefined,
        clerkUserId: 'user_clerk_only',
        claimUnlinkedClerkId: false,
      }),
      expect.anything()
    );

    const response = await DELETE(
      makeDeleteRequest({ endpoint: 'https://push.example/clerk-only' })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, removed: 1 });
    expect(deleteRows.has('https://push.example/clerk-only')).toBe(false);
    const query = mocks.executeRawPushSubscriptions.mock.calls[0][0] as {
      strings: string[];
    };
    expect(query.strings.join(' ')).not.toContain('lower(btrim');
    expect(query.strings.join(' ')).toContain('"clerkUserId" =');
  });

  it('does not let a Clerk-only caller delete another id or an email-only row', async () => {
    deleteRows.set('https://push.example/other-clerk', {
      endpoint: 'https://push.example/other-clerk',
      email: null,
      clerkUserId: 'user_other',
    });
    deleteRows.set('https://push.example/email-only', {
      endpoint: 'https://push.example/email-only',
      email: 'owner@example.com',
      clerkUserId: null,
    });
    deleteRows.set('https://push.example/empty-email', {
      endpoint: 'https://push.example/empty-email',
      email: '',
      clerkUserId: null,
    });
    deleteRows.set('https://push.example/null-email', {
      endpoint: 'https://push.example/null-email',
      email: null,
      clerkUserId: null,
    });
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_clerk_only',
      email: undefined,
    });
    mocks.verifyPreferenceToken.mockReturnValue(null);

    for (const endpoint of [
      'https://push.example/other-clerk',
      'https://push.example/email-only',
      'https://push.example/empty-email',
      'https://push.example/null-email',
    ]) {
      const response = await DELETE(makeDeleteRequest({ endpoint }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, removed: 0 });
      expect(deleteRows.has(endpoint)).toBe(true);
    }
  });
});
