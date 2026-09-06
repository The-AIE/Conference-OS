/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const navMocks = vi.hoisted(() => ({
  pathname: '/events/ai-space-jam/schedule',
  eventSlug: 'ai-space-jam',
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ eventSlug: navMocks.eventSlug }),
  usePathname: () => navMocks.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => createElement('div', { 'data-testid': 'user-button' }),
}));

vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: () => null,
}));

vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
}));

vi.mock('@/components/analytics-tracker', () => ({
  AnalyticsTracker: () => null,
}));

vi.mock('@/components/space-background', () => ({
  SpaceBackground: () => null,
}));

vi.mock('lucide-react', () => ({
  Menu: (props: object) => createElement('svg', props),
  X: (props: object) => createElement('svg', props),
  Rocket: (props: object) => createElement('svg', props),
  ChevronDown: (props: object) => createElement('svg', props),
  LayoutGrid: (props: object) => createElement('svg', props),
  List: (props: object) => createElement('svg', props),
  Clock: (props: object) => createElement('svg', props),
  MapPin: (props: object) => createElement('svg', props),
  Video: (props: object) => createElement('svg', props),
}));

import PublicLayoutClient from '../../src/app/(public)/public-layout-client';
import ScheduleClient from '../../src/app/(public)/events/[eventSlug]/schedule/schedule-client';
import { SpeakerCard } from '../../src/components/speaker-card';
import type { PublicBrandPayload } from '../../src/lib/public-brand';
import { DEFAULT_VISUAL_TEMPLATE } from '../../src/lib/visual-templates';

function testBrand(eventSlug: string): PublicBrandPayload {
  return {
    eventSlug,
    name: eventSlug ? 'AI Space Jam' : 'Test Org',
    logoUrl: null,
    registerCta: eventSlug
      ? {
          href: `/events/${eventSlug}/register`,
          external: false,
          label: 'Buy Tickets',
        }
      : null,
    externalTicketUrl: null,
    showRegisterCta: Boolean(eventSlug),
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
    eventNavOverride: eventSlug ? null : undefined,
    siteNav: eventSlug ? undefined : undefined,
  };
}

