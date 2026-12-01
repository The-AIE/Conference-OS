/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createRequire } from 'node:module';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ event: vi.fn(), member: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.member }));
const require = createRequire(import.meta.url);
const clerkPath = require.resolve('@clerk/nextjs/server');
const original = require.cache[clerkPath];
afterEach(() => {
  if (original) require.cache[clerkPath] = original;
  else delete require.cache[clerkPath];
  vi.unstubAllEnvs();
  vi.resetModules();
});
it('preserves Clerk renewal redirects and cookies before a private event decision (#528)', async () => {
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
