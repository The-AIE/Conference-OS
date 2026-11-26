/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ParentSiteFooter } from '@/components/parent-site-footer';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeGroupIsCurrent, ParentSiteBrandShell } from '@/components/parent-site-brand-bar';
import eventBarStyles from '@/components/parent-site-event-bar.module.css';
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

  it('uses install blurb and region only when the prop is null', () => {
    const absent = renderToStaticMarkup(
      createElement(ParentSiteFooter, { isBroadside: false, chrome, blurb: null, regionLine: null }),
    );
    expect(absent).toContain('Default blurb');
    expect(absent).toContain('Default region');
    const blank = renderToStaticMarkup(
      createElement(ParentSiteFooter, { isBroadside: false, chrome, blurb: '', regionLine: '   ' }),
    );
    expect(blank).not.toContain('Default blurb');
    expect(blank).not.toContain('Default region');
    expect(blank).not.toContain('data-testid="site-footer-blurb"');
    expect(blank).not.toContain('data-testid="site-footer-region"');
    expect(blank).toContain('data-footer-variant="brand"');
    expect(blank).toContain('Powered by ConferenceOS');
  });
});

function channel(hex: string): number[] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255].map((part) =>
    part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4,
  );
}

function contrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = channel(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('brand event bar without a configured palette', () => {
  const eventBar = createElement('a', { className: 'vt-nav-link', href: '/events/example/schedule' }, 'Schedule');

  function shell(chrome: SiteChromeConfig): string {
    return renderToStaticMarkup(
      createElement(ParentSiteBrandShell, {
        chrome,
        homeHref: 'https://example.org',
        pathname: '/events/example',
        menuOpen: false,
        menuControls: 'site-chrome-mobile-navigation',
        menuButtonRef: { current: null },
        onToggleMenu: () => undefined,
        onMenuKeyDown: () => undefined,
        onNavigate: () => undefined,
        showUpdatesCta: false,
        searchSlot: null,
        userSlot: null,
        eventBar,
        eventMobile: null,
        eventCta: null,
        menuPanelRef: () => undefined,
        menuScrollClass: '',
      }),
    );
  }

  function eventsBarTag(html: string): string {
    const match = html.match(/<div\b[^>]*\bdata-testid="events-bar"[^>]*>/);
    expect(match?.[0]).toBeTruthy();
    return match?.[0] ?? '';
  }

  it('paints a neutral background and foreground when eventBar is null', () => {
    const chrome = brandChrome();
    expect(chrome.eventBar).toBeNull();
    const tag = eventsBarTag(shell(chrome));
    expect(tag).toContain(eventBarStyles.bar);
    expect(tag).toMatch(/--site-event-bar-bg:\s*#ffffff\b/);
    expect(tag).toMatch(/--site-event-bar-fg:\s*#0f172a\b/);
    expect(contrast('#0f172a', '#ffffff')).toBeGreaterThanOrEqual(4.5);
    const css = readFileSync(join(process.cwd(), 'src/components/parent-site-event-bar.module.css'), 'utf8');
    expect(css).toContain('background-color: var(--vt-nav-bg)');
    expect(css).toContain('color: var(--vt-nav-fg)');
    expect(css).toMatch(/\.bar :global\(\.vt-nav-link\)[\s\S]*color: var\(--vt-nav-fg\)/);
  });

  it('keeps a configured event bar palette', () => {
    const chrome = parseSiteChrome({
      presentation: 'brand',
      eventBar: {
        background: '#b93800',
        foreground: '#ffffff',
        muted: '#ffffff',
        hoverBackground: '#00000033',
        border: '#ffffff47',
        panelForeground: '#13213a',
        panelMuted: '#13213a',
        panelHoverBackground: '#13213a1a',
        panelBorder: '#13213a33',
        panelBackground: '#ffffff',
        formForeground: '#13213a',
        formBorder: '#13213a',
        registerFocusOutline: '#ffffff',
      },
    });
    const tag = eventsBarTag(shell(chrome));
    expect(tag).toContain(eventBarStyles.bar);
    expect(tag).toMatch(/--site-event-bar-bg:\s*#b93800\b/);
    expect(tag).toMatch(/--site-event-bar-fg:\s*#ffffff\b/);
    expect(tag).not.toMatch(/--site-event-bar-bg:\s*#ffffff\b/);
  });
});

