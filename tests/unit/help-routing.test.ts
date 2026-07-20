/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireRole: mocks.requireRole }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  redirect: mocks.redirect,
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
  it('allows only the help index and one guide segment when Clerk is absent', async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    vi.resetModules();
    const { default: middleware, isPublicRouteFallback } = await import('../../src/middleware');

    for (const pathname of ['/help', '/help/attendee']) {
      expect(isPublicRouteFallback(pathname)).toBe(true);
      const response = await middleware(new NextRequest(`http://localhost${pathname}`));
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }

    for (const pathname of ['/helpful', '/helpdesk/private', '/help/attendee/private', '/dashboard/help']) {
      expect(isPublicRouteFallback(pathname)).toBe(false);
      const response = await middleware(new NextRequest(`http://localhost${pathname}`));
      expect(response.headers.get('location')).toBe('http://localhost/setup-required');
    }
  });

  it('keeps the legacy organizer URL authenticated before redirecting to shared content', async () => {
    mocks.requireRole.mockResolvedValue('user_admin');
    await OrganizerDocsPage();
    expect(mocks.requireRole).toHaveBeenCalledWith('admin');
    expect(mocks.redirect).toHaveBeenCalledWith('/help/organizer');
  });
});
