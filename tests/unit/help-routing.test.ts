/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireAdmin: vi.fn(),
  requireAuthorized: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireRole: mocks.requireRole,
  requireAdmin: mocks.requireAdmin,
}));
// Organizer docs page uses the authz spine (requireAuthorized), not requireAdmin.
vi.mock('@/lib/authz', () => ({
  requireAuthorized: mocks.requireAuthorized,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  ...(await importOriginal<typeof import('next/navigation')>()),
  redirect: mocks.redirect,
}));
vi.mock('@/lib/mcp-server', () => ({
  listMcpCapabilities: () => [],
  groupMcpCapabilitiesByAccess: () => ({ read: [], write: [] }),
}));

import OrganizerDocsPage from '../../src/app/(admin)/organizer/docs/page';

const originalClerkSecret = process.env.CLERK_SECRET_KEY;
const originalClerkPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

afterEach(() => {
  vi.clearAllMocks();
  if (originalClerkSecret === undefined) delete process.env.CLERK_SECRET_KEY;
  else process.env.CLERK_SECRET_KEY = originalClerkSecret;
  if (originalClerkPublishable === undefined) delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  else process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = originalClerkPublishable;
  vi.resetModules();
});

describe('help route boundaries', () => {
  it('allows help routes through; unknown paths 404-fallthrough; dashboard stays gated', async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    vi.resetModules();
    const {
      default: middleware,
      isPublicRouteFallback,
      isProtectedRouteFallback,
    } = await import('../../src/middleware');

    for (const pathname of ['/help', '/help/attendee']) {
      expect(isPublicRouteFallback(pathname)).toBe(true);
      const response = await middleware(new NextRequest(`http://localhost${pathname}`));
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }

    // #385: unknown / mistyped paths fall through to Next (not setup-required
    // or sign-in). Only known protected prefixes redirect when Clerk is absent.
    for (const pathname of ['/helpful', '/helpdesk/private', '/help/attendee/private']) {
      expect(isProtectedRouteFallback(pathname)).toBe(false);
      expect(isPublicRouteFallback(pathname)).toBe(true);
      const response = await middleware(new NextRequest(`http://localhost${pathname}`));
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.get('location')).toBeNull();
    }

    for (const pathname of ['/dashboard/help', '/dashboard']) {
      expect(isProtectedRouteFallback(pathname)).toBe(true);
      const response = await middleware(new NextRequest(`http://localhost${pathname}`));
      expect(response.headers.get('location')).toBe('http://localhost/setup-required');
    }
  });

  it('gates the organizer docs page behind admin auth', async () => {
    // The legacy /organizer/docs URL now serves the MCP capability reference
    // (feat(docs) #281) instead of redirecting to /help/organizer. The route
    // must stay admin-gated: it awaits requireAuthorized("organizer:docs")
    // before rendering and never leaks content by redirecting elsewhere.
    mocks.requireAuthorized.mockResolvedValue('user_admin');
    const result = await OrganizerDocsPage();
    expect(mocks.requireAuthorized).toHaveBeenCalledWith('organizer:docs');
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(result).toBeTruthy();
  });
});
