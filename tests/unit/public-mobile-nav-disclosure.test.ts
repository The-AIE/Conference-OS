/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2039: hamburger-menu groups are collapsed disclosures in all three mobile
 * renderers (family panel, standalone event menu, standalone site menu).
 * Colors, scrollbar chrome and scrolling are verified in a real browser.
 */
import { act, createElement } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '' }));

vi.mock('next/navigation', () => ({
  useSelectedLayoutSegments: () => [],
  useParams: () => (nav.eventSlug ? { eventSlug: nav.eventSlug } : {}),
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => createElement('a', { href: '/sign-in' }, 'Sign in'),
}));
vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: () => createElement('button', { type: 'button' }, 'Help'),
}));
vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
}));
// The parent bar's icon search (#2042) imports lucide's Search, which the icon mock below omits.
vi.mock('@/components/search-toggle', () => ({
  SearchToggle: () => createElement('div', { 'data-testid': 'search-toggle' }),
}));
vi.mock('@/components/analytics-tracker', () => ({ AnalyticsTracker: () => null }));
vi.mock('@/components/space-background', () => ({ SpaceBackground: () => null }));
vi.mock('lucide-react', () => ({
  Menu: (props: object) => createElement('svg', props),
  X: (props: object) => createElement('svg', props),
  ChevronDown: (props: object) => createElement('svg', props),
  Mail: (props: object) => createElement('svg', props),
  BellPlus: (props: object) => createElement('svg', props),
}));

import { useMarketingTrackersPresent } from '@/components/analytics/marketing-trackers-context';
import { HomepageCampaignPhaseBridge } from '@/app/(public)/homepage-campaign-phase-client';
import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import { publicEventNav, isNavGroup, type NavEntry } from '../../src/lib/public-event-nav';
import { featuredEventBarState, type PublicFamilyNav } from '../../src/lib/public-header-nav';
import { buildNavTree, seedRowsFromNavEntries } from '@/lib/nav-items';
import * as standalone from '@/app/(public)/public-standalone-header';
import { usePublicMobileMenu } from '@/app/(public)/use-public-mobile-menu';
import { parseSiteChrome } from '@/lib/site-chrome-config';
import { DEFAULT_VISUAL_TEMPLATE, type VisualTemplateId } from '../../src/lib/visual-templates';

const PARENT_URL = 'https://brand.example.org';

function eventBrand(visualTemplate: VisualTemplateId = DEFAULT_VISUAL_TEMPLATE): PublicBrandPayload {
  return {
    eventSlug: 'brand-2027',
    name: 'Brand 2027',
    logoUrl: '/events/brand-2027/logo.svg',
    registerCta: { href: '/events/brand-2027/register', external: false, label: 'Buy Tickets' },
    externalTicketUrl: null,
    showRegisterCta: true,
    cfpOpen: false,
    visualTemplate,
    eventNavOverride: null,
  };
}

function familySeed(): PublicBrandPayload {
  const event = { slug: 'brand-2027', name: 'Brand 2027', dates: 'Apr 18–21', city: 'Raleigh' };
  const family: PublicFamilyNav = {
    parentSiteUrl: PARENT_URL,
    parentSiteName: 'Brand',
    parentLogoUrl: '/brand/logo.svg',
    parentNav: [
      {
        label: 'Get Involved',
        children: [{ href: `${PARENT_URL}/speak`, label: 'Speak', external: true }],
      },
      { href: `${PARENT_URL}/newsletter`, label: 'News', external: true },
    ],
    routeEvent: event,
    featured: { event, ...featuredEventBarState(eventBrand()) },
    pastEvents: [],
  };
  return { ...eventBrand(), family };
}

/** Standalone menus: a plain link, then two sibling groups, one with an external child. */
const STANDALONE_ENTRIES: NavEntry[] = [
  { href: '/events/brand-2027/schedule', label: 'Schedule' },
  {
    label: 'Get Involved',
    children: [
      { href: '/events/brand-2027/volunteers', label: 'Volunteer' },
      { href: 'https://partner.example.com/', label: 'Partner portal', external: true },
    ],
  },
  { label: 'Event Info', children: [{ href: '/events/brand-2027/faq', label: 'FAQ' }] },
];

