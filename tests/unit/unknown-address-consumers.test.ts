/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetRateLimitForTests } from '@/lib/rate-limit';
import { MARKETING_CONSENT_KEY } from '@/lib/marketing-consent-contract';
import type * as Auth from '@/lib/api-auth';
import type * as PublicAccess from '@/lib/public-event-access';
import type * as Bot from '@/lib/bot-protection';
import type * as WebPush from '@/lib/web-push';
import type * as Demo from '@/lib/demo-mode-guard';
import type * as Logger from '@/lib/logger';

const state = vi.hoisted(() => ({ logs: vi.fn() }));
vi.mock('@/lib/logger', async original => ({
  ...await original<typeof Logger>(),
  createLogger: () => ({ info: state.logs, warn: state.logs, error: state.logs, debug: state.logs }),
}));
vi.mock('@/lib/db', () => ({ prisma: { session: { findFirst: async () => null } } }));
vi.mock('@/lib/api-auth', async original => ({ ...await original<typeof Auth>(),
  validateApiKey: async () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/public-event-access', async original => ({ ...await original<typeof PublicAccess>(),
  requirePublicEventAccess: async () => ({ ok: true, event: { id: 'event' } }),
}));
vi.mock('@/lib/demo-mode-guard', async original => ({ ...await original<typeof Demo>(),
  checkDemoEventBySlug: async () => ({ rejected: false }),
}));
vi.mock('@/lib/bot-protection', async original => ({ ...await original<typeof Bot>(),
  assertNotBot: async () => ({ ok: true }),
}));
vi.mock('@/lib/web-push', async original => ({ ...await original<typeof WebPush>(),
  isWebPushConfigured: () => true,
}));

beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', undefined);
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  vi.stubEnv('RATE_LIMIT_BACKEND', 'memory');
  _resetRateLimitForTests();
  state.logs.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); _resetRateLimitForTests(); });

// Real handlers and limiter. Invalid business input still reaches its ordinary
// validation/auth response until the IP quota is exhausted; no IP prerequisite.
const cases = [
  ['contact', () => import('@/app/api/public/contact/route'), 'POST', 5, 200, { website: 'trap' }],
  ['subscribe', () => import('@/app/api/subscribe/route'), 'POST', 5, 200, { website: 'trap' }],
  ['not-found', () => import('@/app/api/public/not-found/route'), 'POST', 60, 204, {}],
  ['report-problem', () => import('@/app/api/public/report-problem/route'), 'POST', 10, 422, {}],
  ['track', () => import('@/app/api/track/route'), 'POST', 60, 204, {}],
  ['push subscribe', () => import('@/app/api/push/subscribe/route'), 'POST', 20, 422, null],
  ['discount', () => import('@/app/api/events/[eventSlug]/tickets/validate-discount/route'), 'GET', 20, 422, null],
  ['media download', () => import('@/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route'), 'GET', 20, 404, null],
  ['notify', () => import('@/app/api/events/[eventSlug]/notify/route'), 'POST', 20, 200, { website: 'trap' }],
  ['invoice PDF', () => import('@/app/api/invoices/[token]/pdf/route'), 'GET', 20, 404, null],
  ['CSAT GET', () => import('@/app/api/support/csat/[token]/route'), 'GET', 5, 307, null],
  ['CSAT POST', () => import('@/app/api/support/csat/[token]/route'), 'POST', 5, 422, {}],
  ['session reviews', () => import('@/app/api/v1/events/[slug]/sessions/[id]/reviews/route'), 'POST', 10, 404, {}],
  ['scholarships', () => import('@/app/api/v1/events/[slug]/scholarships/route'), 'POST', 20, 401, {}],
] as const;

it.each(cases)('%s shares its unknown-address budget across missing and forged headers', async (_name, load, method, limit, status, body) => {
  const route = await load();
  const handler = route[method as keyof typeof route] as unknown as (
    req: NextRequest, context: { params: Promise<{ eventSlug: string; slug: string; id: string; token: string; accessToken: string }> }
  ) => Promise<Response>;
  for (let i = 1; i <= limit + 1; i++) {
    const headers = new Headers({ 'content-type': 'application/json', cookie: `${MARKETING_CONSENT_KEY}=granted` });
    if (i % 2) for (const name of ['x-forwarded-for', 'x-vercel-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'forwarded']) {
      headers.set(name, `203.0.113.${i}`);
    }
    const response = await handler(new NextRequest('https://example.test/api/test', {
      method, headers, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }), { params: Promise.resolve({ eventSlug: 'event', slug: 'event', id: 'session', token: 'short', accessToken: 'short' }) });
    expect(response.status).toBe(i <= limit ? status : 429);
    if (i > limit) expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  }
  expect(JSON.stringify(state.logs.mock.calls)).not.toContain('203.0.113.');
});
