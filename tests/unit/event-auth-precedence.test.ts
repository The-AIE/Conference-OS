/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createRequire } from 'node:module';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { isProtectedRouteFallback } from '@/lib/middleware/routes';
const mocks = vi.hoisted(() => ({ gate: vi.fn(), domain: vi.fn() }));
vi.mock('@/lib/middleware/event-access', () => ({ enforceEventAccess: mocks.gate }));
vi.mock('@/lib/middleware/custom-domain', () => ({ rewriteCustomDomainHost: mocks.domain }));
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
