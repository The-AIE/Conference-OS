/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2039: hamburger-menu groups are collapsed disclosures in all three mobile
 * renderers (family panel, standalone event menu, standalone site menu).
 * Colors, scrollbar chrome and scrolling are verified in a real browser.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '' }));

vi.mock('next/navigation', () => ({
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
}));

import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import type { NavEntry } from '../../src/lib/public-event-nav';
import { featuredEventBarState, type PublicFamilyNav } from '../../src/lib/public-header-nav';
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

function shell(brand: PublicBrandPayload) {
  return createElement(
    PublicLayoutClient,
    { initialBrand: brand },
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

  async function render(brand: PublicBrandPayload, pathname: string, eventSlug: string) {
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => root.render(shell(brand)));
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
