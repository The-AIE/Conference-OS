/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** @vitest-environment jsdom */

/**
 * The All Things AI tenant shares allthingsai.org's header and footer: the
 * same menus and columns, links to allthingsai.org pages absolute, pages this
 * events site owns local. Other tenants keep their own chrome.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '' }));

vi.mock('next/navigation', () => ({
  useParams: () => (nav.eventSlug ? { eventSlug: nav.eventSlug } : {}),
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => createElement('a', { href: '/sign-in', 'data-testid': 'user-button' }, 'Sign in'),
}));
vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: () => createElement('button', { 'data-testid': 'help-button' }, 'Help'),
}));
vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
  isRendered: () => true,
}));
vi.mock('@/components/analytics-tracker', () => ({ AnalyticsTracker: () => null }));
vi.mock('@/components/space-background', () => ({ SpaceBackground: () => null }));

import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import { featuredEventBarState, type PublicFamilyNav } from '../../src/lib/public-header-nav';
import { DEFAULT_VISUAL_TEMPLATE } from '../../src/lib/visual-templates';
import { EMPTY_SITE_ANNOUNCEMENT, type SiteAnnouncementView } from '../../src/lib/site-announcement';
import {
  ATAI_FOOTER_COLUMNS,
  ATAI_FOOTER_LEGAL_LINKS,
  ATAI_HEADER_GROUPS,
} from '../../src/lib/atai-site-chrome';

const EVENT = { slug: 'all-things-ai-2027', name: 'All Things AI 2027', dates: 'Apr 18–20', city: 'Raleigh' };

function eventBrand(): PublicBrandPayload {
  return {
    eventSlug: EVENT.slug,
    name: EVENT.name,
    logoUrl: null,
    registerCta: { href: `/events/${EVENT.slug}/register`, external: false, label: 'Buy Tickets' },
    externalTicketUrl: null,
    showRegisterCta: true,
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
    eventNavOverride: null,
  };
}

function family(parentSiteUrl: string): PublicFamilyNav {
  return {
    parentSiteUrl,
    parentSiteName: 'All Things AI',
    parentLogoUrl: null,
    parentNav: [{ href: `${parentSiteUrl}/organizer-row`, label: 'Organizer row', external: true }],
    routeEvent: null,
    featured: { event: EVENT, ...featuredEventBarState(eventBrand()) },
    pastEvents: [],
  };
}

function siteBrand(parentSiteUrl = 'https://allthingsai.org'): PublicBrandPayload {
  return {
    eventSlug: '',
    name: 'All Things AI Events',
    logoUrl: null,
    registerCta: null,
    externalTicketUrl: null,
    showRegisterCta: false,
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
    family: family(parentSiteUrl),
  };
}

describe('All Things AI site chrome', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(
    brand: PublicBrandPayload,
    pathname: string,
    eventSlug = '',
    announcement: SiteAnnouncementView | null = null
  ) {
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => {
      root.render(createElement(PublicLayoutClient, { initialBrand: brand, announcement }, createElement('div', null, 'Page body')));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('mirrors allthingsai.org: Events, Get Involved, About', () => {
    expect(ATAI_HEADER_GROUPS.map((g) => g.label)).toEqual(['Events', 'Get Involved', 'About']);
    expect(ATAI_HEADER_GROUPS[0].children.map((c) => c.label)).toEqual([
      'Overview',
      'Why Attend',
      'Save the Date for ATAI 2027',
      'Executive AI Summit',
      'Meetups',
      'Build an Agent Day',
      'All Events',
    ]);
    expect(ATAI_HEADER_GROUPS[1].children.map((c) => c.label)).toEqual([
      'Speak',
      'Sponsor',
      'Scholarships',
      'Partner With Us',
    ]);
    expect(ATAI_HEADER_GROUPS[2].children.map((c) => c.label)).toEqual([
      'Our Story',
      'How We Dogfood AI',
      'News',
      'Advisory Board',
      'The Industry',
      'AI Skills for Work',
      'Build the AI Future',
      'Why the Triangle?',
    ]);
    expect(ATAI_FOOTER_COLUMNS.map((c) => c.label)).toEqual(['Conference', 'Community', 'Connect']);
    expect(ATAI_FOOTER_LEGAL_LINKS.map((l) => l.label)).toEqual(['Privacy Policy', 'Code of Conduct', 'Environmental Policy', 'Terms and Conditions', 'All Things Open', 'The AIE Network']);
  });

  it('points allthingsai.org pages at absolute URLs and events-site pages at local routes', () => {
    const links = [...ATAI_HEADER_GROUPS, ...ATAI_FOOTER_COLUMNS].flatMap((g) => g.children).concat(ATAI_FOOTER_LEGAL_LINKS);
    const local = links.filter((l) => l.href.startsWith('/')).map((l) => `${l.label} ${l.href}`);
    expect(local.sort()).toEqual(
      [
        'Save the Date for ATAI 2027 /events/all-things-ai-2027/save-the-date',
        'All Events /',
        'Keystone Executive Summit /events/keystone-ai-leadership-summit-2027',
        '2026 Conference /events/all-things-ai-2026',
        '2025 Conference /events/all-things-open-ai-2025',
      ].sort()
    );
    for (const link of links) {
      if (link.href.startsWith('/')) continue;
      expect(link.href).toMatch(/^(https:\/\/|mailto:)/);
      if (link.href.startsWith('https://allthingsai.org')) expect(link.newTab).toBeFalsy();
    }
  });

  it('pins every live allthingsai.org footer column link as of 2026-10-14', () => {
    const pinned = ATAI_FOOTER_COLUMNS.map((column) => ({
      label: column.label,
      children: column.children.map((link) => ({
        label: link.label,
        href: link.href,
        newTab: link.newTab === true,
      })),
    }));
    expect(pinned).toEqual([
      {
        label: 'Conference',
        children: [
          { label: 'All Things AI 2027', href: 'https://allthingsai.org/conference', newTab: false },
          { label: 'ATAI Executive Summit', href: 'https://allthingsai.org/executive-summit', newTab: false },
          { label: 'Keystone Executive Summit', href: '/events/keystone-ai-leadership-summit-2027', newTab: false },
          { label: '2026 Conference', href: '/events/all-things-ai-2026', newTab: false },
          { label: '2025 Conference', href: '/events/all-things-open-ai-2025', newTab: false },
        ],
      },
      {
        label: 'Community',
        children: [
          { label: 'Events', href: 'https://allthingsai.org/events', newTab: false },
          { label: 'Meetups', href: 'https://allthingsai.org/meetups', newTab: false },
          { label: 'Sponsors', href: 'https://allthingsai.org/sponsors', newTab: false },
          { label: 'Community Partners', href: 'https://allthingsai.org/partners', newTab: false },
          { label: 'Advisory Board', href: 'https://allthingsai.org/advisory-board', newTab: false },
          { label: 'Speakers', href: 'https://allthingsai.org/speakers', newTab: false },
        ],
      },
      {
        label: 'Connect',
        children: [
          { label: 'Contact Us', href: 'https://allthingsai.org/contact', newTab: false },
          { label: 'Newsletter', href: 'https://news.allthingsai.org', newTab: true },
          { label: 'Webinars', href: 'https://allthingsai.org/webinars', newTab: false },
          { label: 'LinkedIn', href: 'https://www.linkedin.com/company/all-things-ai-live/', newTab: true },
          { label: 'YouTube', href: 'https://www.youtube.com/@AllThingsAILive', newTab: true },
          { label: 'X (Twitter)', href: 'https://x.com/allthingsailive', newTab: true },
        ],
      },
    ]);
  });

  it('renders the site bar with menus, contact and updates icons, and the search pill', async () => {
    await render(siteBrand(), '/');
    const bar = container.querySelector('[data-testid="atai-site-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.querySelector('a[aria-label="All Things AI — Home"]')?.getAttribute('href')).toBe('https://allthingsai.org');
    const menus = [...bar.querySelectorAll('nav[aria-label="All Things AI"] button[aria-expanded]')];
    // One pill button per menu (Events / Get Involved / About) — no split
    // "Events" link + chevron-only "Browse events" control.
    expect(menus.map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual([
      'Events',
      'Get Involved',
      'About',
    ]);
    expect(bar.querySelector('button[aria-label="Browse events"]')).toBeNull();
    expect(menus[0]?.className).toMatch(/rounded-full/);
    expect(menus[0]?.className).toMatch(/border/);
    expect(bar.querySelector('nav[aria-label="All Things AI"] > a[href="/"]')).toBeNull();
    expect(container.querySelector('[data-testid="events-bar"]')).toBeNull();
    const subscribeIcon = bar.querySelector('a[title="Subscribe"]');
    expect(subscribeIcon?.getAttribute('href')).toBe('https://news.allthingsai.org');
    expect(subscribeIcon?.getAttribute('target')).toBe('_blank');
    expect(bar.querySelector('a[aria-label="Contact us"]')).toBeNull();
    expect(bar.querySelector('a[title="Get updates"]')).toBeNull();
    const ctas = bar.querySelector('[data-testid="atai-parent-ctas"]') as HTMLElement;
    const news = [...ctas.querySelectorAll('a')].find((a) => a.textContent === 'News');
    expect(news?.getAttribute('href')).toBe('https://allthingsai.org/newsletter');
    expect(news?.className).toMatch(/text-white/);
    // News joins the hamburger on phones; the phone row under the bar carries only the 2027 pill.
    const mobileCtas = bar.querySelector('[data-testid="atai-parent-ctas-mobile"]') as HTMLElement;
    expect(mobileCtas.className).toMatch(/lg:hidden/);
    expect([...mobileCtas.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Get 2027 updates']);
    expect([...ctas.querySelectorAll('a')].some((a) => a.textContent?.startsWith('Subscribe'))).toBe(false);
    const updates = [...ctas.querySelectorAll('a')].find((a) => a.textContent === 'Get 2027 updates');
    expect(updates?.getAttribute('href')).toBe('/events/all-things-ai-2027');
    expect(updates?.className).toMatch(/bg-white/);
    expect(updates?.className).toMatch(/text-\[#0B3A99\]/);
    expect(updates?.className).toMatch(/rounded-full/);
    expect(container.querySelector('[data-testid="site-announcement"]')).toBeNull();
    expect(bar.querySelector('a[href="/sign-in"]')?.textContent).toBe('Sign in');
    const search = bar.querySelector('button[aria-label="Search"]');
    expect(search?.textContent).toContain('Search (⌘K)');
    // The organizer's parent-bar rows no longer drive the ATA header.
    expect(container.textContent).not.toContain('Organizer row');
    expect(container.querySelector('[data-testid="help-button"]')).toBeNull();
  });

  it('opens a menu on click with every link, closing on Escape', async () => {
    await render(siteBrand(), '/');
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Get Involved')!;
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(panel.hidden).toBe(true);
    await act(async () => {
      button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      button.click();
    });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect([...panel.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://allthingsai.org/speak',
      'https://allthingsai.org/sponsors',
      'https://allthingsai.org/ai-scholarships',
      'https://allthingsai.org/partners',
    ]);
    await act(async () => {
      panel.querySelector('a')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(panel.hidden).toBe(true);
  });

  it('keeps the event bar below, and a phone menu with the site groups then the event', async () => {
    await render({ ...eventBrand(), family: family('https://allthingsai.org') }, `/events/${EVENT.slug}/schedule`, EVENT.slug);
    const eventsBar = container.querySelector('[data-testid="events-bar"]') as HTMLElement;
    expect(eventsBar.querySelector('[data-testid="events-bar-identity"]')?.getAttribute('href')).toBe(`/events/${EVENT.slug}`);
    expect(eventsBar.querySelector(`a[href="/events/${EVENT.slug}/schedule"]`)).not.toBeNull();

    const toggle = container.querySelector('button[aria-controls="atai-mobile-navigation"]') as HTMLButtonElement;
    const menu = document.getElementById('atai-mobile-navigation')!;
    expect(menu.hidden).toBe(true);
    await act(async () => toggle.click());
    expect(menu.hidden).toBe(false);
    const headings = [...menu.querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toEqual(['Events', 'Get Involved', 'About', EVENT.name]);
    expect(menu.querySelector('[data-testid="atai-mobile-site-menu"] a[href="/"]')?.textContent).toBe('All Events');
    expect(menu.querySelector('a[href="https://allthingsai.org/why-the-triangle"]')).not.toBeNull();
    expect(menu.querySelector('a[href="https://allthingsai.org/build-the-ai-future"]')).not.toBeNull();
    expect(menu.querySelector('a[aria-label="Buy tickets for this event"]')?.textContent).toBe('Buy Tickets');
    const mobileNews = menu.querySelector('[data-testid="atai-mobile-site-menu"] > a');
    expect(mobileNews?.textContent).toBe('News');
    expect(mobileNews?.getAttribute('href')).toBe('https://allthingsai.org/newsletter');
    const mobileUpdates = [...menu.querySelectorAll('a')].find((a) => a.textContent === 'Get 2027 updates');
    expect(mobileUpdates?.getAttribute('href')).toBe('/events/all-things-ai-2027');
    expect(mobileUpdates?.className).toMatch(/rounded-full/);
    const mobileSubscribe = [...menu.querySelectorAll('a')].find((a) => a.textContent?.startsWith('Subscribe'));
    expect(mobileSubscribe?.getAttribute('href')).toBe('https://news.allthingsai.org');
    expect(mobileSubscribe?.className).toMatch(/rounded-full/);
  });

  it('hands the 2027 call to action to an active announcement, and takes it back when there is none', async () => {
    const announcement: SiteAnnouncementView = {
      ...EMPTY_SITE_ANNOUNCEMENT,
      enabled: true,
      headline: 'All Things AI 2027',
      linkLabel: 'Get 2027 updates',
      linkHref: '/events/all-things-ai-2027',
    };
    await render(siteBrand(), '/', '', announcement);
    const strip = container.querySelector('[data-testid="site-announcement"]') as HTMLElement;
    expect(strip.querySelector('a')?.getAttribute('href')).toBe('/events/all-things-ai-2027');
    const bar = container.querySelector('[data-testid="atai-site-bar"]') as HTMLElement;
    expect(strip.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The pill, its phone row, and the menu button are gone: one 2027 call to action, in the strip.
    expect(bar.querySelector('[data-testid="atai-parent-ctas-mobile"]')).toBeNull();
    expect(bar.textContent).not.toContain('Get 2027 updates');
    const toggle = container.querySelector('button[aria-controls="atai-mobile-navigation"]') as HTMLButtonElement;
    await act(async () => toggle.click());
    const menu = document.getElementById('atai-mobile-navigation')!;
    expect([...menu.querySelectorAll('a')].some((a) => a.textContent === 'Get 2027 updates')).toBe(false);

    await render(siteBrand(), '/', '', null);
    expect(container.querySelector('[data-testid="site-announcement"]')).toBeNull();
    expect(container.querySelector('[data-testid="atai-parent-ctas-mobile"]')).not.toBeNull();
  });

  it('keeps the 2027 call to action when the announcement does not carry that link', async () => {
    for (const announcement of [
      { ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, headline: 'Maintenance tonight' },
      { ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, headline: 'Read', linkLabel: 'More', linkHref: 'https://allthingsai.org/newsletter' },
    ]) {
      await render(siteBrand(), '/', '', announcement);
      expect(container.querySelector('[data-testid="site-announcement"]')).not.toBeNull();
      const bar = container.querySelector('[data-testid="atai-site-bar"]') as HTMLElement;
      expect([...bar.querySelectorAll('a')].filter((a) => a.textContent === 'Get 2027 updates')).toHaveLength(2);
      const toggle = container.querySelector('button[aria-controls="atai-mobile-navigation"]') as HTMLButtonElement;
      await act(async () => toggle.click());
      const menu = document.getElementById('atai-mobile-navigation')!;
      expect([...menu.querySelectorAll('a')].some((a) => a.textContent === 'Get 2027 updates')).toBe(true);
    }
  });

  it('renders the allthingsai.org footer on site pages, and the product footer elsewhere', async () => {
    await render(siteBrand(), '/');
    const footer = container.querySelector('[data-testid="atai-site-footer"]') as HTMLElement;
    expect(footer).not.toBeNull();
    expect(footer.textContent).toContain('Produced by');
    expect(footer.textContent).toContain('The community that teaches AI and puts it to work.');
    expect([...footer.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['Conference', 'Community', 'Connect']);
    expect(footer.querySelector('a[href="https://allthingsai.org/privacy-policy"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="public-footer"]')).toBeNull();

    await render(siteBrand('https://brand.example.org'), '/');
    expect(container.querySelector('[data-testid="atai-site-footer"]')).toBeNull();
    expect(container.querySelector('[data-testid="public-footer"]')).not.toBeNull();
  });

  it('swaps the event footer for the site footer only for the All Things AI parent', () => {
    const layout = readFileSync(
      path.join(process.cwd(), 'src/app/(public)/events/[eventSlug]/layout.tsx'),
      'utf8'
    );
    expect(layout).toMatch(/isAllThingsAiParent\(orgBranding\.parentSiteUrl\)/);
    expect(layout).toMatch(/ataiFooter \? \(\s*<AtaiSiteFooter/);
    expect(layout).toMatch(/<EventPublicFooter/);
    expect(layout).toContain('getSiteFooterOverride()');
  });
});
