/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createRequire } from 'node:module';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isProtectedRouteFallback } from '@/lib/middleware/routes';
const mocks = vi.hoisted(() => ({ gate: vi.fn(), domain: vi.fn(), event: vi.fn(), member: vi.fn(), authenticate: vi.fn(), user: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event }, eventMember: { findFirst: mocks.member } } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.member }));
vi.mock('@/lib/middleware/event-access', async (original) => ({ ...await original<typeof import('@/lib/middleware/event-access')>(), enforceEventAccess: mocks.gate }));
vi.mock('@/lib/middleware/custom-domain', () => ({ rewriteCustomDomainHost: mocks.domain }));
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({ authenticateRequest: mocks.authenticate, users: { getUser: mocks.user } }) }));
import { clerkIdentityProvider } from '@/lib/identity/clerk';
const { getEventMemberAccess } = await vi.importActual<typeof import('@/lib/event-member')>('@/lib/event-member');
const require = createRequire(import.meta.url);
const clerkPath = require.resolve('@clerk/nextjs/server');
const original = require.cache[clerkPath];
afterEach(() => {
  if (original) require.cache[clerkPath] = original;
  else delete require.cache[clerkPath];
  vi.unstubAllEnvs();
  vi.resetModules();
});
const paths = [
  '/organizer/events/gated', '/organizer/events/gated/crm/pipeline', '/organizer/events/gated/cfp',
  '/organizer/admin', '/reviewer', '/organizer/admin/integrations', '/organizer/admin/esp',
  '/organizer/events/gated/integrations', '/organizer/events/gated/esp', '/sponsor/onboarding/invite',
  '/dashboard', '/profile', '/promoter', '/speaker', '/checkin', '/setup',
  '/events/gated/me', '/events/gated/privacy', '/api/admin', '/api/comms', '/api/profile', '/api/meetup', '/api/inngest',
];
it.each([false, true])('preserves protected routes before event refusals or domain rewrites with Clerk=%s (#528)', async (configured) => {
  vi.stubEnv('CLERK_SECRET_KEY', configured ? 'configured' : '');
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', configured ? 'configured' : '');
  const denied = new Error('authentication required');
  const protect = vi.fn().mockRejectedValue(denied);
  const auth = Object.assign(vi.fn().mockResolvedValue({ userId: 'fixture' }), { protect });
  require.cache[clerkPath] = { exports: {
    createRouteMatcher: () => (req: NextRequest) => isProtectedRouteFallback(req.nextUrl.pathname),
    clerkMiddleware: (callback: (auth: unknown, req: NextRequest) => Promise<Response>) =>
      (req: NextRequest) => callback(auth, req),
  } } as NodeModule;
  vi.resetModules();
  const { default: middleware } = await import('@/middleware');
  for (const path of paths) for (const refuses of [false, true]) {
    mocks.gate.mockClear().mockResolvedValue(refuses ? new NextResponse(null, { status: 401 }) : null);
    mocks.domain.mockClear().mockResolvedValue(NextResponse.rewrite('https://conference.example/events/gated'));
    protect.mockClear();
    const req = new NextRequest(`https://conference.example${path}`);
    if (configured) {
      await expect(middleware(req), path).rejects.toBe(denied);
      expect(protect, path).toHaveBeenCalledOnce();
    } else {
      const response = await middleware(req);
      expect(response.status, path).toBe(307);
      expect(new URL(response.headers.get('location')!).pathname, path).toBe(path.startsWith('/organizer/events/') ? '/demo-preview' : '/setup-required');
    }
    expect(mocks.gate, path).not.toHaveBeenCalled();
    expect(mocks.domain, path).not.toHaveBeenCalled();
  }
  if (configured) {
    protect.mockResolvedValue(undefined);
    mocks.gate.mockResolvedValue(new NextResponse(null, { status: 401 }));
    expect((await middleware(new NextRequest('https://conference.example/events/gated/me'))).status).toBe(401);
    expect(mocks.gate).toHaveBeenCalledOnce();
  }
});

it('preserves Clerk renewal redirects and cookies before a private event decision (#528)', async () => {
  const real = await vi.importActual<typeof import('@/lib/middleware/event-access')>('@/lib/middleware/event-access');
  mocks.gate.mockImplementation(real.enforceEventAccess);
  mocks.domain.mockResolvedValue(null);
  vi.stubEnv('CLERK_SECRET_KEY', 'configured');
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'configured');
  const renewal = NextResponse.redirect('https://identity.example/renew');
  renewal.cookies.set('renewal', 'fixture', { httpOnly: true, secure: true });
  let handshake = true;
  mocks.member.mockResolvedValue(null);
  require.cache[clerkPath] = { exports: {
    createRouteMatcher: () => () => false,
    clerkMiddleware: (callback: (auth: unknown, req: NextRequest) => Promise<Response>) =>
      (req: NextRequest) => handshake ? renewal : callback({}, req),
  } } as NodeModule;
  mocks.event.mockClear().mockResolvedValue({ id: 'gated', slug: 'gated', status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'hash' });
  vi.resetModules();
  const { default: middleware } = await import('@/middleware');
  const request = new NextRequest('https://conference.example/api/events/gated/tickets/validate-discount');
  const response = await middleware(request);
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toBe('https://identity.example/renew');
  expect(response.headers.get('set-cookie')).toBe(renewal.headers.get('set-cookie'));
  expect(mocks.event).not.toHaveBeenCalled();
  handshake = false;
  expect((await middleware(request)).status).toBe(401);
  mocks.member.mockResolvedValue({ kind: 'member', clerkUserId: 'staff', eventMemberRole: 'ADMIN' });
  expect((await middleware(request)).status).toBe(200);
});

beforeEach(() => {
  vi.stubEnv('CLERK_SECRET_KEY', 'configured');
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'configured');
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: 'staff' }) });
  mocks.user.mockResolvedValue({ id: 'staff', publicMetadata: { role: 'attendee' } });
  mocks.member.mockResolvedValue({ id: 'membership', userId: 'staff', status: 'ACTIVE', role: 'ADMIN' });
});
it('authenticates the actual middleware request before resolving event-specific staff (#528)', async () => {
  const request = new Request('https://conference.example/events/gated');
  const access = await getEventMemberAccess('event', () => clerkIdentityProvider.resolveRequestActor!(request));
  expect(access).toMatchObject({ kind: 'member', clerkUserId: 'staff', eventMemberRole: 'ADMIN' });
  expect(mocks.authenticate).toHaveBeenCalledWith(request);
  expect(mocks.member.mock.calls.at(-1)?.[0].where).toEqual({ eventId: 'event', status: 'ACTIVE', OR: [{ userId: 'staff' }] });
  mocks.member.mockResolvedValue(null);
  expect(await getEventMemberAccess('other-event', () => clerkIdentityProvider.resolveRequestActor!(request))).toBeNull();
});
it('rejects anonymous, forged, unavailable, and mismatched identities (#528)', async () => {
  const request = new Request('https://conference.example/events/gated', { headers: { 'x-user-id': 'staff' } });
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: null }) });
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'unauthenticated' });
  mocks.authenticate.mockRejectedValue(new Error('unavailable'));
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'transient_error' });
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: 'staff' }) });
  mocks.user.mockResolvedValue({ id: 'different', publicMetadata: { role: 'admin' } });
  expect(await getEventMemberAccess('event', () => clerkIdentityProvider.resolveRequestActor!(request))).toBeNull();
  vi.stubEnv('CLERK_SECRET_KEY', '');
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'unconfigured' });
});
