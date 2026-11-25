/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ParentSiteFooter } from '@/components/parent-site-footer';
import { chromeGroupIsCurrent, ParentSiteBrandShell } from '@/components/parent-site-brand-bar';
import { neutralSiteChrome, parseSiteChrome, type SiteChromeConfig } from '@/lib/site-chrome-config';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode }) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  return { ...actual, preload: () => undefined };
});

function brandChrome(): SiteChromeConfig {
  return parseSiteChrome({
    presentation: 'brand',
    header: {
      logo: { src: '/brand/mark.png', alt: 'Example' },
      groups: [
        {
          label: 'Calendar',
          activeWhen: { pathEquals: ['/past-events'], pathPrefix: ['/events/'] },
          children: [{ label: 'Directory', href: '/' }],
        },
      ],
      updatesCta: { label: 'Get updates', href: '/updates' },
      utilities: [{ label: 'News', href: 'https://news.example', presentation: 'text' }],
    },
    footer: {
      variant: 'brand',
      copyrightHolder: 'Example Org',
      producedByLabel: 'Produced by',
      defaultBlurb: 'Default blurb',
      defaultRegion: 'Default region',
      defaultColumns: [{ label: 'Conference', children: [{ label: 'About', href: '/about' }] }],
      defaultLegal: [{ label: 'Privacy', href: '/privacy' }],
      partners: [{ href: 'https://partner.example', src: '/sponsors/partner.svg', alt: 'Partner', imageClass: 'h-7' }],
    },
  });
}

function renderShell(chrome: SiteChromeConfig, pathname: string): string {
  return renderToStaticMarkup(
    createElement(ParentSiteBrandShell, {
      chrome,
      homeHref: 'https://example.org',
      pathname,
      menuOpen: false,
      menuControls: 'site-chrome-mobile-navigation',
      menuButtonRef: { current: null },
      onToggleMenu: () => undefined,
      onMenuKeyDown: () => undefined,
      onNavigate: () => undefined,
      showUpdatesCta: true,
      searchSlot: null,
      userSlot: null,
      eventBar: null,
      eventMobile: null,
      eventCta: null,
      menuPanelRef: () => undefined,
      menuScrollClass: '',
    }),
  );
}

describe('brand header current state', () => {
  it('uses activeWhen paths and does not treat the group label as special', () => {
    const group = brandChrome().header.groups[0]!;
    expect(chromeGroupIsCurrent('/events/summit', group)).toBe(true);
    expect(chromeGroupIsCurrent('/past-events', group)).toBe(true);
    expect(chromeGroupIsCurrent('/', group)).toBe(true);
    expect(chromeGroupIsCurrent('/about', group)).toBe(false);
    const renamed = { ...group, label: 'Events' };
    expect(chromeGroupIsCurrent('/about', renamed)).toBe(false);
  });

  it('hides the updates control only when the announcement carries the same href', () => {
    const chrome = brandChrome();
    const shell = (show: boolean) =>
      renderToStaticMarkup(
        createElement(ParentSiteBrandShell, {
          chrome,
          homeHref: 'https://example.org',
          pathname: '/',
          menuOpen: false,
          menuControls: 'site-chrome-mobile-navigation',
          menuButtonRef: { current: null },
          onToggleMenu: () => undefined,
          onMenuKeyDown: () => undefined,
          onNavigate: () => undefined,
          showUpdatesCta: show,
          searchSlot: null,
          userSlot: null,
          eventBar: null,
          eventMobile: null,
          eventCta: null,
          menuPanelRef: () => undefined,
          menuScrollClass: '',
        }),
      );
    expect(shell(true)).toContain('Get updates');
    expect(shell(false)).not.toContain('Get updates');
    expect(shell(true)).toContain('data-header-layout="site-chrome"');
    expect(shell(true)).toContain('data-testid="parent-site-bar"');
  });

  it('renders header.directoryLink on the brand bar and in the mobile menu', () => {
    const chrome = brandChrome();
    chrome.header.directoryLink = { label: 'All events', href: '/calendar' };
    const html = renderShell(chrome, '/calendar');
    const split = html.indexOf('data-testid="site-chrome-mobile-menu"');
    expect(split).toBeGreaterThan(-1);
    for (const part of [html.slice(0, split), html.slice(split)]) {
      expect(part).toContain('href="/calendar"');
      expect(part).toContain('All events');
      expect(part).toContain('aria-current="page"');
    }
    const elsewhere = renderShell(chrome, '/about');
    const elsewhereMobile = elsewhere.slice(elsewhere.indexOf('data-testid="site-chrome-mobile-menu"'));
    expect(elsewhereMobile).toContain('href="/calendar"');
    expect(elsewhereMobile).not.toContain('aria-current="page"');
  });

  it('omits the directory link when the install sets it to null', () => {
    const chrome = parseSiteChrome({
      presentation: 'brand',
      header: { directoryLink: null, logo: { alt: 'Example' } },
    });
    const html = renderShell(chrome, '/');
    expect(html).not.toContain('>Events<');
    expect(html).not.toContain('href="/"');
  });
});

describe('brand footer', () => {
  const chrome = brandChrome();

  it('uses config defaults when columns, legal, blurb, and region are omitted', () => {
    const html = renderToStaticMarkup(
      createElement(ParentSiteFooter, { isBroadside: false, chrome }),
    );
    expect(html).toContain('data-footer-variant="brand"');
    expect(html).toContain('Default blurb');
    expect(html).toContain('Default region');
    expect(html).toContain('Conference');
    expect(html).toContain('Privacy');
    expect(html).toContain('Example Org');
    expect(html).toContain('Produced by');
    expect(html).toContain('Powered by ConferenceOS');
  });

  it('keeps an explicit empty column list and does not fall back', () => {
    const html = renderToStaticMarkup(
      createElement(ParentSiteFooter, {
        isBroadside: false,
        chrome,
        columns: [],
        legalLinks: [],
        blurb: 'Saved blurb',
        regionLine: 'Saved region',
      }),
    );
    expect(html).toContain('Saved blurb');
    expect(html).toContain('Saved region');
    expect(html).not.toContain('>Conference<');
    expect(html).not.toContain('>Privacy<');
    expect(html).not.toContain('Default blurb');
    expect(html).toContain('Powered by ConferenceOS');
  });

  it('keeps the product footer when chrome is omitted', () => {
    const html = renderToStaticMarkup(createElement(ParentSiteFooter, { isBroadside: false }));
    expect(html).toContain('Powered by ConferenceOS');
    expect(html).not.toContain('data-footer-variant="brand"');
    expect(html).not.toContain('Produced by');
    expect(neutralSiteChrome().footer.variant).toBe('product');
  });
});
