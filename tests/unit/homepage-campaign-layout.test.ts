/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  pathname: '/',
  getPublicBrand: vi.fn(),
  loadHomepageCampaignState: vi.fn(),
  getPublicSiteAnnouncement: vi.fn(async (): Promise<unknown> => null),
}));

vi.mock('@/lib/public-event-access', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/public-event-access')>(),
  resolvePublicEventAccess: async () => ({ ok: true }),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({
    get: (name: string) => (name === 'x-pathname' ? mocks.pathname : null),
  }),
}));

vi.mock('@/lib/public-brand', () => ({
  eventSlugFromPathname: (pathname: string) =>
    /^\/events\/([^/]+)/.exec(pathname)?.[1] ?? '',
  emptyPublicBrand: (eventSlug: string) => ({ eventSlug }),
  getPublicBrand: mocks.getPublicBrand,
}));

vi.mock('@/lib/homepage-campaign-server', () => ({
  loadHomepageCampaignState: mocks.loadHomepageCampaignState,
}));

vi.mock('@/lib/nav-items-query', () => ({
  getSiteFooterOverride: async () => null,
  getSiteFooterLegalLinks: async () => [],
  getSiteFooterLegalOverride: async () => null,
}));

vi.mock('@/lib/site-announcement-public', () => ({
  getPublicSiteAnnouncement: () => mocks.getPublicSiteAnnouncement(),
}));

vi.mock('@/lib/organization-root-branding', () => ({
  getCachedOrgRootBranding: async () => ({
    faviconUrl: null,
    name: null,
    tagline: null,
    blurb: null,
    location: null,
  }),
}));

vi.mock('@/app/(public)/public-layout-client', () => ({
  default: () => null,
}));

import PublicLayout from '@/app/(public)/layout';

const phase = Object.freeze({
  key: 'tickets',
  label: 'Tickets available',
  startsAt: '2026-09-15T12:00:00.000Z',
  primaryCta: Object.freeze({
    text: 'Join updates',
    href: '#subscribe',
    external: false,
  }),
  secondaryCta: null,
  showKeys: Object.freeze([]),
  hideKeys: Object.freeze([]),
});

describe('public layout homepage campaign handoff', () => {
  it('passes the exact cached phase object to the root homepage header', async () => {
    mocks.pathname = '/';
    mocks.getPublicBrand.mockResolvedValue({ eventSlug: '' });
    mocks.loadHomepageCampaignState.mockResolvedValue({ phase });

    const element = await PublicLayout({ children: 'Homepage' });

    expect(mocks.loadHomepageCampaignState).toHaveBeenCalledOnce();
    expect(element.props.initialHomepageCampaignPhase).toBe(phase);
  });

  it.each(['/news', '/about', '/events/helios']) (
    'does not emit a homepage phase into the header on %s',
    async (pathname) => {
      vi.clearAllMocks();
      mocks.pathname = pathname;
      mocks.getPublicBrand.mockResolvedValue({
        eventSlug: pathname.startsWith('/events/') ? 'helios' : '',
      });

      const element = await PublicLayout({ children: 'Other page' });

      expect(mocks.loadHomepageCampaignState).not.toHaveBeenCalled();
      expect(element.props.initialHomepageCampaignPhase).toBeNull();
    },
  );

  it('hands the cached site announcement to the shell, and null when there is none', async () => {
    const announcement = { enabled: true, headline: 'Hello' };
    mocks.pathname = '/news';
    mocks.getPublicBrand.mockResolvedValue({ eventSlug: '' });
    mocks.getPublicSiteAnnouncement.mockResolvedValueOnce(announcement);
    expect((await PublicLayout({ children: 'x' })).props.announcement).toBe(announcement);

    mocks.getPublicSiteAnnouncement.mockResolvedValueOnce(null);
    expect((await PublicLayout({ children: 'x' })).props.announcement).toBeNull();
  });
});
