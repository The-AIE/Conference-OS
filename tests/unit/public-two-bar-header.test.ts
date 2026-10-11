/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1983 "Two bars, one family": the public shell renders a parent-site bar
 * above an events bar only for tenants with a parent site, and the single
 * header, unchanged, for everyone else.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '', signedIn: false }));

vi.mock('next/navigation', () => ({
  useParams: () => (nav.eventSlug ? { eventSlug: nav.eventSlug } : {}),
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => nav.signedIn
    ? createElement('button', { 'data-testid': 'user-button' }, 'Account')
    : createElement('a', { href: '/sign-in', 'data-testid': 'user-button' }, 'Sign in'),
}));
vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: ({ headerTone, iconOnly }: { headerTone: string; iconOnly?: boolean }) =>
    createElement('button', { 'data-testid': 'help-button', 'data-tone': headerTone, 'data-icon-only': iconOnly }, iconOnly ? null : 'Help'),
}));
vi.mock('@/components/search-toggle', () => ({
  SearchToggle: () => createElement('div', { 'data-testid': 'search-toggle' }),
}));
vi.mock('@/components/search-form', () => ({
  SearchForm: ({ enableShortcut }: { enableShortcut?: boolean }) =>
    createElement('div', { 'data-testid': 'search-form', 'data-shortcut': enableShortcut ? 'true' : 'false' }),
}));
vi.mock('@/components/analytics-tracker', () => ({ AnalyticsTracker: () => null }));
vi.mock('@/components/space-background', () => ({ SpaceBackground: () => null }));
vi.mock('lucide-react', () => ({
  Menu: (props: object) => createElement('svg', props),
  X: (props: object) => createElement('svg', props),
  ChevronDown: (props: object) => createElement('svg', props),
  Mail: (props: object) => createElement('svg', props),
  Bell: (props: object) => createElement('svg', props),
  BellPlus: (props: object) => createElement('svg', props),
}));

import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import { buildNavTree, seedRowsFromNavEntries } from '../../src/lib/nav-items';
import { validateNavHref } from '../../src/lib/nav-href-validate';
import {
  featuredEventBarState,
  type PublicFamilyEvent,
  type PublicFamilyNav,
} from '../../src/lib/public-header-nav';
import { DEFAULT_VISUAL_TEMPLATE, type VisualTemplateId } from '../../src/lib/visual-templates';

const PARENT_URL = 'https://brand.example.org';
const IDENTITY_2027: PublicFamilyEvent = {
  slug: 'brand-2027',
  name: 'Brand 2027',
  dates: 'Apr 18–21',
  city: 'Raleigh',
};
const IDENTITY_2026: PublicFamilyEvent = {
  slug: 'brand-2026',
  name: 'Brand 2026',
  dates: 'Apr 27–28',
  city: 'Raleigh',
};

function eventBrand(
  slug = 'brand-2027',
  visualTemplate: VisualTemplateId = DEFAULT_VISUAL_TEMPLATE
): PublicBrandPayload {
  return {
    eventSlug: slug,
    name: 'Brand 2027',
    logoUrl: '/events/brand-2027/logo.svg',
    registerCta: { href: `/events/${slug}/register`, external: false, label: 'Buy Tickets' },
    externalTicketUrl: null,
    showRegisterCta: true,
    cfpOpen: false,
    visualTemplate,
    eventNavOverride: null,
  };
}

/** The featured event's bar exactly as the server derives it. */
function featuredBar() {
  return { event: IDENTITY_2027, ...featuredEventBarState(eventBrand()) };
}

function family(overrides: Partial<PublicFamilyNav> = {}): PublicFamilyNav {
  return {
    parentSiteUrl: PARENT_URL,
    parentSiteName: 'Brand',
    parentLogoUrl: '/brand/logo.svg',
    parentNav: [
      {
        label: 'Get Involved',
        children: [
          { href: `${PARENT_URL}/speak`, label: 'Speak', external: true },
          { href: 'https://partner.example.com/', label: 'Partner portal', external: true },
        ],
      },
      { href: `${PARENT_URL}/newsletter`, label: 'News', external: true },
    ],
    routeEvent: null,
    featured: featuredBar(),
    pastEvents: [
      { slug: 'brand-2026', name: 'Brand 2026' },
      { slug: 'other-2025', name: 'Other 2025' },
    ],
    ...overrides,
  };
}

