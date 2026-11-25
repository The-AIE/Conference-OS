/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #791 round 2 review, BLOCKER finding: the media approval-queue page used
 * `requireAdminOrDemoEvent`, which admits ANY visitor carrying a
 * client-writable demo-mode session cookie whenever `Event.demoMode` is
 * true. Applicant email + narrative fields are PII (#95 spirit) — a real
 * event holding real applicant data could later be flipped into demo mode,
 * at which point any visitor with the demo cookie could read the queue.
 * The page must be `requireAdmin`-only, with no demo-mode carve-out at all,
 * matching the gate the approve/deny actions already use
 * (media-registration-approve-auth.test.ts).
 */

import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
  readDemoSessionCookies: vi.fn(),
  eventFindUnique: vi.fn(),
  mediaCount: vi.fn(),
  mediaFindMany: vi.fn(),
  mediaGroupBy: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  // Present so a regression that reintroduces the import doesn't just fail
  // to resolve the module — we can assert it was never called instead.
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: mocks.readDemoSessionCookies,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    mediaRegistration: {
      count: mocks.mediaCount,
      findMany: mocks.mediaFindMany,
      groupBy: mocks.mediaGroupBy,
    },
    ticketType: { findMany: vi.fn().mockResolvedValue([]) },
    registration: { groupBy: vi.fn().mockResolvedValue([]) },
  },
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/media/media-client',
  () => ({
    default: () => createElement('div', { 'data-testid': 'media-client' }),
  })
);

import MediaRegistrationsPage from '../../src/app/(admin)/organizer/events/[slug]/media/page';

describe('Media approval-queue page authorization (#791 round 2, BLOCKER)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('gates on requireAdmin only and never calls requireAdminOrDemoEvent', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_1',
      name: 'Test Conf',
      slug: 'test-conf',
    });
    mocks.mediaCount.mockResolvedValue(0);
    mocks.mediaFindMany.mockResolvedValue([]);
    mocks.mediaGroupBy.mockResolvedValue([]);

    await MediaRegistrationsPage({
      params: Promise.resolve({ slug: 'test-conf' }),
      searchParams: Promise.resolve({}),
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireAdminOrDemoEvent).not.toHaveBeenCalled();
  });

  it('rejects a demo-mode visitor: an active demo-preview session cookie plus demoMode=true must NOT grant access to this PII queue', async () => {
    // Simulates exactly the bypass shape the old `requireAdminOrDemoEvent`
    // gate exploited: demoMode true + an opted-in demo cookie. requireAdmin
    // (the ONLY gate this page calls now) has no demo carve-out at all, so
    // it must reject regardless of these signals.
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: 'test-conf',
    });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_1',
      name: 'Test Conf',
      slug: 'test-conf',
      demoMode: true,
    });
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));

    await expect(
      MediaRegistrationsPage({
        params: Promise.resolve({ slug: 'test-conf' }),
        searchParams: Promise.resolve({}),
      })
    ).rejects.toThrow('redirect unauthorized');

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.requireAdminOrDemoEvent).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    // The gate ran before any PII (applications) was ever read from the DB.
    expect(mocks.mediaCount).not.toHaveBeenCalled();
    expect(mocks.mediaFindMany).not.toHaveBeenCalled();
    expect(mocks.mediaGroupBy).not.toHaveBeenCalled();
  });
});
