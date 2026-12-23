/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParentSiteFooter } from '@/components/parent-site-footer';

const legal = vi.hoisted(() => ({
  slug: '',
  access: vi.fn(),
  brand: vi.fn(async (eventSlug: string) => ({ eventSlug })),
  product: [{ href: '/terms', label: 'Terms of Service' }],
  saved: null as { href: string; label: string }[] | null,
}));

vi.mock('@/lib/public-event-access', () => ({ resolvePublicEventAccess: legal.access }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({
    get: (name: string) => (name === 'x-pathname' ? '/' : null),
  }),
}));

vi.mock('@/lib/public-brand', () => ({
  eventSlugFromPathname: () => legal.slug,
  emptyPublicBrand: (eventSlug: string) => ({ eventSlug }),
  getPublicBrand: legal.brand,
}));

vi.mock('@/lib/homepage-campaign-server', () => ({
  loadHomepageCampaignState: async () => null,
}));

vi.mock('@/lib/nav-items-query', () => ({
  getSiteFooterOverride: async () => null,
  getSiteFooterLegalLinks: async () => legal.product,
  getSiteFooterLegalOverride: async () => legal.saved,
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

vi.mock('@/app/(public)/public-layout-client', () => ({
  default: () => null,
}));

import PublicLayout from '@/app/(public)/layout';

const BRAND = {
  presentation: 'brand',
  footer: {
    variant: 'brand',
    copyrightHolder: 'Example Org',
    defaultLegal: [{ label: 'Install privacy', href: '/install-privacy' }],
  },
};

function writeChrome(value: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'footer-legal-'));
  const path = join(dir, 'chrome.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

describe('public layout legal links follow the footer variant', () => {
  const previous = process.env.SITE_CHROME_CONFIG;

  it('does not serialize an inaccessible event brand into the SSR shell (#528)', async () => {
    legal.slug = 'private-event';
    legal.access.mockResolvedValue({ ok: false, status: 401 });
    const layout = await PublicLayout({ children: null });
    expect(layout.props.initialBrand).toEqual({ eventSlug: '' });
    expect(legal.brand).toHaveBeenCalledWith('', expect.anything());
  });

  afterEach(() => {
    legal.saved = null;
    legal.slug = '';
    legal.brand.mockClear();
    if (previous === undefined) delete process.env.SITE_CHROME_CONFIG;
    else process.env.SITE_CHROME_CONFIG = previous;
  });

  async function footerHtml(): Promise<string> {
    const element = await PublicLayout({ children: 'Page' });
    return renderToStaticMarkup(
      createElement(ParentSiteFooter, {
        isBroadside: false,
        chrome: element.props.siteChrome,
        legalLinks: element.props.siteFooterLegal,
      }),
    );
  }

  it('uses footer.defaultLegal for a brand footer when no SITE legal rows are saved', async () => {
    process.env.SITE_CHROME_CONFIG = writeChrome(BRAND);
    legal.saved = null;
    legal.slug = '';
    legal.brand.mockClear();
    const element = await PublicLayout({ children: 'Page' });
    expect(element.props.siteFooterLegal).toBeNull();
    const html = await footerHtml();
    expect(html).toContain('data-footer-variant="brand"');
    expect(html).toContain('Install privacy');
    expect(html).toContain('href="/install-privacy"');
    expect(html).not.toContain('Terms of Service');
  });

  it('keeps an explicit brand legal list, including an empty one', async () => {
    process.env.SITE_CHROME_CONFIG = writeChrome(BRAND);
    legal.saved = [];
    const element = await PublicLayout({ children: 'Page' });
    expect(element.props.siteFooterLegal).toEqual([]);
    const html = await footerHtml();
    expect(html).not.toContain('Install privacy');
    expect(html).not.toContain('Terms of Service');

    legal.saved = [{ href: '/saved-policy', label: 'Saved policy' }];
    const saved = await PublicLayout({ children: 'Page' });
    expect(saved.props.siteFooterLegal).toEqual(legal.saved);
    const savedHtml = renderToStaticMarkup(
      createElement(ParentSiteFooter, {
        isBroadside: false,
        chrome: saved.props.siteChrome,
        legalLinks: saved.props.siteFooterLegal,
      }),
    );
    expect(savedHtml).toContain('Saved policy');
    expect(savedHtml).not.toContain('Install privacy');
  });

  it('keeps the product legal list when the footer variant is product', async () => {
    process.env.SITE_CHROME_CONFIG = writeChrome({ presentation: 'compact' });
    legal.saved = null;
    legal.slug = '';
    legal.brand.mockClear();
    const element = await PublicLayout({ children: 'Page' });
    expect(element.props.siteFooterLegal).toEqual(legal.product);
    const html = await footerHtml();
    expect(html).not.toContain('data-footer-variant="brand"');
    expect(html).toContain('Terms of Service');
    expect(html).toContain('href="/terms"');
  });
});
