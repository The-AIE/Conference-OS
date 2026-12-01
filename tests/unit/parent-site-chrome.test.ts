/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The parent bar and the site footer render the tenant's fields. Two
 * different parentNav fixtures must produce two different rows. A parent
 * URL of null is the single header. No hostname picks a different shell.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', eventSlug: '' }));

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
  ContextualHelpPanel: () => createElement('button', { 'data-testid': 'help-button' }, 'Help'),
}));
vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
  isRendered: () => true,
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
  BellPlus: (props: object) => createElement('svg', props),
}));

import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import { featuredEventBarState, type PublicFamilyNav } from '../../src/lib/public-header-nav';
import { DEFAULT_VISUAL_TEMPLATE } from '../../src/lib/visual-templates';

const EVENT = { slug: 'example-conf', name: 'Example Conf', dates: 'Apr 18–20', city: 'Example City' };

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

function family(overrides: Partial<PublicFamilyNav> = {}): PublicFamilyNav {
  return {
    parentSiteUrl: 'https://example.org',
    parentSiteName: 'Example Conf',
    parentLogoUrl: null,
    parentNav: [{ href: 'https://example.org/organizer-row', label: 'Organizer row', external: true }],
    routeEvent: null,
    featured: { event: EVENT, ...featuredEventBarState(eventBrand()) },
    pastEvents: [],
    ...overrides,
  };
}

function siteBrand(fam?: PublicFamilyNav | null): PublicBrandPayload {
  return {
    eventSlug: '',
    name: 'Example Conf Events',
    logoUrl: null,
    registerCta: null,
    externalTicketUrl: null,
    showRegisterCta: false,
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
    ...(fam ? { family: fam } : {}),
  };
}

describe('config-driven parent chrome', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(brand: PublicBrandPayload, pathname: string, eventSlug = '') {
    nav.pathname = pathname;
    nav.eventSlug = eventSlug;
    await act(async () => {
      root.render(createElement(PublicLayoutClient, { initialBrand: brand }, createElement('div', null, 'Page body')));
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

  function expectSingleHeader(kind: 'event' | 'site') {
    expect(container.querySelector('[data-testid="parent-site-bar"]')).toBeNull();
    expect(container.querySelector('[data-header-layout]')).toBeNull();
    if (kind === 'event') {
      expect(container.querySelector('a[aria-label="Example Conf — home"]')?.getAttribute('href')).toBe(
        '/events/example-conf',
      );
      expect(container.querySelector('nav[aria-label="Event navigation"]')).not.toBeNull();
    } else {
      expect(container.querySelector('a[aria-label="Example Conf Events — home"]')?.getAttribute('href')).toBe('/');
      expect(container.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
      expect(container.querySelector('#home-mobile-navigation nav[aria-label="Primary mobile"]')).not.toBeNull();
    }
  }

  it('renders the single header when parentSiteUrl is null', async () => {
    const cleared = family({ parentSiteUrl: null as unknown as string });
    await render({ ...eventBrand(), family: cleared }, `/events/${EVENT.slug}/schedule`, EVENT.slug);
    expectSingleHeader('event');
    expect(container.textContent).not.toContain('Organizer row');

    await render(siteBrand(cleared), '/', '');
    expectSingleHeader('site');
    expect(container.textContent).not.toContain('Organizer row');
  });

  it('renders the single header when there is no parent payload at all', async () => {
    await render(eventBrand(), `/events/${EVENT.slug}/schedule`, EVENT.slug);
    expectSingleHeader('event');
    await render(siteBrand(), '/', '');
    expectSingleHeader('site');
  });

  it('renders each parentNav fixture as its own rows, including Organizer row', async () => {
    const example = family({
      parentSiteUrl: 'https://example.org',
      parentSiteName: 'Example Conf',
      parentNav: [{ href: 'https://example.org/organizer-row', label: 'Organizer row', external: true }],
    });
    const acme = family({
      parentSiteUrl: 'https://acme.example',
      parentSiteName: 'Acme',
      parentNav: [
        { href: 'https://acme.example/hall', label: 'Organizer row', external: true },
        { href: 'https://acme.example/desk', label: 'Acme desk', external: true },
      ],
    });

    await render(siteBrand(example), '/', '');
    const exampleNav = container.querySelector('nav[aria-label="Example Conf"]') as HTMLElement;
    expect(exampleNav).not.toBeNull();
    const exampleRow = [...exampleNav.querySelectorAll('a')].find((anchor) => anchor.textContent === 'Organizer row');
    expect(exampleRow?.getAttribute('href')).toBe('https://example.org/organizer-row');
    expect(container.textContent).not.toContain('Acme desk');
    expect(container.querySelector('[data-testid="parent-site-bar"] a[aria-label="Example Conf home"]')?.getAttribute('href')).toBe(
      'https://example.org',
    );

    await render(siteBrand(acme), '/', '');
    const acmeNav = container.querySelector('nav[aria-label="Acme"]') as HTMLElement;
    expect(acmeNav).not.toBeNull();
    const acmeRow = [...acmeNav.querySelectorAll('a')].find((anchor) => anchor.textContent === 'Organizer row');
    expect(acmeRow?.getAttribute('href')).toBe('https://acme.example/hall');
    expect([...acmeNav.querySelectorAll('a')].some((anchor) => anchor.textContent === 'Acme desk')).toBe(true);
    expect(container.querySelector('a[href="https://example.org/organizer-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="parent-site-bar"] a[aria-label="Acme home"]')?.getAttribute('href')).toBe(
      'https://acme.example',
    );
  });

  it('renders https://tenant.example.invalid like any other parent', async () => {
    const neutral = family();
    await render(siteBrand(neutral), '/', '');
    const neutralClass = container.querySelector('[data-parent-bar]')?.className;
    expect(neutralClass).toBeTruthy();
    expect(container.querySelector('[data-testid="public-footer"]')?.textContent).toContain('Powered by ConferenceOS');

    const former = family({
      parentSiteUrl: 'https://tenant.example.invalid',
      parentSiteName: 'Example Conf',
      parentNav: [{ href: 'https://tenant.example.invalid/organizer-row', label: 'Organizer row', external: true }],
    });
    await render(siteBrand(former), '/', '');
    expect(container.querySelector('[data-header-layout="atai-site"]')).toBeNull();
    expect(container.querySelector('[data-parent-bar]')?.className).toBe(neutralClass);
    const row = [...container.querySelectorAll('nav[aria-label="Example Conf"] a')].find(
      (anchor) => anchor.textContent === 'Organizer row',
    );
    expect(row?.getAttribute('href')).toBe('https://tenant.example.invalid/organizer-row');
    expect(container.textContent).not.toContain('Produced by');
    expect(container.querySelector('[data-testid="public-footer"]')).not.toBeNull();
  });

  it('uses the product footer on site pages and leaves the event footer to the event layout', async () => {
    await render(siteBrand(family()), '/', '');
    const footer = container.querySelector('[data-testid="public-footer"]') as HTMLElement;
    expect(footer).not.toBeNull();
    expect(footer.textContent).toContain('Powered by ConferenceOS');
    expect(footer.textContent).not.toContain('Produced by');

    await render({ ...eventBrand(), family: family() }, `/events/${EVENT.slug}/schedule`, EVENT.slug);
    expect(container.querySelector('[data-testid="public-footer"]')).toBeNull();
    expect(container.querySelector('[data-testid="parent-site-bar"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Produced by');
  });
});
