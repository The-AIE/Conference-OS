/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  getSiteHeaderNav: vi.fn(),
  getEventHeaderNavOverride: vi.fn(),
  viewerHoldsEventTicket: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.viewerHoldsEventTicket.mockResolvedValue(false);
});

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: { findFirst: mocks.organizationFindFirst },
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findMany: mocks.ticketTypeFindMany },
  },
}));

vi.mock('@/lib/nav-items-query', () => ({
  getSiteHeaderNav: mocks.getSiteHeaderNav,
  getEventHeaderNavOverride: mocks.getEventHeaderNavOverride,
}));

// #1231: brand path may import the workshop ticket helper; keep unit tests free of auth.
vi.mock('@/lib/workshop-access-server', () => ({
  viewerHoldsEventTicket: mocks.viewerHoldsEventTicket,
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
      externalTicketUrl: 'https://www.eventbrite.com/test-event',
      status: 'PUBLISHED',
      endDate: new Date(Date.now() + 86_400_000),
      features: {},
      cfpOpen: false,
    });
    mocks.getEventHeaderNavOverride.mockResolvedValue(null);

    const response = await GET(makeRequest('test-event'));
    const cacheControl = response.headers.get('Cache-Control');

    // Pin the exact directive set, not just a numeric ceiling: a bare
    // max-age ceiling would silently pass if stale-while-revalidate were
    // reintroduced (which extends the real worst case past max-age) or if
    // `public` were dropped. The organizer-controlled register-CTA
    // destination lives in this payload (externalTicketUrl/registerCta/
    // showRegisterCta/cfpOpen), so its cache must stay short and exact.
    expect(cacheControl).toBe('public, max-age=5');

    const body = await response.json();
    expect(body.externalTicketUrl).toBe('https://www.eventbrite.com/test-event');
    expect(body.registerCta).toEqual({
      href: 'https://www.eventbrite.com/test-event',
      external: true,
      label: 'Register',
    });
  });

  it('still allows the site-level (no-slug) branch its longer cache', async () => {
    mocks.organizationFindFirst.mockResolvedValue({
      name: 'Test Org',
      markSvgUrl: null,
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

  it('selects and exposes the preferred organization mark through the existing logoUrl payload', async () => {
    mocks.organizationFindFirst.mockResolvedValue({
      name: 'Test Org',
      markSvgUrl: ' /brand/vector-mark.svg ',
      logoUrl: '/brand/logo.png',
    });
    mocks.getSiteHeaderNav.mockResolvedValue([]);

    const response = await GET(makeRequest());

    expect(mocks.organizationFindFirst).toHaveBeenCalledWith({
      select: { name: true, markSvgUrl: true, logoUrl: true },
    });
    await expect(response.json()).resolves.toMatchObject({
      name: 'Test Org',
      logoUrl: '/brand/vector-mark.svg',
    });
  });

  it('falls back from a blank vector mark to the organization logo, then null', async () => {
    mocks.getSiteHeaderNav.mockResolvedValue([]);
    mocks.organizationFindFirst.mockResolvedValueOnce({
      name: 'Test Org',
      markSvgUrl: '  ',
      logoUrl: '/brand/logo.png',
    });

    await expect((await GET(makeRequest())).json()).resolves.toMatchObject({
      logoUrl: '/brand/logo.png',
    });

    mocks.organizationFindFirst.mockResolvedValueOnce({
      name: 'Test Org',
      markSvgUrl: null,
      logoUrl: null,
    });
    await expect((await GET(makeRequest())).json()).resolves.toMatchObject({
      logoUrl: null,
    });
  });

  it('leaves event branding scoped to the event logo', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_2',
      name: 'Event Brand',
      logoUrl: '/events/event-brand.svg',
      slug: 'event-brand',
      ticketSaleOpen: false,
      externalTicketUrl: null,
      status: 'PUBLISHED',
      endDate: new Date(Date.now() + 86_400_000),
      features: {},
      cfpOpen: false,
    });
    mocks.getEventHeaderNavOverride.mockResolvedValue(null);

    await expect((await GET(makeRequest('event-brand'))).json()).resolves.toMatchObject({
      name: 'Event Brand',
      logoUrl: '/events/event-brand.svg',
    });
  });
});