function source(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

describe('public a11y batch (#403–#405)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    navMocks.pathname = '/events/ai-space-jam/schedule';
    navMocks.eventSlug = 'ai-space-jam';
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('public layout exposes skip link, main target, mobile nav id, and aria-current', async () => {
    // #322 round-1 fix (Codex MEDIUM): on event routes, PublicLayout itself
    // no longer renders the `<main id="main-content">` wrapper — the nested
    // event layout (events/[eventSlug]/layout.tsx) owns that landmark so its
    // EventPublicFooter can render as a *sibling* of <main> instead of
    // nested inside it. Simulate that contract here: the child passed to
    // PublicLayoutClient supplies its own `<main id="main-content">`, matching
    // what the real nested layout renders.
    // #1127: brand is server-seeded via initialBrand (no client fetch).
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          { initialBrand: testBrand('ai-space-jam') },
          createElement(
            'main',
            { id: 'main-content', tabIndex: -1 },
            createElement('p', null, 'Page body')
          )
        )
      );
    });

    const skip = container.querySelector<HTMLAnchorElement>('a[href="#main-content"]');
    expect(skip).not.toBeNull();
    expect(skip?.textContent).toMatch(/skip to main content/i);

    const main = container.querySelector('#main-content');
    expect(main?.tagName).toBe('MAIN');
    // PublicLayout must not add a second wrapping <main> around the child's
    // own <main> on event routes — exactly one landmark, supplied once.
    expect(container.querySelectorAll('main')).toHaveLength(1);

    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-controls="event-mobile-navigation"]'
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');

    // Target must exist even while the menu is collapsed.
    const mobileNav = container.querySelector('#event-mobile-navigation');
    expect(mobileNav).not.toBeNull();

    const current = container.querySelectorAll('[aria-current="page"]');
    expect(current.length).toBeGreaterThan(0);
    expect(
      Array.from(current).some((el) => el.getAttribute('href')?.includes('/schedule'))
    ).toBe(true);
  });

  it('schedule track filters use group + aria-pressed, not incomplete tabs', async () => {
    await act(async () => {
      root.render(
        createElement(ScheduleClient, {
          eventSlug: 'ai-space-jam',
          timezone: 'America/New_York',
          tracks: [
            { id: 't1', name: 'Main', color: '#0055FF' },
            { id: 't2', name: 'Workshops', color: '#ef8b39' },
          ],
          sessions: [],
        })
      );
    });

    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('[role="tab"]')).toBeNull();

    const trackGroup = container.querySelector(
      '[role="group"][aria-labelledby="track-nav-label"]'
    );
    expect(trackGroup).not.toBeNull();
    const pressed = trackGroup?.querySelectorAll('[aria-pressed]');
    expect(pressed?.length).toBeGreaterThanOrEqual(2);
  });

  it('speaker card uses a single heading for the name; talk titles are not sibling h3s', async () => {
    await act(async () => {
      root.render(
        createElement(SpeakerCard, {
          speakerName: 'Lyra Kest',
          eventSlug: 'ai-space-jam',
          talks: [
            {
              title: 'Opening Keynote',
              sessionType: 'KEYNOTE',
              startTime: '2026-09-12T14:00:00.000Z',
              roomName: 'Hall A',
              sessionId: 's1',
            },
            {
              title: 'Panel: Future of Agents',
              sessionType: 'PANEL',
              startTime: '2026-09-12T16:00:00.000Z',
              roomName: 'Hall B',
              sessionId: 's2',
            },
          ],
        })
      );
    });

    const headings = container.querySelectorAll('h3');
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe('Lyra Kest');
    expect(container.textContent).toContain('Opening Keynote');
    expect(container.textContent).toContain('Panel: Future of Agents');
  });

  it('venue block on event landing is not a top-level h2 in source', () => {
    const src = source(
      'src/app/(public)/events/[eventSlug]/components/landing-sections/_shared.tsx'
    );
    // Location metadata uses a styled paragraph, not a section heading.
    expect(src).toMatch(
      /<p className="text-xl font-semibold text-gray-900">\{venue\.name\}<\/p>/
    );
    expect(src).not.toMatch(
      /<h2 className="text-xl font-semibold text-gray-900">\{venue\.name\}<\/h2>/
    );
  });

  it('public forms wire labels, names, and required semantics in source', () => {
    const group = source(
      'src/app/(public)/events/[eventSlug]/register/group/group-client.tsx'
    );
    expect(group).toContain('htmlFor="group-purchaser-first-name"');
    expect(group).toContain('id="group-purchaser-first-name"');
    expect(group).toContain('autoComplete="given-name"');
    expect(group).toContain('htmlFor="group-billing-company"');

    const scholarship = source(
      'src/app/(public)/events/[eventSlug]/scholarships/apply/scholarship-apply-form.tsx'
    );
    expect(scholarship).toContain('aria-required="true"');
    expect(scholarship).toContain('autoComplete="email"');
    expect(scholarship).toMatch(/required[\s\S]*aria-required="true"/);

    const volunteer = source(
      'src/app/(public)/events/[eventSlug]/volunteers/volunteer-signup-client.tsx'
    );
    expect(volunteer).toContain('name="needId"');
    expect(volunteer).toContain('name="name"');
    expect(volunteer).toContain('name="email"');
    expect(volunteer).toContain('htmlFor="volunteer-name"');
    expect(volunteer).toContain('id="volunteer-name"');

    const cfp = source('src/app/(public)/events/[eventSlug]/cfp/cfp-form.tsx');
    expect(cfp).toContain('htmlFor="cfp-first-name"');
    expect(cfp).toContain('id="cfp-first-name"');
    expect(cfp).toContain('aria-required="true"');
    expect(cfp).toContain('autoComplete="given-name"');

    const review = source(
      'src/app/(public)/events/[eventSlug]/review/review-form.tsx'
    );
    expect(review).toContain('name="comment"');
    expect(review).toContain('name="attendeeName"');
    expect(review).toContain('htmlFor="review-comment"');

    const register = source(
      'src/app/(public)/events/[eventSlug]/register/register-client.tsx'
    );
    expect(register).toContain('htmlFor="register-billing-company"');
    expect(register).toContain('name="billingCompany"');
    expect(register).toContain('autoComplete="organization"');
  });

  it('site-level pages (no eventSlug) still get their own <main> from PublicLayout', async () => {
    // Regression guard for the #322 round-1 fix above: only event routes
    // skip PublicLayout's <main> wrap (the nested event layout supplies its
    // own). Site-level pages must be unaffected.
    navMocks.pathname = '/';
    navMocks.eventSlug = '';
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          { initialBrand: testBrand('') },
          createElement('p', null, 'Homepage body')
        )
      );
    });

    const main = container.querySelector('#main-content');
    expect(main?.tagName).toBe('MAIN');
    expect(main?.textContent).toContain('Homepage body');
  });

  it('keeps the request-scoped homepage CTA identical in desktop and mobile header', async () => {
    navMocks.pathname = '/';
    navMocks.eventSlug = '';
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          {
            initialBrand: testBrand(''),
            initialHomepageCampaignPhase: {
              key: 'tickets',
              label: 'Tickets available',
              startsAt: '2026-09-15T12:00:00.000Z',
              primaryCta: {
                text: 'Join updates',
                href: '#subscribe',
                external: false,
              },
              secondaryCta: null,
              showKeys: [],
              hideKeys: [],
            },
          },
          createElement('p', null, 'Homepage body')
        )
      );
    });

    const links = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a[href="#subscribe"]'),
    );
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.textContent)).toEqual([
      'Join updates',
      'Join updates',
    ]);
    expect(links.every((link) => link.getAttribute('aria-label') === 'Join updates')).toBe(true);
  });

  it('does not leak the homepage phase CTA onto an event header', async () => {
    navMocks.pathname = '/events/ai-space-jam';
    navMocks.eventSlug = 'ai-space-jam';
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          {
            initialBrand: testBrand('ai-space-jam'),
            initialHomepageCampaignPhase: {
              key: 'tickets',
              label: 'Tickets available',
              startsAt: '2026-09-15T12:00:00.000Z',
              primaryCta: {
                text: 'Wrong request',
                href: '#subscribe',
                external: false,
              },
              secondaryCta: null,
              showKeys: [],
              hideKeys: [],
            },
          },
          createElement('main', { id: 'main-content' }, 'Event body')
        )
      );
    });

    expect(container.querySelector('a[href="#subscribe"]')).toBeNull();
    expect(container.textContent).not.toContain('Wrong request');
    expect(container.textContent).toContain('Buy Tickets');
  });

  it('does not emit a homepage fragment CTA on another site-level route', async () => {
    navMocks.pathname = '/news';
    navMocks.eventSlug = '';
    await act(async () => {
      root.render(
        createElement(
          PublicLayoutClient,
          {
            initialBrand: testBrand(''),
            initialHomepageCampaignPhase: {
              key: 'newsletter',
              label: 'Stay connected',
              startsAt: '2026-09-15T12:00:00.000Z',
              primaryCta: {
                text: 'Join updates',
                href: '#subscribe',
                external: false,
              },
              secondaryCta: null,
              showKeys: [],
              hideKeys: [],
            },
          },
          createElement('p', null, 'News body')
        )
      );
    });

    expect(container.querySelector('a[href="#subscribe"]')).toBeNull();
    expect(container.textContent).not.toContain('Join updates');
  });

  it('event footer renders as a sibling of <main>, not nested inside it (#322 round 1, Codex MEDIUM)', () => {
    // The parent (public)/layout.tsx no longer wraps event routes in <main>
    // (verified above); this event layout must be the one place a <main>
    // gets rendered for those routes, with EventPublicFooter as its sibling
    // — never inside it, or the footer loses its implicit `contentinfo`
    // landmark.
    const eventLayout = source(
      'src/app/(public)/events/[eventSlug]/layout.tsx'
    );
    const mainOpenIndex = eventLayout.indexOf('<main id="main-content"');
    const mainCloseIndex = eventLayout.indexOf('</main>');
    const footerIndex = eventLayout.indexOf('<EventPublicFooter');
    expect(mainOpenIndex).toBeGreaterThan(-1);
    expect(mainCloseIndex).toBeGreaterThan(mainOpenIndex);
    expect(footerIndex).toBeGreaterThan(mainCloseIndex);

    // #1127: interactive shell (including main gating) lives in the client.
    const publicLayout = source('src/app/(public)/public-layout-client.tsx');
    // The parent must gate its own <main> wrap behind `eventSlug` (i.e. it
    // must not also wrap event routes, which would put EventPublicFooter
    // back inside a <main> one level up).
    expect(publicLayout).toContain('{eventSlug ? (\n        children\n      ) : (');
  });
});
