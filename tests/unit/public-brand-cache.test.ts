/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  it('does not cache the event-slug branch across visibility or password changes', async () => {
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

    expect(cacheControl).toBe('private, no-store');

    const body = await response.json();
    expect(body.externalTicketUrl).toBe('https://www.eventbrite.com/test-event');
    expect(body.registerCta).toEqual({
      href: 'https://www.eventbrite.com/test-event',
      external: true,
      label: 'Register',
    });
  });

  it('normalizes whitespace and keeps unknown-slug registry errors (#528)', async () => {
    mocks.organizationFindFirst.mockResolvedValue({ name: 'Organization' });
    mocks.getSiteHeaderNav.mockResolvedValue([]);
    expect((await GET(makeRequest('  '))).status).toBe(200);
    mocks.eventFindUnique.mockResolvedValue(null);
    const response = await GET(makeRequest(' missing '));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found', code: 'ERR_API_002' });
    expect(mocks.eventFindUnique.mock.calls.at(-1)?.[0].where.slug).toBe('missing');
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
