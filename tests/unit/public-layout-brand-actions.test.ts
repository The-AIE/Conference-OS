/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Brand presentation replaces the standard header. The homepage campaign
 * CTA and the help control still have to be reachable, and an event route
 * with no parent family still shows the register CTA.
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSiteChrome, type SiteChromeConfig } from '@/lib/site-chrome-config';
import type { PublicBrandPayload } from '@/lib/public-brand';
import { featuredEventBarState, type PublicFamilyNav } from '@/lib/public-header-nav';
import { DEFAULT_VISUAL_TEMPLATE } from '@/lib/visual-templates';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '' }));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode }) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('next/navigation', () => ({
  useSelectedLayoutSegments: () => [],
  useParams: () => (nav.eventSlug ? { eventSlug: nav.eventSlug } : {}),
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => createElement('a', { href: '/sign-in', 'data-testid': 'user-button' }, 'Sign in'),
}));
vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: () => createElement('button', { type: 'button', 'data-testid': 'help-button' }, 'Help'),
}));
vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
}));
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
  Bell: (props: object) => createElement('svg', props),
  BellPlus: (props: object) => createElement('svg', props),
  ArrowUpRight: (props: object) => createElement('svg', props),
}));

import PublicLayoutClient from '@/app/(public)/public-layout-client';

const EVENT = { slug: 'example-conf', name: 'Example Conf', dates: 'Apr 18–20', city: 'Example City' };

const PHASE: ResolvedCampaignPhase = {
  key: 'tickets',
  label: 'Tickets available',
  startsAt: '2026-09-15T12:00:00.000Z',
  primaryCta: { text: 'Join the list', href: '#subscribe', external: false },
  secondaryCta: null,
  showKeys: [],
  hideKeys: [],
};

function brandChrome(): SiteChromeConfig {
  return parseSiteChrome({
    presentation: 'brand',
    header: { logo: { alt: 'Example' } },
    footer: { variant: 'brand', copyrightHolder: 'Example Org' },
  });
}

function eventBrand(overrides: Partial<PublicBrandPayload> = {}): PublicBrandPayload {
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
    ...overrides,
  };
}

function family(overrides: Partial<PublicFamilyNav> = {}): PublicFamilyNav {
  return {
    parentSiteUrl: 'https://example.org',
    parentSiteName: 'Example Conf',
    parentLogoUrl: null,
    parentNav: [{ href: 'https://example.org/about', label: 'About the org', external: true }],
    routeEvent: null,
    featured: { event: EVENT, ...featuredEventBarState(eventBrand()) },
    pastEvents: [],
    ...overrides,
  };
}

describe('brand header actions', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(
    brand: PublicBrandPayload,
    pathname: string,
    eventSlug = '',
    phase: ResolvedCampaignPhase | null = null,
  ) {
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          {
            initialBrand: brand,
            initialHomepageCampaignPhase: phase,
            siteChrome: brandChrome(),
          },
          createElement('div', null, 'Page body'),
        ),
      );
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

  function helpButton(): Element {
    const header = container.querySelector('[data-header-layout="site-chrome"]');
    const help = header?.querySelector('[data-testid="help-button"]');
    expect(help).not.toBeNull();
    const menu = container.querySelector('#site-chrome-mobile-navigation');
    expect(menu?.contains(help!)).toBe(false);
    return help!;
  }

  it('shows the homepage campaign CTA in the desktop action area and in the mobile menu', async () => {
    // Brand desktop starts at lg (1024). 1280 is the desktop width for this scenario.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    await render({ ...eventBrand(), eventSlug: '', name: 'Example', registerCta: null, showRegisterCta: false }, '/', '', PHASE);
    expect(window.innerWidth).toBeGreaterThanOrEqual(1024);
    const desktop = container.querySelector('[data-testid="site-chrome-ctas"]');
    expect(desktop?.className).toContain('lg:flex');
    const cta = desktop?.querySelector('a[href="#subscribe"]');
    expect(cta).not.toBeNull();
    expect(cta?.textContent).toBe('Join the list');
    expect(cta?.getAttribute('aria-label')).toBe('Join the list');
    expect(cta?.className ?? '').not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    expect(cta?.className ?? '').not.toContain('sr-only');
    expect(container.querySelector('[data-testid="events-bar"]')).toBeNull();
    expect(container.querySelector('#site-chrome-mobile-navigation')?.textContent ?? '').toContain('Join the list');
    const help = helpButton();
    expect(help.textContent).toBe('Help');
    expect(help.className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    expect(help.closest('[data-header-layout="site-chrome"]')).not.toBeNull();
  });

  it('renders the help control on a brand event page', async () => {
    await render(eventBrand(), `/events/${EVENT.slug}`, EVENT.slug);
    expect(helpButton()).not.toBeNull();
  });

  it('keeps the register CTA when a brand event route has no family', async () => {
    const brand = eventBrand();
    expect(brand.family ?? null).toBeNull();
    expect(brand.showRegisterCta).toBe(true);
    await render(brand, `/events/${EVENT.slug}`, EVENT.slug);
    const barLink = container.querySelector('[data-testid="events-bar"] a[aria-label="Buy tickets for this event"]');
    const menuLink = container.querySelector('#site-chrome-mobile-navigation a[aria-label="Buy tickets for this event"]');
    expect(barLink).not.toBeNull();
    expect(barLink?.textContent).toBe('Buy Tickets');
    expect(barLink?.className ?? '').not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    expect(menuLink).not.toBeNull();
    expect(menuLink?.textContent).toBe('Buy Tickets');
  });

  it('keeps the register CTA when the parent URL is rejected', async () => {
    await render(
      eventBrand({ family: family({ parentSiteUrl: 'not a url' }) }),
      `/events/${EVENT.slug}`,
      EVENT.slug,
    );
    expect(container.querySelector('[data-testid="events-bar"] a[aria-label="Buy tickets for this event"]')).not.toBeNull();
  });

  it('lets a real family hide the register CTA', async () => {
    await render(
      eventBrand({
        eventSlug: 'other-conf',
        name: 'Other Conf',
        showRegisterCta: false,
        registerCta: null,
        family: family(),
      }),
      '/events/other-conf',
      'other-conf',
    );
    expect(container.querySelector('[data-header-layout="site-chrome"]')).not.toBeNull();
    expect(container.querySelector('a[aria-label="Buy tickets for this event"]')).toBeNull();
    expect(container.querySelector('a[aria-label="Register for this event"]')).toBeNull();
  });

  it('still shows the family register CTA when the family asks for it', async () => {
    await render(eventBrand({ family: family() }), `/events/${EVENT.slug}`, EVENT.slug);
    expect(container.querySelector('[data-testid="events-bar"] a[aria-label="Buy tickets for this event"]')).not.toBeNull();
  });
});