/** The featured event's own page seed: route event and featured bar are the same event. */
function featuredEventSeed(visualTemplate?: VisualTemplateId): PublicBrandPayload {
  return { ...eventBrand('brand-2027', visualTemplate), family: family({ routeEvent: IDENTITY_2027 }) };
}

function siteBrand(fam?: PublicFamilyNav): PublicBrandPayload {
  return {
    eventSlug: '',
    name: 'Brand Events',
    logoUrl: '/brand/logo.svg',
    registerCta: null,
    externalTicketUrl: null,
    showRegisterCta: false,
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
    siteNav: [
      { href: '/news', label: 'News' },
      { href: '/about', label: 'About' },
    ],
    ...(fam ? { family: fam } : {}),
  };
}

function shell(brand: PublicBrandPayload) {
  return createElement(
    PublicLayoutClient,
    { initialBrand: brand },
    createElement('main', { id: 'main-content', tabIndex: -1 }, 'Page body')
  );
}

/** Every CSS selector that a visual template or the event theme hooks. */
function templateHookedSelectors(): string[] {
  const src = path.join(process.cwd(), 'src');
  const selectors: string[] = [];
  const collect = (css: string) => {
    for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)) {
      for (const selector of match[1].split(',')) {
        if (/\[data-(visual-template|event-theme)\b/.test(selector)) selectors.push(selector.trim());
      }
    }
  };
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    if (file.endsWith('.css')) collect(readFileSync(path.join(src, file), 'utf8'));
  }
  // Event theme CSS is generated at runtime from template literals in theme.ts.
  collect(readFileSync(path.join(src, 'lib/theme.ts'), 'utf8').replace(/\$\{[^}]*\}/g, ''));
  return selectors;
}

