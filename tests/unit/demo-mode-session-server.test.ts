/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cookieGet: vi.fn(),
  cookieDelete: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: mocks.cookieGet,
    delete: mocks.cookieDelete,
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.findUnique,
      findFirst: mocks.findFirst,
    },
  },
}));

import {
  isDemoPreviewStillEnabled,
  readDemoSessionCookies,
} from '@/lib/demo-mode-session-server';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_COOKIE_VALUE,
} from '@/lib/demo-mode';

function setCookies(session: string | undefined, eventSlug?: string | undefined) {
  mocks.cookieGet.mockImplementation((name: string) => {
    if (name === DEMO_SESSION_COOKIE && session !== undefined) {
      return { value: session };
    }
    if (name === DEMO_EVENT_SLUG_COOKIE && eventSlug !== undefined) {
      return { value: eventSlug };
    }
    return undefined;
  });
}

describe('readDemoSessionCookies (#1210)', () => {
  beforeEach(() => {
    mocks.cookieGet.mockReset();
    mocks.cookieDelete.mockReset();
    mocks.findUnique.mockReset();
    mocks.findFirst.mockReset();
  });

  it('cookie present + demo mode ON → active (banner shows)', async () => {
    setCookies(DEMO_SESSION_COOKIE_VALUE, 'ai-space-jam-2027');
    mocks.findUnique.mockResolvedValue({ demoMode: true });

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: true,
      eventSlug: 'ai-space-jam-2027',
    });
    expect(mocks.cookieDelete).not.toHaveBeenCalled();
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { slug: 'ai-space-jam-2027' },
      select: { demoMode: true },
    });
  });

  it('cookie present + demo mode OFF → inactive and cookies cleared (reported bug)', async () => {
    setCookies(DEMO_SESSION_COOKIE_VALUE, 'ai-space-jam-2027');
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: false,
      eventSlug: null,
    });
    expect(mocks.cookieDelete).toHaveBeenCalledWith(DEMO_SESSION_COOKIE);
    expect(mocks.cookieDelete).toHaveBeenCalledWith(DEMO_EVENT_SLUG_COOKIE);
  });

  it('no cookie → inactive (banner hidden)', async () => {
    setCookies(undefined);

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: false,
      eventSlug: null,
    });
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.cookieDelete).not.toHaveBeenCalled();
  });

  it('cookie without event slug + any demoMode event → active', async () => {
    setCookies(DEMO_SESSION_COOKIE_VALUE);
    mocks.findFirst.mockResolvedValue({ id: 'evt-1' });

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: true,
      eventSlug: null,
    });
  });

  it('cookie without event slug + no demoMode events → inactive and cleared', async () => {
    setCookies(DEMO_SESSION_COOKIE_VALUE);
    mocks.findFirst.mockResolvedValue(null);

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: false,
      eventSlug: null,
    });
    expect(mocks.cookieDelete).toHaveBeenCalledWith(DEMO_SESSION_COOKIE);
  });

  it('missing event for cookie slug → inactive and cleared', async () => {
    setCookies(DEMO_SESSION_COOKIE_VALUE, 'gone-event');
    mocks.findUnique.mockResolvedValue(null);

    await expect(readDemoSessionCookies()).resolves.toEqual({
      active: false,
      eventSlug: null,
    });
    expect(mocks.cookieDelete).toHaveBeenCalled();
  });
});

describe('isDemoPreviewStillEnabled', () => {
  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.findFirst.mockReset();
  });

  it('requires demoMode true for a concrete slug', async () => {
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    await expect(isDemoPreviewStillEnabled('demo-event')).resolves.toBe(true);

    mocks.findUnique.mockResolvedValue({ demoMode: false });
    await expect(isDemoPreviewStillEnabled('demo-event')).resolves.toBe(false);
  });

  it('without slug, requires at least one demoMode event', async () => {
    mocks.findFirst.mockResolvedValue({ id: 'x' });
    await expect(isDemoPreviewStillEnabled(null)).resolves.toBe(true);

    mocks.findFirst.mockResolvedValue(null);
    await expect(isDemoPreviewStillEnabled(null)).resolves.toBe(false);
  });
});

describe('#387 — cookie alone never grants access shape', () => {
  it('readDemoSessionCookies stays inactive when the cookie event is non-demo', async () => {
    // Mirrors requireAdminOrDemoEvent: demoMode must be confirmed in DB;
    // a present cookie against a non-demo event is not an active session.
    setCookies(DEMO_SESSION_COOKIE_VALUE, 'private-event');
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const session = await readDemoSessionCookies();
    expect(session.active).toBe(false);
    // The pure cookie parser would still say "truthy" — the paired reader must not.
    const { isDemoSessionCookieActive } = await import('@/lib/demo-mode');
    expect(isDemoSessionCookieActive(DEMO_SESSION_COOKIE_VALUE)).toBe(true);
    expect(session.active).not.toBe(
      isDemoSessionCookieActive(DEMO_SESSION_COOKIE_VALUE)
    );
  });
});