function standaloneEventSeed(template: VisualTemplateId): PublicBrandPayload {
  return { ...eventBrand(template), eventNavOverride: STANDALONE_ENTRIES };
}

function standaloneSiteSeed(template: VisualTemplateId): PublicBrandPayload {
  return {
    eventSlug: '',
    name: 'Brand Events',
    logoUrl: '/brand/logo.svg',
    registerCta: null,
    externalTicketUrl: null,
    showRegisterCta: false,
    cfpOpen: false,
    visualTemplate: template,
    siteNav: STANDALONE_ENTRIES,
  };
}

function assertTone(element: Element, template: VisualTemplateId, active: boolean, trigger = false) {
  const tokens = element.className.split(/\s+/);
  const on = template === 'broadside' ? ['text-stone-900', 'underline', 'underline-offset-[0.35em]'] : ['bg-white/10', 'text-white'];
  const off = template === 'broadside' ? ['text-stone-600', 'hover:text-stone-900'] : ['text-gray-300', 'hover:bg-white/10', 'hover:text-white'];
  for (const token of active ? on : off) expect(tokens).toContain(token);
  for (const token of active ? off : on) expect(tokens).not.toContain(token);
  if (trigger && template === 'broadside' && active) expect(tokens.filter((t) => t === 'decoration-stone-900')).toHaveLength(1);
}

function shell(brand: PublicBrandPayload, branded = false) {
  return createElement(
    PublicLayoutClient,
    { initialBrand: brand, siteChrome: branded ? parseSiteChrome({ presentation: 'brand' }) : null },
    createElement('main', { id: 'main-content', tabIndex: -1 }, 'Page body')
  );
}

function groupButton(scope: ParentNode, label: string): HTMLButtonElement {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button[aria-controls]')].find(
    (candidate) => candidate.textContent === label
  );
  if (!button) throw new Error(`no group button "${label}"`);
  return button;
}

function expanded(scope: ParentNode): string[] {
  return [...scope.querySelectorAll('button[aria-expanded="true"]')].map((b) => b.textContent ?? '');
}

function escape(target: Element) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