describe('public shell: two bars, one family (#1983)', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(brand: PublicBrandPayload, pathname: string, eventSlug: string) {
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => {
      root.render(shell(brand));
    });
  }

  /** The featured event's identity, its own nav and its ticket CTA are all in the events bar. */
  function expectFeaturedEventsBar() {
    const identity = container.querySelector('[data-testid="events-bar-identity"]');
    expect(identity?.getAttribute('href')).toBe('/events/brand-2027');
    expect(identity?.textContent).toContain('Brand 2027');
    expect(identity?.textContent).toContain('Apr 18–21, Raleigh');
    const eventsNav = container.querySelector('nav[aria-label="Brand 2027"]') as HTMLElement;
    expect(eventsNav).not.toBeNull();
    expect(eventsNav.querySelector('a[href="/events/brand-2027/schedule"]')?.textContent).toBe('Schedule');
    expect(eventsNav.querySelector('a[href="/speakers"]')).toBeNull();
    expect(
      container.querySelector('a[aria-label="Buy tickets for this event"]')?.getAttribute('href')
    ).toBe('/events/brand-2027/register');
  }

  beforeEach(() => {
    nav.signedIn = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('applies ATA branding to both bars while preserving the event template and other families', async () => {
    for (const template of ['orbit', 'broadside'] as const) {
      const seed = featuredEventSeed(template);
      await render(seed, '/events/brand-2027', 'brand-2027');
      const defaultParentClass = container.querySelector('[data-parent-bar]')?.className;
      const defaultEventClass = container.querySelector('[data-header-layout="events-bar"]')?.className;
      expect(defaultParentClass).toBeTruthy();

      // All Things AI: the allthingsai.org sky bar above an ATA-branded event bar.
      await render({ ...seed, family: { ...seed.family!, parentSiteUrl: 'https://allthingsai.org' } }, '/events/brand-2027', 'brand-2027');
      expect(container.querySelector('[data-parent-bar]')).toBeNull();
      expect(container.querySelector('[data-header-layout="atai-site"]')).not.toBeNull();
      const skyClass = container.querySelector('[data-testid="atai-site-bar"]')?.className;
      expect(skyClass).toBeTruthy();
      expect(skyClass).not.toBe(defaultParentClass);
      const ataEventClass = container.querySelector('[data-testid="events-bar"]')?.className;
      expect(ataEventClass).toBeTruthy();
      expect(ataEventClass).not.toBe(defaultEventClass);
      expect(container.querySelector('[data-testid="public-shell"]')?.getAttribute('data-visual-template')).toBe(template);

      // Other families, lookalikes included, keep the two-bar template unchanged.
      for (const parentSiteUrl of ['https://brand.example.org', 'https://allthingsai.org.evil.com']) {
        await render({ ...seed, family: { ...seed.family!, parentSiteUrl } }, '/events/brand-2027', 'brand-2027');
        expect(container.querySelector('[data-testid="atai-site-bar"]')).toBeNull();
        expect(container.querySelector('[data-parent-bar]')?.className).toBe(defaultParentClass);
        expect(container.querySelector('[data-header-layout="events-bar"]')?.className).toBe(defaultEventClass);
      }
    }
  });

  it('links the logo to the parent site, same tab, on event pages and site pages', async () => {
    const cases: Array<[PublicBrandPayload, string, string]> = [
      [featuredEventSeed(), '/events/brand-2027/schedule', 'brand-2027'],
      [siteBrand(family()), '/', ''],
    ];
    for (const [brand, pathname, slug] of cases) {
      await render(brand, pathname, slug);
      const logo = container.querySelector('[data-testid="parent-site-bar"] a[aria-label="Brand home"]');
      expect(logo?.getAttribute('href')).toBe(PARENT_URL);
      expect(logo?.hasAttribute('target')).toBe(false);
      expect(container.querySelector('a[aria-label$="— home"]')).toBeNull();
    }
  });

  it('keeps the single header for a tenant without a parent site: logo to the event page or home', async () => {
    await render(eventBrand(), '/events/brand-2027/schedule', 'brand-2027');
    expect(container.querySelector('[data-testid="parent-site-bar"]')).toBeNull();
    expect(container.querySelector('[data-header-layout]')).toBeNull();
    expect(container.querySelector('a[aria-label="Brand 2027 — home"]')?.getAttribute('href')).toBe(
      '/events/brand-2027'
    );
    expect(container.querySelector('nav[aria-label="Event navigation"]')).not.toBeNull();

    await render(siteBrand(), '/', '');
    expect(container.querySelector('[data-testid="parent-site-bar"]')).toBeNull();
    expect(container.querySelector('a[aria-label="Brand Events — home"]')?.getAttribute('href')).toBe('/');
    expect(container.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
    expect(container.querySelector('#home-mobile-navigation nav[aria-label="Primary mobile"]')).not.toBeNull();
  });

  it('preserves the destination logo when the shared layout still has the home seed', async () => {
    const seed = siteBrand();
    const featured = featuredBar();
    featured.event = { ...featured.event, logoUrl: '/events/brand-2027/custom.svg' };
    await render({ ...seed, family: family({ featured }) }, '/events/brand-2027', 'brand-2027');
    expect(container.querySelector('[data-testid="events-bar-identity"] img')?.getAttribute('src')).toBe('/events/brand-2027/custom.svg');
  });

  it('shows an optional event logo beside the name in both header variants', async () => {
    for (const familyEnabled of [false, true]) {
      for (const logoUrl of ['/events/custom/logo.svg', null]) {
        const brand = { ...eventBrand(), logoUrl, ...(familyEnabled ? { family: family() } : {}) };
        await render(brand, '/events/brand-2027', 'brand-2027');
        const identity = familyEnabled
          ? container.querySelector('[data-testid="events-bar-identity"]')!
          : container.querySelector('a[aria-label="Brand 2027 — home"]')!;
        expect(identity.textContent).toContain('Brand 2027');
        expect(identity.getAttribute('href')).toBe('/events/brand-2027');
        expect(identity.querySelector('img')?.getAttribute('src') ?? null).toBe(logoUrl);
      }
    }
  });

  it('renders the parent bar items with a disclosure dropdown, parent-site links in the same tab', async () => {
    await render(featuredEventSeed(), '/events/brand-2027', 'brand-2027');
    const parentNav = container.querySelector('nav[aria-label="Brand"]') as HTMLElement;
    expect(parentNav).not.toBeNull();
    expect([...parentNav.querySelectorAll(':scope > div > a')].map((a) => a.textContent)).toEqual(['Events', 'News']);

    const toggle = parentNav.querySelector(
      'button[aria-controls="parent-nav-group-get-involved"]'
    ) as HTMLButtonElement;
    const panel = container.querySelector('#parent-nav-group-get-involved') as HTMLElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);

    const links = [...panel.querySelectorAll('a')];
    const speak = links.find((a) => a.textContent === 'Speak');
    const partner = links.find((a) => a.textContent === 'Partner portal');
    expect(speak?.getAttribute('href')).toBe(`${PARENT_URL}/speak`);
    expect(speak?.hasAttribute('target')).toBe(false);
    expect(partner?.getAttribute('target')).toBe('_blank');
    // The events bar's own "Participate" menu renders under the event prefix, not the parent one.
    expect(container.querySelector('#event-nav-group-participate')).not.toBeNull();
  });

  it('keeps organization pages free of featured event navigation', async () => {
    for (const pathname of ['/', '/past-events', '/news', '/speakers']) {
      await render(siteBrand(family()), pathname, '');
      expect(container.querySelector('[data-testid="events-bar-identity"]')).toBeNull();
      expect(container.querySelector('nav[aria-label="Brand 2027"]')).toBeNull();
      expect(container.querySelector('a[aria-label="Buy tickets for this event"]')).toBeNull();
      expect(container.querySelector('[data-header-layout="organization"]')).not.toBeNull();
    }
  });

  it.each(['orbit', 'broadside'] as const)('puts search, Help and signed-out/in controls in the white parent bar (%s)', async (template) => {
    for (const signedIn of [false, true]) {
      nav.signedIn = signedIn;
      await render(featuredEventSeed(template), '/events/brand-2027', 'brand-2027');
      const utilities = container.querySelector('[data-testid="parent-site-utilities"]')!;
      expect(utilities.closest('[data-testid="parent-site-bar"]')).not.toBeNull();
      expect(utilities.querySelector('[data-testid="search-toggle"]')).not.toBeNull();
      expect(utilities.querySelector('[data-testid="help-button"]')?.getAttribute('data-tone')).toBe('light');
      expect(utilities.querySelector('[data-testid="help-button"]')?.getAttribute('data-icon-only')).toBe('true');
      expect(container.querySelector('#event-mobile-navigation [data-testid="search-form"]')).not.toBeNull();
      expect(utilities.querySelector('[data-testid="user-button"]')?.textContent).toBe(signedIn ? 'Account' : 'Sign in');
      expect(container.querySelectorAll('[data-testid="user-button"]')).toHaveLength(1);
      const eventHeader = container.querySelector('[data-header-layout="events-bar"]')!;
      expect(eventHeader.querySelector('[data-testid="help-button"]')).toBeNull();
      expect(eventHeader.querySelector('[data-testid="user-button"]')).toBeNull();
    }
  });

  it('moves Contact and Subscribe into icon links beside an inline search box', async () => {
    const fam = family({
      parentNav: [
        { href: `${PARENT_URL}/newsletter`, label: 'News', external: true },
        { href: `${PARENT_URL}/contact`, label: 'Contact', external: true },
        { href: 'https://news.brand.example.org', label: 'Subscribe', external: true },
      ],
    });
    await render(siteBrand(fam), '/news', '');
    const parentNav = container.querySelector('nav[aria-label="Brand"]') as HTMLElement;
    expect([...parentNav.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Events', 'News']);
    const utilities = container.querySelector('[data-testid="parent-site-utilities"]')!;
    const contact = utilities.querySelector('a[aria-label="Contact"]');
    const subscribe = utilities.querySelector('a[aria-label="Subscribe"]');
    expect(contact?.getAttribute('href')).toBe(`${PARENT_URL}/contact`);
    expect(contact?.hasAttribute('target')).toBe(false);
    expect(contact?.querySelector('svg')).not.toBeNull();
    expect(subscribe?.getAttribute('href')).toBe('https://news.brand.example.org');
    // #2078 review: the xl inline box owns ⌘/Ctrl+K while the toggle is hidden.
    expect(utilities.querySelector('[data-testid="search-form"]')?.getAttribute('data-shortcut')).toBe('true');
    // The phone menu keeps every parent entry as a labelled link.
    const mobileParent = container.querySelector('nav[aria-labelledby="parent-mobile-heading"]')!;
    expect([...mobileParent.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['News', 'Contact', 'Subscribe']);
  });

  it('puts the directory link in the parent bar and leaves event identity local', async () => {
    for (const [brand, pathname, slug] of [
      [featuredEventSeed(), '/events/brand-2027/schedule', 'brand-2027'],
      [siteBrand(family()), '/', ''],
    ] as const) {
      await render(brand, pathname, slug);
      expect(container.querySelector('[data-testid="events-bar-all-events"]')).toBeNull();
      expect(container.querySelector('[data-testid="parent-site-bar"] a[href="/"]')?.textContent).toBe('Events');
      expect(container.querySelector('[data-testid="events-menu-all-events"]')?.getAttribute('href')).toBe('/');
    }
  });

  it('keeps event identity, navigation and ticket action in one row', async () => {
    await render(featuredEventSeed(), '/events/brand-2027', 'brand-2027');
    const identity = container.querySelector('[data-testid="events-bar-identity"]')!;
    const eventsNav = container.querySelector('nav[aria-label="Brand 2027"]')!;
    const tickets = container.querySelector('a[aria-label="Buy tickets for this event"]')!;
    expect(eventsNav.parentElement).toBe(identity.parentElement);
    expect(tickets.parentElement).toBe(identity.parentElement);
    expect(identity.textContent).toContain('Apr 18–21, Raleigh');
  });

  it('does not put featured event navigation on the speaker archive', async () => {
    await render(siteBrand(family({ pastEvents: [] })), '/speakers', '');
    expect(container.querySelector('#event-nav-group-past-events')).toBeNull();
    expect(container.querySelector('[data-testid="events-bar-identity"]')).toBeNull();
  });

  it.each(['orbit', 'broadside'] as const)('honors editor visibility, order and optional archive groups on event and site pages (%s)', async (template) => {
    // The real editor row shape feeds the same tree used by the public brand.
    const rows = seedRowsFromNavEntries([
      { href: '/events/brand-2027/schedule', label: 'Program' },
      { href: '/events/brand-2027/partners', label: 'Partners' },
      { label: 'Past events', children: [{ href: 'https://events.brand.example.org/events/brand-2026', label: 'Brand 2026', external: true }] },
      { href: 'https://events.brand.example.org/speakers', label: 'Past speakers', external: true },
    ]).map((row) => ({
      ...row,
      visible: row.label !== 'Partners',
      order: row.label === 'Past speakers' ? -1 : row.order,
    }));
    for (const row of rows) expect(validateNavHref('EVENT', row.href, row.external, 'brand-2027')).toEqual({ ok: true });
    const customBrand = { ...eventBrand('brand-2027', template), eventNavOverride: buildNavTree(rows) };
    const fam = family({
      routeEvent: IDENTITY_2027,
      featured: { event: IDENTITY_2027, ...featuredEventBarState(customBrand) },
    });
    const cases: Array<[PublicBrandPayload, string, string]> = [
      [{ ...customBrand, family: fam }, '/events/brand-2027', 'brand-2027'],
      [{ ...siteBrand(fam), visualTemplate: template }, '/speakers', ''],
    ];
    for (const [brand, pathname, slug] of cases) {
      await render(brand, pathname, slug);
      if (!slug) {
        expect(container.querySelector('nav[aria-label="Brand 2027"]')).toBeNull();
        expect(container.querySelector('a[href="/events/brand-2027/schedule"]')).toBeNull();
        continue;
      }
      const desktop = container.querySelector('nav[aria-label="Brand 2027"]')!;
      expect([...desktop.querySelectorAll(':scope > div > a, :scope > div > div > button')].map((el) => el.textContent?.trim())).toEqual([
        'Past speakers', 'Program', 'Past events',
      ]);
      const mobile = container.querySelector('nav[aria-labelledby="event-mobile-heading"]')!;
      for (const menu of [desktop, mobile]) {
        expect([...menu.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
          'https://events.brand.example.org/speakers', '/events/brand-2027/schedule', 'https://events.brand.example.org/events/brand-2026',
        ]);
        expect(menu.querySelector('a[href="/events/other-2025"]')).toBeNull();
      }
      expect(desktop.querySelector('a[href="https://events.brand.example.org/speakers"]')?.getAttribute('target')).toBe('_blank');
    }
  });

  it.each(['orbit', 'broadside'] as const)('respects an all-hidden editor configuration without resurrecting links (%s)', async (template) => {
    const rows = seedRowsFromNavEntries([{ href: '/events/brand-2027/schedule', label: 'Program' }]);
    const customBrand = { ...eventBrand('brand-2027', template), eventNavOverride: buildNavTree(rows.map((row) => ({ ...row, visible: false }))) };
    const fam = family({ routeEvent: IDENTITY_2027, featured: { event: IDENTITY_2027, ...featuredEventBarState(customBrand) } });
    for (const [brand, pathname, slug] of [
      [{ ...customBrand, family: fam }, '/events/brand-2027', 'brand-2027'],
      [{ ...siteBrand(fam), visualTemplate: template }, '/', ''],
    ] as const) {
      await render(brand, pathname, slug);
      if (!slug) {
        expect(container.querySelector('nav[aria-label="Brand 2027"]')).toBeNull();
        expect(container.querySelector('[data-testid="events-bar-identity"]')).toBeNull();
        continue;
      }
      expect(container.querySelector('nav[aria-label="Brand 2027"]')?.querySelectorAll('a, button')).toHaveLength(0);
      expect(container.querySelector('nav[aria-labelledby="event-mobile-heading"]')?.querySelectorAll('a, button')).toHaveLength(0);
      expect(container.querySelector('[data-testid="events-bar-identity"]')?.textContent).toContain('Brand 2027');
    }
  });

  it('shows the event page identity and marks the current event link', async () => {
    await render(featuredEventSeed(), '/events/brand-2027/schedule', 'brand-2027');
    const eventsNav = container.querySelector('nav[aria-label="Brand 2027"]') as HTMLElement;
    expect(eventsNav.querySelector('a[href="/events/brand-2027/schedule"]')?.getAttribute('aria-current')).toBe(
      'page'
    );
    expect(container.querySelector('[data-testid="events-bar-identity"]')?.getAttribute('href')).toBe(
      '/events/brand-2027'
    );
  });

  describe('soft navigation keeps the layout seed (Next reuses shared layouts)', () => {
    it('event page → /speakers removes event identity, nav and CTA', async () => {
      const seed = featuredEventSeed();
      await render(seed, '/events/brand-2027/schedule', 'brand-2027');
      const bar = container.querySelector('[data-testid="parent-site-bar"]');
      expectFeaturedEventsBar();

      // Same seed, new route params: follow a speaker archive link in page content.
      await render(seed, '/speakers', '');
      expect(container.querySelector('[data-testid="parent-site-bar"]')).toBe(bar);
      expect(container.querySelector('[data-testid="events-bar-identity"]')).toBeNull();
      expect(container.querySelector('a[aria-label="Buy tickets for this event"]')).toBeNull();
      expect(container.querySelector('nav[aria-label="Brand 2027"] a[href="/speakers"]')).toBeNull();
    });

    it('site page → featured event page: the identity, event nav and CTA stay', async () => {
      const seed = siteBrand(family());
      await render(seed, '/', '');
      const bar = container.querySelector('[data-testid="parent-site-bar"]');
      expect(container.querySelector('[data-testid="events-bar-identity"]')).toBeNull();

      await render(seed, '/events/brand-2027/schedule', 'brand-2027');
      expect(container.querySelector('[data-testid="parent-site-bar"]')).toBe(bar);
      expectFeaturedEventsBar();
      expect(
        container
          .querySelector('nav[aria-label="Brand 2027"] a[href="/events/brand-2027/schedule"]')
          ?.getAttribute('aria-current')
      ).toBe('page');
    });

    it("event A → event B: the featured bar for the featured event, and never another event's nav elsewhere", async () => {
      const seed: PublicBrandPayload = {
        ...eventBrand('brand-2026'),
        name: 'Brand 2026',
        registerCta: null,
        showRegisterCta: false,
        family: family({ routeEvent: IDENTITY_2026 }),
      };
      await render(seed, '/events/brand-2026', 'brand-2026');
      expect(container.querySelector('[data-testid="events-bar-identity"]')?.textContent).toContain(
        'Brand 2026'
      );
      expect(container.querySelector('a[aria-label="Buy tickets for this event"]')).toBeNull();

      await render(seed, '/events/brand-2027/schedule', 'brand-2027');
      expectFeaturedEventsBar();

      // An event the seed knows only from Past events: its own nav, named, no featured CTA.
      await render(seed, '/events/other-2025', 'other-2025');
      expect(container.querySelector('[data-testid="parent-site-bar"]')).not.toBeNull();
      const identity = container.querySelector('[data-testid="events-bar-identity"]');
      expect(identity?.getAttribute('href')).toBe('/events/other-2025');
      expect(identity?.textContent).toBe('Other 2025');
      const eventsNav = container.querySelector('nav[aria-label="Other 2025"]') as HTMLElement;
      expect(eventsNav.querySelector('a[href="/events/other-2025/schedule"]')).not.toBeNull();
      expect(eventsNav.querySelector('a[href^="/events/brand-2027"]')).toBeNull();
      expect(container.querySelector('a[aria-label="Buy tickets for this event"]')).toBeNull();
    });
  });

  describe('the parent bar ignores visual-template nav styles', () => {
    it('carries no template-hooked class, even under Broadside with a menu open', async () => {
      await render(featuredEventSeed('broadside'), '/events/brand-2027', 'brand-2027');
      const toggle = container.querySelector(
        'button[aria-controls="parent-nav-group-get-involved"]'
      ) as HTMLButtonElement;
      await act(async () => toggle.click());

      const bar = container.querySelector('[data-testid="parent-site-bar"]') as HTMLElement;
      expect(bar.hasAttribute('data-parent-bar')).toBe(true);
      const elements = [bar, ...bar.querySelectorAll('*')];
      // The dropdown panel is a DOM descendant, so its links are covered too.
      expect(elements.some((el) => el.id === 'parent-nav-group-get-involved')).toBe(true);
      const classes = new Set(elements.flatMap((el) => [...el.classList]));
      expect([...classes].filter((name) => name.startsWith('vt-'))).toEqual([]);

      const hooked = new Set(
        templateHookedSelectors().flatMap((selector) =>
          [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1])
        )
      );
      expect(hooked.has('vt-nav-link')).toBe(true); // the scan found the Broadside rule
      expect([...classes].filter((name) => hooked.has(name))).toEqual([]);

      // The events bar below keeps its template look.
      const eventsNav = container.querySelector('nav[aria-label="Brand 2027"]') as HTMLElement;
      expect(eventsNav.querySelector('a')?.classList.contains('vt-nav-link')).toBe(true);
    });

    it('has no template or theme selector aimed at the parent bar', () => {
      const selectors = templateHookedSelectors();
      expect(selectors.some((selector) => selector.includes('.vt-nav-link'))).toBe(true);
      expect(selectors.filter((selector) => /parent-bar|parent-site-bar/.test(selector))).toEqual([]);
    });
  });

  it('puts the phone menu in one panel: the parent site section, then the event section', async () => {
    await render(featuredEventSeed(), '/events/brand-2027/schedule', 'brand-2027');
    const button = container.querySelector(
      'button[aria-controls="event-mobile-navigation"]'
    ) as HTMLButtonElement;
    await act(async () => button.click());

    const panel = container.querySelector('#event-mobile-navigation') as HTMLElement;
    expect(panel.hidden).toBe(false);
    const sections = [...panel.querySelectorAll(':scope > nav')];
    expect(
      sections.map((section) => document.getElementById(section.getAttribute('aria-labelledby') ?? '')?.textContent)
    ).toEqual(['Brand', 'Brand 2027']);
    expect(sections[0].querySelector(`a[href="${PARENT_URL}/newsletter"]`)).not.toBeNull();
    expect(sections[1].querySelector('a[href="/events/brand-2027/schedule"]')?.getAttribute('aria-current')).toBe(
      'page'
    );
    expect(panel.querySelector('a[aria-label="Buy tickets for this event"]')).not.toBeNull();
  });

  it('keeps the expanded phone menu within the viewport below the header, scrolling itself', async () => {
    await render(featuredEventSeed(), '/events/brand-2027/schedule', 'brand-2027');
    const panel = container.querySelector('#event-mobile-navigation') as HTMLElement;
    const at = (top: number) => () =>
      ({ top, left: 0, bottom: top + 900, right: 390, height: 900, width: 390, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    // Unscrolled page: parent bar (45px) + events row (56px) above the panel.
    panel.getBoundingClientRect = at(101);
    const button = container.querySelector(
      'button[aria-controls="event-mobile-navigation"]'
    ) as HTMLButtonElement;
    await act(async () => button.click());

    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        'max-h-[calc(100vh_-_var(--events-menu-top,6.375rem))]',
        'supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,6.375rem))]',
        'overflow-y-auto',
        'overscroll-contain',
      ])
    );
    expect(panel.style.getPropertyValue('--events-menu-top')).toBe('102px');

    // Once the page scrolls the header sticks at the top, and the panel gets that room back.
    panel.getBoundingClientRect = at(56);
    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(panel.style.getPropertyValue('--events-menu-top')).toBe('57px');
  });

  it('positions an events-bar menu inside the blurred sticky header, not a bar-height too low', async () => {
    await render(featuredEventSeed(), '/events/brand-2027', 'brand-2027');
    const rect = (top: number, left: number, height: number, width: number) =>
      ({ top, left, bottom: top + height, right: left + width, height, width, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

    const header = container.querySelector('[data-header-layout="events-bar"]') as HTMLElement;
    // Stand-in for backdrop-blur: both make the header the containing block for fixed panels.
    header.style.transform = 'translateZ(0)';
    header.getBoundingClientRect = () => rect(45, 0, 118, 1440);
    const eventToggle = container.querySelector(
      'button[aria-controls="event-nav-group-event-info"]'
    ) as HTMLButtonElement;
    eventToggle.getBoundingClientRect = () => rect(106, 575, 44, 105);
    await act(async () => eventToggle.click());
    const eventPanel = container.querySelector('#event-nav-group-event-info') as HTMLElement;
    expect(eventPanel.style.top).toBe('109px');
    expect(eventPanel.style.left).toBe('575px');

    // The parent bar has no such ancestor, so its menus use viewport coordinates.
    const parentToggle = container.querySelector(
      'button[aria-controls="parent-nav-group-get-involved"]'
    ) as HTMLButtonElement;
    parentToggle.getBoundingClientRect = () => rect(0, 1100, 44, 90);
    await act(async () => parentToggle.click());
    expect((container.querySelector('#parent-nav-group-get-involved') as HTMLElement).style.top).toBe('48px');
  });

  it('keeps a rightmost dropdown inside the viewport and reclamps when its strip scrolls', async () => {
    await render(featuredEventSeed(), '/events/brand-2027', 'brand-2027');
    const rect = (left: number, width: number) =>
      ({ top: 45, left, bottom: 89, right: left + width, height: 44, width, x: left, y: 45, toJSON: () => ({}) }) as DOMRect;
    const header = container.querySelector('[data-header-layout="events-bar"]') as HTMLElement;
    header.style.transform = 'translateZ(0)';
    header.getBoundingClientRect = () => rect(24, window.innerWidth - 48);
    const toggle = container.querySelector('button[aria-controls="event-nav-group-event-info"]') as HTMLButtonElement;
    const panel = container.querySelector('#event-nav-group-event-info') as HTMLElement;
    panel.getBoundingClientRect = () => rect(0, 208);
    toggle.getBoundingClientRect = () => rect(window.innerWidth - 100, 90);
    await act(async () => toggle.click());
    expect(panel.style.left).toBe(`${window.innerWidth - 208 - 8 - 24}px`);
    toggle.getBoundingClientRect = () => rect(-80, 90);
    await act(async () => toggle.closest('nav')!.dispatchEvent(new Event('scroll')));
    expect(panel.style.left).toBe('-16px'); // 8px viewport gutter, minus containing block's 24px offset.
    // Classic scrollbars consume layout width even though innerWidth includes them.
    const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(window.innerWidth - 16);
    try {
      toggle.getBoundingClientRect = () => rect(window.innerWidth - 100, 90);
      await act(async () => window.dispatchEvent(new Event('resize')));
      expect(panel.style.left).toBe(`${window.innerWidth - 16 - 208 - 8 - 24}px`);
      expect(panel.style.maxWidth).toBe(`${window.innerWidth - 32}px`);
    } finally {
      viewport.mockRestore();
    }
  });

  it('server-renders the parent bar at a fixed height, after the skip link and before the sticky header', () => {
    nav.pathname = '/';
    nav.eventSlug = '';
    const html = renderToStaticMarkup(shell(siteBrand(family())));
    const skip = html.indexOf('Skip to main content');
    const bar = html.indexOf('data-testid="parent-site-bar"');
    const header = html.indexOf('data-header-layout="organization"');
    expect(skip).toBeGreaterThan(-1);
    expect(bar).toBeGreaterThan(skip);
    expect(header).toBeGreaterThan(bar);
    expect(html).toMatch(/data-testid="parent-site-bar"><div class="[^"]*\bh-11\b/);
    // The parent bar itself is not sticky; only the events bar header is.
    expect(html.slice(bar, html.lastIndexOf('<header', header))).not.toContain('sticky');
  });
});
