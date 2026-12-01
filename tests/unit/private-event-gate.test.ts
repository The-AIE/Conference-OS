/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { readdirSync } from 'node:fs';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), headers: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.findUnique } } }));
vi.mock('next/headers', () => ({ headers: mocks.headers, cookies: vi.fn() }));
import middleware, { config, isProtectedRouteFallback } from '@/middleware';
import { enforceEventAccess } from '@/lib/middleware/event-access';
import { eventAccessCookieName, evaluateEventAccessGate, issueEventAccessToken } from '@/lib/event-access';
import { clientIpForEventAccess } from '@/lib/event-access-server';

beforeEach(() => {
  mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'current-hash' });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it.each(['/events/gated/schedule', '/events/gated/new-child', '/events/gated/export.csv'])('gates %s before rendering even with spoofed navigation headers', async (path) => {
  const req = new NextRequest(`http://localhost${path}`, { headers: {
    RSC: '1', 'x-pathname': '/events/gated/access', 'x-invoke-path': '/events/gated/access', 'next-url': '/events/gated/access',
  } });
  const res = await middleware(req);
  expect(res.status).toBe(307);
  expect(res.headers.get('location')).toContain('/events/gated/access');
  expect(res.headers.get('cache-control')).toBe('private, no-store');
});
it('lets only the exact access form bypass the gate', async () => {
  expect((await middleware(new NextRequest('http://localhost/events/gated/access'))).status).toBe(200);
  expect((await middleware(new NextRequest('http://localhost/events/gated/access/child'))).status).toBe(307);
});
it('invalidates a previously valid unlock after a password change', () => {
  const env = { EVENT_ACCESS_SECRET: 'unit-signing-key' };
  const token = issueEventAccessToken('gated', 'current-hash', Date.now(), env);
  expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'current-hash', cookieToken: token, env }).allowed).toBe(true);
  expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'rotated-hash', cookieToken: token, env }).allowed).toBe(false);
});
it.each([{ NODE_ENV: 'production' }, { NODE_ENV: 'test' }, { VERCEL_ENV: 'preview' }, {}])('refuses an unconfigured signing key outside explicit development: %j', (env) => {
  expect(() => issueEventAccessToken('gated', 'current-hash', Date.now(), env)).toThrow(/EVENT_ACCESS_SECRET/);
});
it('keys attempts on the platform address rather than a spoofed forwarding chain', async () => {
  mocks.headers.mockResolvedValue(new Headers({ 'x-vercel-forwarded-for': '192.0.2.10', 'x-forwarded-for': '192.0.2.99' }));
  expect(await clientIpForEventAccess()).toBe('192.0.2.10');
});

it('fails closed when the event lookup fails', async () => {
  mocks.findUnique.mockRejectedValue(new Error('database unavailable'));
  const res = await middleware(new NextRequest('http://localhost/events/gated/schedule'));
  expect(res.status).toBe(503);
  expect(await res.text()).toBe('');
});
it('allows published public events and denies private events without a password', async () => {
  for (const visibility of [null, 'PUBLIC', 'PRIVATE']) {
    mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility, accessPasswordHash: null });
    expect((await middleware(new NextRequest('http://localhost/events/open/schedule'))).status).toBe(visibility === 'PRIVATE' ? 404 : 200);
  }
});

// Enumerate the routing contract: any newly added event page/route is automatically checked.
const eventRoot = 'src/app/(public)/events/[eventSlug]';
const childPaths = readdirSync(eventRoot, { recursive: true, encoding: 'utf8' })
  .filter((file) => /(?:^|\/)(?:page|route)\.tsx?$/.test(file))
  .map((file) => `/events/gated/${file.replace(/(?:page|route)\.tsx?$/, '').replace(/\[[^/]+\]/g, 'child')}`)
  .filter((path) => path !== '/events/gated/access/');
it('covers every event page and route, including future additions, in the middleware matcher and gate (#528)', async () => {
  vi.stubEnv('EVENT_ACCESS_SECRET', 'unit-signing-key');
  const token = issueEventAccessToken('gated', 'current-hash');
  expect(childPaths.length).toBeGreaterThan(0);
  for (const path of [...childPaths, '/events/gated/future/export']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path }), path).toBe(true);
    expect((await middleware(new NextRequest(`http://localhost${path}`))).status, path).toBe(307);
    const request = new NextRequest(`http://localhost${path}`, {
      headers: { cookie: `${eventAccessCookieName('gated')}=${token}`, RSC: '1' },
    });
    expect(await enforceEventAccess(request), path).toBeNull();
    const unlocked = await middleware(request);
    // Attendee account pages still require Clerk after the event is unlocked.
    expect(unlocked.status, path).toBe(isProtectedRouteFallback(path) ? 307 : 200);
    expect(unlocked.headers.get('location') ?? '', path).not.toContain('/events/gated/access');
    if (!isProtectedRouteFallback(path)) expect(unlocked.headers.get('cache-control'), path).toBe('private, no-store');
  }
});
it('rejects stale and forged cookies at the middleware boundary (#528)', async () => {
  vi.stubEnv('EVENT_ACCESS_SECRET', 'unit-signing-key');
  for (const token of [issueEventAccessToken('gated', 'old-hash'), 'forged.cookie']) {
    const response = await middleware(new NextRequest('http://localhost/events/gated/schedule', {
      headers: { cookie: `${eventAccessCookieName('gated')}=${token}` },
    }));
    expect(response.status).toBe(307);
  }
});
it('gates custom-domain rewrites without caching the access redirect (#528)', async () => {
  for (const path of ['/', '/schedule']) {
    const response = await middleware(new NextRequest(`https://private.example${path}`, {
      headers: { host: 'private.example' },
    }));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://private.example/events/gated/access');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  }
});
it.each(['GET', 'POST'])('preserves public request headers and body for %s navigation and actions (#528)', async (method) => {
  mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null });
  const headers = { cookie: 'fixture=value', RSC: '1', 'next-router-prefetch': '1', 'next-action': 'fixture-action', 'content-type': 'text/plain' };
  for (const path of ['/events/open/register', '/api/events/open/notify', '/api/track']) {
    const request = new NextRequest(`http://localhost${path}`, { method, headers, ...(method === 'POST' ? { body: 'fixture body' } : {}) });
    const response = await middleware(request);
    expect(response.headers.get('x-middleware-next')).toBe('1');
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(`x-middleware-request-${name}`)).toBe(value);
    expect(await request.text()).toBe(method === 'POST' ? 'fixture body' : '');
  }
});