describe('hamburger menu groups are collapsed disclosures (#2039)', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(brand: PublicBrandPayload, pathname: string, eventSlug: string, branded = false) {
    expect(pathname).toMatch(/^\/(?!\/)/);
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => root.render(shell(brand, branded)));
  }

  function hamburger(panelId: string) {
    return container.querySelector(`button[aria-controls="${panelId}"]`) as HTMLButtonElement;
  }

  async function openMenu(panelId: string) {
    const button = hamburger(panelId);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await act(async () => button.click());
    const panel = document.getElementById(panelId) as HTMLElement;
    expect(panel.hidden).toBe(false);
    return panel;
  }

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('server-renders every child link inside a hidden group behind a collapsed button', () => {
    nav.pathname = '/events/brand-2027';
    nav.eventSlug = 'brand-2027';
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(shell(familySeed()));
    const panel = host.querySelector('#event-mobile-navigation') as HTMLElement;

    const buttons = [...panel.querySelectorAll('button[aria-controls]')];
    expect(buttons.map((button) => button.textContent)).toEqual(['Get Involved', 'Participate', 'Event Info']);
    for (const button of buttons) {
      expect(button.getAttribute('type')).toBe('button');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      const group = host.querySelector(`[id="${button.getAttribute('aria-controls')}"]`) as HTMLElement;
      expect(group.hidden).toBe(true);
      expect(group.getAttribute('role')).toBe('group');
      expect(group.getAttribute('aria-labelledby')).toBe(button.id);
      expect(group.querySelectorAll('a[href]').length).toBeGreaterThan(0);
    }
    expect(panel.querySelector(`a[href="${PARENT_URL}/speak"]`)?.closest('[role="group"]')).not.toBeNull();
    // A plain entry stays a link, outside any group.
    const news = panel.querySelector(`a[href="${PARENT_URL}/newsletter"]`);
    expect(news?.closest('[role="group"]')).toBeNull();
    expect(panel.querySelector('a[href="/events/brand-2027/schedule"]')?.closest('[role="group"]')).toBeNull();
  });

  it('opens one group per section: a sibling closes the open one, another section is independent', async () => {
    await render(familySeed(), '/events/brand-2027', 'brand-2027');
    const panel = await openMenu('event-mobile-navigation');
    const participate = groupButton(panel, 'Participate');
    const eventInfo = groupButton(panel, 'Event Info');
    const getInvolved = groupButton(panel, 'Get Involved');
    const region = (button: HTMLButtonElement) =>
      document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;

    await click(participate);
    expect(participate.getAttribute('aria-expanded')).toBe('true');
    expect(region(participate).hidden).toBe(false);

    await click(eventInfo);
    expect(expanded(panel)).toEqual(['Event Info']);
    expect(region(participate).hidden).toBe(true);
    expect(region(eventInfo).hidden).toBe(false);

    // The parent-site section keeps its own open group.
    await click(getInvolved);
    expect(expanded(panel)).toEqual(['Get Involved', 'Event Info']);

    await click(eventInfo);
    expect(expanded(panel)).toEqual(['Get Involved']);
    expect(region(eventInfo).hidden).toBe(true);
  });

  it('Escape in an open group collapses it onto its button; Escape elsewhere closes the menu onto the hamburger', async () => {
    await render(familySeed(), '/events/brand-2027', 'brand-2027');
    const panel = await openMenu('event-mobile-navigation');
    const eventInfo = groupButton(panel, 'Event Info');
    await click(eventInfo);
    const faq = panel.querySelector('a[href="/events/brand-2027/faq"]') as HTMLAnchorElement;
    faq.focus();

    await act(async () => escape(faq));
    expect(eventInfo.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(eventInfo);
    expect(panel.hidden).toBe(false);

    // Nothing is open now: the next Escape closes the whole menu.
    await act(async () => escape(eventInfo));
    expect(panel.hidden).toBe(true);
    expect(hamburger('event-mobile-navigation').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(hamburger('event-mobile-navigation'));

    // Escape on the hamburger itself closes an open menu too.
    await openMenu('event-mobile-navigation');
    await act(async () => escape(hamburger('event-mobile-navigation')));
    expect(panel.hidden).toBe(true);
  });

  it('starts collapsed again after the menu is closed and reopened', async () => {
    await render(familySeed(), '/events/brand-2027', 'brand-2027');
    let panel = await openMenu('event-mobile-navigation');
    await click(groupButton(panel, 'Event Info'));
    expect(expanded(panel)).toEqual(['Event Info']);

    await click(hamburger('event-mobile-navigation'));
    panel = await openMenu('event-mobile-navigation');
    expect(expanded(panel)).toEqual([]);

    // Following a child link closes the menu; reopening starts collapsed.
    await click(groupButton(panel, 'Event Info'));
    const faq = panel.querySelector('a[href="/events/brand-2027/faq"]') as HTMLAnchorElement;
    faq.addEventListener('click', (event) => event.preventDefault()); // jsdom cannot navigate
    await click(faq);
    expect(panel.hidden).toBe(true);
    panel = await openMenu('event-mobile-navigation');
    expect(expanded(panel)).toEqual([]);
  });

  it('does not bring back a group opened on a route after navigating away and back', async () => {
    const seed = familySeed();
    await render(seed, '/events/brand-2027', 'brand-2027');
    const panel = await openMenu('event-mobile-navigation');
    await click(groupButton(panel, 'Event Info'));
    await click(groupButton(panel, 'Get Involved'));
    expect(expanded(panel)).toEqual(['Get Involved', 'Event Info']);

    await render(seed, '/events/brand-2027/schedule', 'brand-2027');
    expect(expanded(document.getElementById('event-mobile-navigation') as HTMLElement)).toEqual([]);

    await render(seed, '/events/brand-2027', 'brand-2027');
    const returned = document.getElementById('event-mobile-navigation') as HTMLElement;
    expect(returned.hidden).toBe(false);
    expect(expanded(returned)).toEqual([]);

    // Still fully usable after the round trip.
    await click(groupButton(returned, 'Participate'));
    expect(expanded(returned)).toEqual(['Participate']);
  });

  it.each(['orbit', 'broadside'] as const)('characterizes desktop disclosure dismissal and focus through the entry point (%s, #432)', async (template) => {
    for (const page of ['site', 'event', 'brand', ...(template === 'orbit' ? ['family'] : [])]) {
      const seed = page === 'site' ? standaloneSiteSeed(template)
        : page === 'family' ? familySeed() : standaloneEventSeed(template);
      const route = page === 'site' ? '/' : '/events/brand-2027';
      const slug = page === 'site' ? '' : 'brand-2027';
      await render(seed, route, slug, page === 'brand');
      expect(seed.visualTemplate).toBe(template);
      expect(Boolean(container.querySelector('[data-testid="parent-site-bar"]'))).toBe(page === 'family' || page === 'brand');
      expect(Boolean(container.querySelector('[data-testid="site-chrome-top-row"]'))).toBe(page === 'brand');
      const prefix = page === 'family' ? 'parent-nav-group' : page === 'brand' ? 'event-nav-group' : 'nav-group';
      const button = container.querySelector(`button[aria-controls="${prefix}-get-involved"]`) as HTMLButtonElement;
      const panel = document.getElementById(button.getAttribute('aria-controls')!) as HTMLElement;
      const child = panel.querySelector('a')!;
      if (page !== 'family') {
        assertTone(button, template, false);
        assertTone(child, template, false);
      }
      button.focus();
      await click(button);
      expect(panel.hidden).toBe(false);
      if (page !== 'family') assertTone(button, template, true, true);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(button.hasAttribute('aria-current')).toBe(false);
      expect(document.activeElement).toBe(button); // Disclosure opening does not move focus.
      await act(async () => child.focus());
      expect(panel.hidden).toBe(false);
      await act(async () => escape(child));
      expect(panel.hidden).toBe(true);
      expect(document.activeElement).toBe(button);
      await click(button);
      await act(async () => container.querySelector<HTMLAnchorElement>('a[href="#main-content"]')!.focus());
      expect(panel.hidden).toBe(true);
      await click(button);
      await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      expect(panel.hidden).toBe(true);
      await click(button);
      child.addEventListener('click', (event) => event.preventDefault());
      await click(child);
      expect(panel.hidden).toBe(true);
      await click(button);
      const next = page === 'site' ? '/news' : `${route}/schedule`;
      await render(seed, next, slug, page === 'brand');
      expect(panel.hidden).toBe(true);
      // Preserve main: returning to the opening pathname reopens the disclosure without moving focus.
      const focused = document.activeElement;
      await render(seed, route, slug, page === 'brand');
      expect(panel.hidden).toBe(false);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(focused);
      for (const hidden of [true, false, true]) {
        await click(button);
        expect(panel.hidden).toBe(hidden);
      }
      if (page !== 'family') {
        await render(seed, '/events/brand-2027/volunteers', slug, page === 'brand');
        assertTone(button, template, true, true);
        assertTone(child, template, true);
        expect(button.getAttribute('aria-current')).toBe('true');
        expect(child.getAttribute('aria-current')).toBe('page');
      }
    }
  });

  it('characterizes mobile focus, remeasurement, and effect cleanup (#432)', async () => {
    await render(standaloneSiteSeed('broadside'), '/', '');
    const button = hamburger('home-mobile-navigation');
    const panel = document.getElementById('home-mobile-navigation') as HTMLElement;
    let top = 83.2;
    panel.getBoundingClientRect = () => ({ top }) as DOMRect;
    button.focus();
    await openMenu(panel.id);
    expect(document.activeElement).toBe(button);
    expect(panel.style.getPropertyValue('--events-menu-top')).toBe('85px');
    for (const [offset, event, expected] of [[30, 'resize', '31px'], [-10, 'scroll', '1px']] as const) {
      top = offset;
      await act(async () => window.dispatchEvent(new Event(event)));
      expect(panel.style.getPropertyValue('--events-menu-top')).toBe(expected);
    }
    const outside = container.querySelector<HTMLAnchorElement>('a[href="#main-content"]')!;
    await act(async () => outside.focus());
    expect(document.activeElement).toBe(outside); // Non-modal: no focus trap or focus-out dismissal.
    expect(panel.hidden).toBe(false);
    await act(async () => escape(button));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    top = 200;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(panel.style.getPropertyValue('--events-menu-top')).toBe('1px');
  });

  it.each(['site', 'event', 'family', 'brand'].flatMap((page) => [false, true].flatMap((external) => ['visible', 'sold-out', 'sales-closed', 'already-ticketed'].map((state) => ({ page, external, state })))))('preserves shared desktop entry targets, labels and current state: %s (#432)', async ({ page, external, state }) => {
    const route = page === 'site' ? '/news' : '/events/brand-2027/schedule';
    const ticket = { ...publicEventNav('brand-2027').filter(isNavGroup)[0].children[0], href: external ? 'https://tickets.example.com/' : '/events/brand-2027/register', external };
    const entries = buildNavTree(seedRowsFromNavEntries([
      { ...ticket, label: 'Passes' },
      { ...ticket, label: 'Tickets' },
      { label: 'Sales', children: [{ ...ticket, label: 'Admission' }] },
      { href: route, label: 'Tickets' },
      { href: 'https://partner.example.com/', label: 'Partner', external: true },
    ]));
    const seed = page === 'site' ? standaloneSiteSeed('orbit') : page === 'family' ? familySeed() : standaloneEventSeed('orbit');
    seed.registerCta = { href: ticket.href, label: 'Buy Tickets', external };
    seed.showRegisterCta = state === 'visible';
    if (state !== 'visible') seed.registerCta = null;
    seed.siteNav = entries;
    seed.eventNavOverride = entries;
    if (seed.family) seed.family.parentNav = entries;
    await render(seed, route, page === 'site' ? '' : 'brand-2027', page === 'brand');
    if (page === 'event') expect(container.querySelectorAll('a.vt-register-cta')).toHaveLength(state === 'visible' ? 2 : 0);
    const label = page === 'site' ? 'Primary' : page === 'event' ? 'Event navigation' : page === 'brand' ? 'Events' : 'Brand 2027';
    const scopes = [container.querySelector(`nav[aria-label="${label}"]`)!];
    if (page === 'family') scopes.push(container.querySelector('nav[aria-label="Brand"]')!);
    for (const scope of scopes) {
      const links = [...scope.querySelectorAll('a')].filter((a) => ['Passes', 'Admission', 'Tickets', 'Partner'].includes(a.textContent!));
      expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel'), a.getAttribute('aria-current'), a.getAttribute('title')])).toEqual([
        ['Passes', ticket.href, external ? '_blank' : null, external ? 'noopener noreferrer' : null, null, null],
        ['Tickets', ticket.href, external ? '_blank' : null, external ? 'noopener noreferrer' : null, null, page === 'event' ? 'View ticket pricing and tiers' : null],
        ['Admission', ticket.href, external ? '_blank' : null, external ? 'noopener noreferrer' : null, null, null],
        ['Tickets', route, null, null, 'page', page === 'event' ? 'View ticket pricing and tiers' : null],
        ['Partner', 'https://partner.example.com/', '_blank', 'noopener noreferrer', null, null],
      ]);
    }
    for (const link of container.querySelectorAll('a')) {
      if (['Passes', 'Admission'].includes(link.textContent!)) expect(link.getAttribute('title')).toBeNull();
      if (link.textContent === 'Tickets') expect(link.getAttribute('title')).toBe(
        page === 'event' && scopes[0].contains(link) ? 'View ticket pricing and tiers' : null);
    }
  });

  it('preserves default and saved-default tooltip scope across desktop and mobile (#432)', async () => {
    for (const page of ['event', 'family', 'brand']) {
      for (const saved of [false, true]) {
        const seed = page === 'family' ? familySeed() : eventBrand();
        if (saved) seed.eventNavOverride = buildNavTree(seedRowsFromNavEntries(publicEventNav(seed.eventSlug)));
        await render(seed, '/events/brand-2027', seed.eventSlug, page === 'brand');
        const links = [...container.querySelectorAll('a[href="/events/brand-2027/register"]')];
        expect(links.length).toBeGreaterThanOrEqual(4);
        for (const link of links) expect(link.hasAttribute('title')).toBe(false);
      }
    }
  });

  it.each(['standalone', 'family'])('renders site/event mobile ids and brand fallbacks (%s, #432)', async (variant) => {
    for (const event of [false, true]) {
      const seed = event ? standaloneEventSeed('orbit') : standaloneSiteSeed('orbit');
      if (variant === 'family') seed.family = familySeed().family;
      for (const name of [null, '', '  ', '  Named brand  ']) {
        await render({ ...seed, name: name ?? '', logoUrl: null }, event ? '/events/brand-2027' : '/', name === null ? 'unseeded' : seed.eventSlug);
        const id = event || name === null ? 'event-mobile-navigation' : 'home-mobile-navigation';
        const panel = container.querySelector(`[id="${id}"]`) as HTMLElement;
        expect(panel?.id).toBe(id);
        expect(container.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
        expect(hamburger(id)?.getAttribute('aria-controls')).toBe(panel.id);
        expect(panel.hidden).toBe(true);
        if (variant === 'standalone') {
          expect(container.querySelector('[data-testid="public-header-brand-name"]')?.textContent ?? '').toBe(name?.trim() ?? '');
        }
        await openMenu(id);
        await act(async () => root.render(null));
      }
    }
  });

  it('keeps mobile disclosure usable across rerenders and node replacement (#432)', async () => {
    let menu!: ReturnType<typeof usePublicMobileMenu>;
    function Harness({ replacement = false }: { replacement?: boolean }) {
      menu = usePublicMobileMenu('/', '');
      return createElement('div', null,
        createElement('button', { ref: menu.menuButtonRef, onClick: menu.toggleMenu }, 'Menu'),
        createElement(replacement ? 'nav' : 'section', { ref: menu.setMobileMenu, onKeyDown: menu.onMenuKeyDown }));
    }
    await act(async () => root.render(createElement(Harness)));
    await act(async () => root.render(createElement(Harness)));
    expect(menu.sidebarOpen).toBe(false);
    await click(container.querySelector('button')!);
    expect(menu.sidebarOpen).toBe(true);
    await act(async () => root.render(createElement(Harness, { replacement: true })));
    expect(menu.sidebarOpen).toBe(true);
    const panel = container.querySelector('nav')!;
    panel.getBoundingClientRect = () => ({ top: 42 }) as DOMRect;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(panel.style.getPropertyValue('--events-menu-top')).toBe('43px');
    await act(async () => escape(panel));
    expect(menu.sidebarOpen).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('button'));
    await click(container.querySelector('button')!);
    const cleanup = vi.spyOn(window, 'removeEventListener');
    await act(async () => root.render(null));
    const measure = vi.spyOn(panel, 'getBoundingClientRect');
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('scroll'));
    expect(measure).not.toHaveBeenCalled();
    expect(cleanup.mock.calls.map(([event]) => event)).toEqual(['resize', 'scroll']);
  });

  it.each(['standalone', 'family', 'brand'])('passes one normalized CTA and resolved current state to standalone headers (#432)', async (variant) => {
    const header = vi.spyOn(standalone, 'PublicStandaloneHeader');
    for (const event of [false, true]) {
      for (const external of [undefined, true]) {
        nav.eventSlug = event ? 'brand-2027' : '';
        nav.pathname = event ? '/events/brand-2027/passes' : '/';
        const href = external ? 'https://partner.example.com/' : nav.pathname;
        const brand = event ? standaloneEventSeed('orbit') : standaloneSiteSeed('orbit');
        if (variant === 'family') brand.family = familySeed().family;
        brand.registerCta = { href, label: 'Buy Tickets', external: Boolean(external) };
        brand.showRegisterCta = true;
        const phase = { key: 'tickets' as const, label: 'Tickets available', startsAt: '2026-09-15T12:00:00.000Z',
          primaryCta: { href, text: 'Join updates', external: external as boolean }, secondaryCta: null, showKeys: [], hideKeys: [] };
        await act(async () => root.render(createElement(PublicLayoutClient, { initialBrand: brand, initialHomepageCampaignPhase: phase, siteChrome: variant === 'brand' ? parseSiteChrome({ presentation: 'brand' }) : null })));
        if (variant === 'standalone') expect(header.mock.lastCall![0].cta?.external).toBe(Boolean(external));
        const links = [...container.querySelectorAll('header a')].filter((a) => a.textContent === (event ? 'Buy Tickets' : 'Join updates'));
        expect(links).toHaveLength(2);
        for (const link of links) expect([link.textContent, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('aria-current'), link.getAttribute('aria-label'), link.getAttribute('rel')])
          .toEqual([event ? 'Buy Tickets' : 'Join updates', href, external ? '_blank' : null, event && !external && variant !== 'standalone' && !(variant === 'brand' && link.closest('#site-chrome-mobile-navigation')) ? 'page' : null, event ? 'Buy tickets for this event' : 'Join updates', external ? 'noopener noreferrer' : null]);
        await act(async () => root.render(null));
      }
    }
    header.mockRestore();
  });

  it('hydrates the public entry point with stable landmarks, provider context, theme and campaign bridge (#432)', async () => {
    function Content() {
      return createElement('p', { 'data-marketing': useMarketingTrackersPresent() }, 'Page body');
    }
    const phase = {
      key: 'tickets' as const, label: 'Tickets available', startsAt: '2026-09-15T12:00:00.000Z',
      primaryCta: { text: 'Join updates', href: '#subscribe', external: false },
      secondaryCta: null, showKeys: [], hideKeys: [],
    };
    nav.pathname = '/';
    nav.eventSlug = '';
    const tree = createElement(PublicLayoutClient, { initialBrand: standaloneSiteSeed('broadside') },
      createElement(HomepageCampaignPhaseBridge, { phase }), createElement(Content));
    await act(async () => root.unmount());
    container.innerHTML = renderToString(tree);
    const before = container.querySelector('header');
    const errors: unknown[] = [];
    await act(async () => { root = hydrateRoot(container, tree, { onRecoverableError: (error) => errors.push(error) }); });
    expect(errors).toEqual([]);
    expect(container.querySelector('header')).toBe(before);
    expect(container.querySelector('[data-testid="public-shell"]')?.getAttribute('data-visual-template')).toBe('broadside');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('#main-content');
    const main = container.querySelector('main')!;
    expect(main.id).toBe('main-content');
    expect(main.tabIndex).toBe(-1);
    expect(main.querySelector('[data-marketing="true"]')?.textContent).toBe('Page body');
    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(container.querySelector('footer')).not.toBeNull();
    expect(main.querySelector('footer')).toBeNull();
    expect([...container.querySelectorAll('a[href="#subscribe"]')].map((a) => a.textContent)).toEqual(['Join updates', 'Join updates']);
    await openMenu('home-mobile-navigation');
    expect(container.querySelector('a[aria-label="Brand Events — home"]')?.getAttribute('href')).toBe('/');
  });

  describe.each(['orbit', 'broadside'] as const)('standalone headers, %s template', (template) => {
    it.each([
      { page: 'event', panelId: 'event-mobile-navigation', label: 'Event navigation mobile' },
      { page: 'site', panelId: 'home-mobile-navigation', label: 'Primary mobile' },
    ])('$page menu: collapsed siblings, keyboard, reset and measured panel top', async ({ page, panelId, label }) => {
      const event = page === 'event';
      await render(
        event ? standaloneEventSeed(template) : standaloneSiteSeed(template),
        event ? '/events/brand-2027' : '/',
        event ? 'brand-2027' : ''
      );
      expect(container.querySelector('header')?.getAttribute('data-nav-variant')).toBe(template === 'broadside' ? 'editorial-light' : 'compact-dark');
      if (event) {
        for (const cta of [null, { href: '/events/brand-2027/register', external: false, label: 'Buy Tickets' }, { href: 'https://partner.example.com/', external: true, label: 'Register' }]) {
          await render({ ...standaloneEventSeed(template), registerCta: cta }, '/events/brand-2027/register', 'brand-2027');
          const links = [...container.querySelectorAll<HTMLAnchorElement>('a.vt-register-cta')];
          expect(links).toHaveLength(cta ? 2 : 0);
          for (const link of links) {
            expect([link.textContent, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('aria-current'), link.getAttribute('aria-label')]).toEqual([cta!.label, cta!.href, cta!.external ? '_blank' : null, cta!.external ? null : 'page', cta!.external ? 'Register for this event' : 'Buy tickets for this event']);
            expect(link.className).toContain(template === 'broadside' ? 'bg-nebula-700' : 'bg-[#0055FF]');
          }
        }
        await render(standaloneEventSeed(template), '/events/brand-2027', 'brand-2027');
      }
      expect(container.querySelector('[data-testid="parent-site-bar"]')).toBeNull();
      const panel = document.getElementById(panelId) as HTMLElement;
      panel.getBoundingClientRect = () =>
        ({ top: 84, left: 0, bottom: 984, right: 390, height: 900, width: 390, x: 0, y: 84, toJSON: () => ({}) }) as DOMRect;
      await openMenu(panelId);
      expect(panel.style.getPropertyValue('--events-menu-top')).toBe('85px');

      const menu = container.querySelector(`nav[aria-label="${label}"]`) as HTMLElement;
      // Config order: the plain link, then both groups, collapsed (children hidden).
      expect(
        [...menu.querySelectorAll('a, button')]
          .filter((el) => !el.closest('[hidden]'))
          .map((el) => `${el.tagName}:${el.textContent}`)
          .slice(0, 3)
      ).toEqual(['A:Schedule', 'BUTTON:Get Involved', 'BUTTON:Event Info']);
      expect(expanded(menu)).toEqual([]);

      const getInvolved = groupButton(menu, 'Get Involved');
      await click(getInvolved);
      const partner = menu.querySelector('a[href="https://partner.example.com/"]') as HTMLAnchorElement;
      expect(partner.closest('[role="group"]')?.hasAttribute('hidden')).toBe(false);
      expect(partner.getAttribute('target')).toBe('_blank');
      expect(partner.getAttribute('rel')).toBe('noopener noreferrer');

      await click(groupButton(menu, 'Event Info'));
      expect(expanded(menu)).toEqual(['Event Info']);

      const faq = menu.querySelector('a[href="/events/brand-2027/faq"]') as HTMLAnchorElement;
      faq.focus();
      await act(async () => escape(faq));
      expect(expanded(menu)).toEqual([]);
      expect(document.activeElement).toBe(groupButton(menu, 'Event Info'));
      expect(panel.hidden).toBe(false);

      await click(getInvolved);
      await act(async () => escape(getInvolved));
      expect(document.activeElement).toBe(getInvolved);
      // Close with a group left open: Escape on the plain link, outside any group.
      await click(groupButton(menu, 'Event Info'));
      expect(expanded(menu)).toEqual(['Event Info']);
      await act(async () => escape(menu.querySelector('a') as HTMLAnchorElement));
      expect(panel.hidden).toBe(true);
      expect(document.activeElement).toBe(hamburger(panelId));

      await openMenu(panelId);
      expect(expanded(menu)).toEqual([]);

      // Route away and back with a group open: it stays collapsed.
      await click(groupButton(menu, 'Get Involved'));
      const seed = event ? standaloneEventSeed(template) : standaloneSiteSeed(template);
      const home = event ? '/events/brand-2027' : '/';
      await render(seed, event ? '/events/brand-2027/schedule' : '/about', event ? 'brand-2027' : '');
      await render(seed, home, event ? 'brand-2027' : '');
      const returned = container.querySelector(`nav[aria-label="${label}"]`) as HTMLElement;
      expect(document.getElementById(panelId)?.hidden).toBe(false);
      expect(expanded(returned)).toEqual([]);
    });
  });
});
