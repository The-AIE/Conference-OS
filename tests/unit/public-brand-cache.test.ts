/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  getSiteHeaderNav: vi.fn(),
  getEventHeaderNavOverride: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: { findFirst: mocks.organizationFindFirst },
    event: { findUnique: mocks.eventFindUnique },
  },
}));

vi.mock('@/lib/nav-items-query', () => ({
  getSiteHeaderNav: mocks.getSiteHeaderNav,
  getEventHeaderNavOverride: mocks.getEventHeaderNavOverride,
}));

import { GET } from '../../src/app/api/public/brand/route';

function makeRequest(slug?: string) {
  const url = slug
    ? `http://localhost/api/public/brand?slug=${encodeURIComponent(slug)}`
    : 'http://localhost/api/public/brand';
  return new NextRequest(url);
}

describe('GET /api/public/brand cache headers (#784 follow-up)', () => {
  it('caches the event-slug branch briefly, not for a full minute', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_1',
      name: 'Test Event',
      logoUrl: null,
      slug: 'test-event',
      ticketSaleOpen: true,
      externalTicketUrl: 'https://luma.com/test-event',
      status: 'PUBLISHED',
      endDate: new Date(Date.now() + 86_400_000),
      features: {},
      cfpOpen: false,
    });
    mocks.getEventHeaderNavOverride.mockResolvedValue(null);

    const response = await GET(makeRequest('test-event'));
    const cacheControl = response.headers.get('Cache-Control');

    // Pin the exact directive set, not just a numeric ceiling — a Devin
    // review of the original fix pointed out that a numeric-only assertion
    // would silently pass if `stale-while-revalidate` were reintroduced
    // (which extends the real worst-case staleness past max-age) or if
    // `public` were dropped. The organizer-controlled register-CTA
    // destination lives in this payload (externalTicketUrl/registerCta/
    // showRegisterCta/cfpOpen) — the old `public, max-age=60` let the nav
    // keep serving a pre-change CTA for up to a full minute after the
    // organizer's save already revalidated the hero/register pages
    // elsewhere; deliberately no stale-while-revalidate here, so the worst
    // case is bounded exactly at max-age.
    expect(cacheControl).toBe('public, max-age=5');

    const body = await response.json();
    expect(body.externalTicketUrl).toBe('https://luma.com/test-event');
    expect(body.registerCta).toEqual({
      href: 'https://luma.com/test-event',
      external: true,
    });
  });

  it('still allows the site-level (no-slug) branch its longer cache', async () => {
    mocks.organizationFindFirst.mockResolvedValue({
      name: 'Test Org',
      logoUrl: null,
    });
    mocks.getSiteHeaderNav.mockResolvedValue([]);

    const response = await GET(makeRequest());
    const cacheControl = response.headers.get('Cache-Control');

    // Site-level branding (org name/logo/nav) changes far less often than an
    // in-flight organizer decision on a specific event, so it keeps a longer
    // cache window — this test pins that intentional difference. Safe only
    // because this branch's registerCta/showRegisterCta/cfpOpen are always
    // null/false/false (see the route's own comment on this branch) — if
    // that ever changes, this assertion should too.
    expect(cacheControl).toBe('public, max-age=60');
  });
});
