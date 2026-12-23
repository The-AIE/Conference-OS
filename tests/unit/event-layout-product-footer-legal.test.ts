/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * A product footer on an event page keeps the same legal list the public
 * layout renders for that variant when no SITE legal rows are saved.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParentSiteFooter } from '@/components/parent-site-footer';
import { DEFAULT_SITE_FOOTER_LEGAL_LINKS } from '@/lib/nav-items';

const mocks = vi.hoisted(() => ({
  event: vi.fn(),
  navItems: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: async () => ({
    get: (name: string) => (name === 'x-pathname' ? '/' : null),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/events/demo',
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

vi.mock('next/script', () => ({ default: () => null }));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.event },
    navItem: { findMany: mocks.navItems },
  },
}));

vi.mock('@/lib/public-brand', () => ({
  eventSlugFromPathname: () => '',
  emptyPublicBrand: (eventSlug: string) => ({ eventSlug }),
  getPublicBrand: async () => ({ eventSlug: '' }),
  getPublicFamilyNav: async () => null,
}));

vi.mock('@/lib/homepage-campaign-server', () => ({
  loadHomepageCampaignState: async () => null,
}));

vi.mock('@/lib/site-announcement-public', () => ({
  getPublicSiteAnnouncement: async () => null,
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

vi.mock('@/lib/organization', () => ({
  getOrganization: async () => ({ name: 'Example Conf' }),
}));

vi.mock('@/lib/event-theme-css', () => ({
  resolveEventThemeCss: () => ({ css: '', fontKey: 'geist' }),
}));

vi.mock('@/components/demo-discovery', () => ({
  DemoOptInBanner: () => createElement('div', null, 'Demo opt-in'),
  DemoRoleSelector: () => null,
}));

vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: async () => ({ active: false, eventSlug: null }),
}));

vi.mock('@/lib/logger', () => ({ logWarn: vi.fn() }));

vi.mock('@/lib/event-access-server', () => ({
  isEventAccessPath: async () => false,
  resolveEventAccessGate: async () => ({ allowed: true }),
}));

vi.mock('@/app/(public)/public-layout-client', () => ({
  default: () => null,
}));

import PublicLayout from '@/app/(public)/layout';
import EventPublicLayout from '@/app/(public)/events/[eventSlug]/layout';

const PRODUCT = {
  presentation: 'compact',
  footer: { variant: 'product', useOnEventPages: true },
};

function writeChrome(value: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'event-product-legal-'));
  const path = join(dir, 'chrome.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function legalPairs(html: string): { href: string; label: string }[] {
  const block = html.match(/data-testid="site-footer-legal"[^>]*>([\s\S]*?)<\/ul>/);
  if (!block) return [];
  return [...block[1].matchAll(/href="([^"]+)"[^>]*>([^<]+)/g)].map((match) => ({
    href: decodeHtml(match[1]),
    label: decodeHtml(match[2].trim()),
  }));
}

describe('event product footer legal links match the public layout', () => {
  const previous = process.env.SITE_CHROME_CONFIG;

  afterEach(() => {
    if (previous === undefined) delete process.env.SITE_CHROME_CONFIG;
    else process.env.SITE_CHROME_CONFIG = previous;
  });

  it.each(['PRIVATE', 'PUBLIC'])('demo opt-in agrees with eligibility for %s (#528)', async (visibility) => {
    mocks.navItems.mockResolvedValue([]);
    mocks.event.mockResolvedValue({ id: 'event', name: 'Event', demoMode: true, visibility, features: null, pageConfig: {} });
    const html = renderToStaticMarkup(await EventPublicLayout({ children: null, params: Promise.resolve({ eventSlug: 'event' }) }));
    expect(html.includes('Demo opt-in')).toBe(visibility === 'PUBLIC');
  });

  it('keeps the product legal list on event pages when no SITE legal rows are saved', async () => {
    process.env.SITE_CHROME_CONFIG = writeChrome(PRODUCT);
    mocks.navItems.mockResolvedValue([]);
    mocks.event.mockResolvedValue({
      id: 'evt_example',
      name: 'Example Conf',
      logoUrl: null,
      xHandle: null,
      linkedinUrl: null,
      websiteUrl: null,
      demoMode: false,
      visibility: 'PUBLIC',
      accessPasswordHash: null,
      themePrimaryColor: null,
      themeAccentColor: null,
      themeDarkBg: null,
      themeFont: null,
      themeButtonStyle: null,
      features: null,
      gaMeasurementId: null,
      metaPixelId: null,
      linkedinPartnerId: null,
      customHeadScripts: null,
      pageConfig: { logoUrl: null },
    });

    const publicElement = await PublicLayout({ children: 'Page' });
    const publicHtml = renderToStaticMarkup(
      createElement(ParentSiteFooter, {
        isBroadside: false,
        chrome: publicElement.props.siteChrome,
        columns: publicElement.props.siteFooterColumns,
        legalLinks: publicElement.props.siteFooterLegal,
        blurb: publicElement.props.footerBlurb,
        regionLine: publicElement.props.footerRegionLine,
      }),
    );
    const eventElement = await EventPublicLayout({
      children: 'Event page' as ReactNode,
      params: Promise.resolve({ eventSlug: 'example-conf' }),
    });
    const eventHtml = renderToStaticMarkup(eventElement);

    const expected = DEFAULT_SITE_FOOTER_LEGAL_LINKS.map((link) => ({
      href: link.href,
      label: link.label,
    }));
    const publicPairs = legalPairs(publicHtml);
    expect(publicHtml).not.toContain('data-footer-variant="brand"');
    expect(publicPairs).toEqual(expected);
    expect(eventHtml).toContain('data-testid="public-footer"');
    expect(eventHtml).not.toContain('data-footer-variant="brand"');
    expect(eventHtml).not.toContain('data-testid="event-public-footer"');
    expect(legalPairs(eventHtml)).toEqual(publicPairs);
  });
});
