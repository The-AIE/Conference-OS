/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as BotProtection from '@/lib/bot-protection';
import type * as PublicEventAccess from '@/lib/public-event-access';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as chat } from '@/app/api/support/chat/route';
import { validateApiKey } from '@/lib/api-auth';
import { POST as register } from '@/app/api/oauth/register/route';
import { POST as token } from '@/app/api/oauth/token/route';
import { _resetRateLimitForTests } from '@/lib/rate-limit';

const state = vi.hoisted(() => ({ botCalls: 0 }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: async () => ({ id: 'event', agentEnabled: true }) } } }));
vi.mock('@/lib/bot-protection', async (importOriginal) => ({
  ...await importOriginal<typeof BotProtection>(),
  assertNotBot: async () => { state.botCalls++; return { ok: false, error: 'blocked' }; },
}));
vi.mock('@/lib/public-event-access', async (importOriginal) => ({
  ...await importOriginal<typeof PublicEventAccess>(),
  requirePublicEventAccess: async () => ({ ok: true }),
}));

// These requests fail before OAuth services or database access. Keep the real
// HTTP handlers and limiter so a spoofed address cannot silently reset a budget.
beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  vi.stubEnv('RATE_LIMIT_BACKEND', 'memory');
  _resetRateLimitForTests();
});
afterEach(() => { vi.unstubAllEnvs(); _resetRateLimitForTests(); });

function request(index: number) {
  return new NextRequest('https://example.test/api/oauth/register', {
    method: 'POST', body: 'null', headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `203.0.113.${index}`,
      'x-vercel-forwarded-for': `198.51.100.${index}`,
      'x-real-ip': `192.0.2.${index}`,
    },
  });
}

it('keeps the API-key failure budget when every request forges a different address', async () => {
  for (let i = 1; i <= 21; i++) {
    const response = await validateApiKey(request(i), 'events:read');
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(i <= 20 ? 401 : 429);
  }
});

it.each([
  ['registration', register, 20],
  ['token', token, 30],
] as const)('keeps the OAuth %s budget when forwarding headers rotate', async (_name, handler, limit) => {
  for (let i = 1; i <= limit + 1; i++) {
    expect((await handler(request(i))).status).toBe(i <= limit ? 400 : 429);
  }
});

it('keeps the support-chat spend budget across forged addresses before downstream work', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'configured-for-unit-test');
  state.botCalls = 0;
  for (let i = 1; i <= 16; i++) {
    const response = await chat(new NextRequest('https://example.test/api/support/chat', {
      method: 'POST', headers: request(i).headers,
      body: JSON.stringify({ eventSlug: 'event', message: 'What time does registration open?' }),
    }));
    expect(response.status).toBe(i <= 15 ? 403 : 429);
  }
  expect(state.botCalls).toBe(15);
});
