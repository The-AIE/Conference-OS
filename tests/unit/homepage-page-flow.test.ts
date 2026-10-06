/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1846 lane B2 — the data-flow proof the source gate cannot give.
 *
 * `homepage-page-source.test.ts` proves the page's text has the right shape.
 * This test proves the page's BEHAVIOUR: the effective plan returned by the
 * request-scoped campaign state is what the page renders, in that order, and
 * nothing it omits appears. A page that calls the loader and then discards the
 * result fails every case.
 *
 * Marketing composition is rendered through the real context builder and registry;
 * #2167 moves the root to the directory and preserves this registry for event pages.
 * only the database-backed loaders and the client/async child components
 * are mocked, exactly as in homepage-renderers.test.ts.
 */

import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HomepageRenderers from '@/components/homepage-renderers';
import type {
  HomepageSectionType,
  ResolvedSection,
} from '@/lib/homepage-sections';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';

// vi.mock factories are hoisted above imports; the spy must be hoisted with them.
const {
  injectedSectionData,
  loadHomepageCampaignState,
  loadHomepageData,
  loadHomepageSectionData,
  renderedFeaturedEventCta,
  renderedSectionData,
} = vi.hoisted(() => ({
  injectedSectionData: Object.freeze(
    Object.assign(Object.create(null) as Record<string, unknown>, {
      flowMarker: 'section-data-reached-real-renderer',
    }),
  ),
  loadHomepageCampaignState: vi.fn(),
  loadHomepageData: vi.fn(),
  loadHomepageSectionData: vi.fn(),
  renderedFeaturedEventCta: [] as unknown[],
  renderedSectionData: [] as unknown[],
}));

vi.mock('@/lib/homepage-campaign-server', () => ({
  loadHomepageCampaignState,
}));

vi.mock('@/lib/homepage-section-data', () => ({ loadHomepageSectionData }));

vi.mock('@/components/homepage-renderers', async (importOriginal) => {
  const actual = await importOriginal<typeof HomepageRenderers>();
  const renderHero = actual.RENDERERS.HERO;
  return {
    ...actual,
    RENDERERS: {
      ...actual.RENDERERS,
      HERO: (ctx: HomepageRenderers.HomeRenderContext, config: Record<string, unknown>) => {
        renderedSectionData.push(ctx.sectionData);
        renderedFeaturedEventCta.push(ctx.featuredEventCta);
        return renderHero(ctx, config);
      },
    },
  };
});

vi.mock('@/lib/homepage-data', () => ({ loadHomepageData }));

vi.mock('@/lib/nav-items-query', () => ({
  getSiteFooterLegalLinks: async () => [],
  getSiteFooterEventsLinks: async () => [
    { href: '/#events', label: 'Configured upcoming' },
    { href: '/#past', label: 'Configured archive' },
    { href: '/speakers', label: 'Configured speakers' },
  ],
}));

vi.mock('@/lib/demo-mode-server', () => ({
  getDemoEnabledEvents: async () => [],
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children?: ReactNode;
    className?: string;
  }) => createElement('a', { href, className }, children),
}));

vi.mock('@/components/events-directory', () => ({
  EventsDirectory: () =>
    createElement('div', { 'data-mock': 'EventsDirectory' }),
}));

vi.mock('@/components/company-marquee', () => ({
  CompanyMarquee: (props: { items: { length: number } }) =>
    createElement('div', {
      'data-mock': 'CompanyMarquee',
      'data-count': String(props.items.length),
    }),
}));

vi.mock('@/components/newsletter-signup-form', () => ({
  NewsletterSignupForm: () =>
    createElement('div', { 'data-mock': 'NewsletterSignupForm' }),
}));

vi.mock('@/components/contact-form', () => ({
  ContactForm: () => createElement('div', { 'data-mock': 'ContactForm' }),
}));

vi.mock('@/components/hero-background-media', () => ({
  HeroBackgroundMedia: () =>
    createElement('div', { 'data-mock': 'HeroBackgroundMedia' }),
}));

vi.mock('@/components/countdown-timer', () => ({
  CountdownTimer: () => createElement('div', { 'data-mock': 'CountdownTimer' }),
}));

vi.mock('@/components/past-speakers', () => ({
  PastSpeakers: (props: { speakers: { length: number } }) =>
    createElement('div', {
      'data-mock': 'PastSpeakers',
      'data-count': String(props.speakers.length),
    }),
}));

vi.mock('@/components/space-hero-bg', () => ({
  SpaceHeroBg: () => createElement('div', { 'data-mock': 'SpaceHeroBg' }),
}));

vi.mock('@/components/demo-discovery', () => ({
  DemoDiscovery: () => createElement('div', { 'data-mock': 'DemoDiscovery' }),
}));

import { buildHomeRenderContext } from '@/lib/homepage-render-context';
import { renderHomepage } from '@/lib/homepage-compose';
import { RENDERERS } from '@/components/homepage-renderers';
import { EventDirectoryPage } from '@/components/event-directory-page';
vi.mock('@/lib/organization', () => ({ getOrganization: async () => (await loadHomepageData()).organization }));

const HELIOS_FEATURED_EVENT = Object.freeze({
    id: 'event-1',
    eventType: 'CONFERENCE',
    name: 'Helios Summit 2027',
    description: null,
    startDate: new Date('2027-05-01T00:00:00.000Z'),
    endDate: new Date('2027-05-02T00:00:00.000Z'),
    slug: 'helios-2027',
    scheduleStatus: 'DRAFT',
    venue: null,
  });

/**
 * The page's `loadHomepageData` result. The featured event defaults to
 * helios-2027 so the builder's root-page CTA default has something to link
 * to; pass `featuredEvent: null` (nextEvent is already null) to prove the
 * default collapses to no CTA instead of a dangling `/events/undefined`.
 */
function homepageData({
  featuredEvent = HELIOS_FEATURED_EVENT,
}: {
  featuredEvent?: typeof HELIOS_FEATURED_EVENT | null;
} = {}) {
  return {
    nextEvent: null,
    sponsors: [],
    organization: {
      id: 'org-1',
      name: 'Helios Summit',
      tagline: null,
      featuredEvent,
      featuredSpeakerNames: [],
      sizzleVideoUrl: null,
      heroBackgroundImageUrl: null,
      heroBackgroundVideoUrl: null,
      heroBackgroundPosterUrl: null,
      heroHeadline: null,
      heroSubhead: null,
      sizzlePosterUrl: null,
      contactEmail: 'hello@example.test',
      logoUrl: null,
      blurb: null,
      location: null,
      linkedinUrl: null,
      youtubeUrl: null,
      xUrl: null,
      newsletterUrl: null,
    },
    pastSpeakerSessions: [],
    posts: [
      {
        id: 'p1',
        slug: 'zephyr-quarterly',
        category: null,
        title: 'Zephyr Quarterly',
        excerpt: null,
        publishedAt: null,
        authorName: null,
      },
    ],
  };
}

function row(type: HomepageSectionType, orderIndex: number): ResolvedSection {
  return {
    key: `row:${type}`,
    type,
    orderIndex,
    config: Object.create(null) as Record<string, unknown>,
    isDefault: false,
  };
}

function resolvedState(
  plan: readonly ResolvedSection[],
  phase: ResolvedCampaignPhase | null = null,
  featuredEventId: string | null = 'event-1',
) {
  return Object.freeze({
    organizationId: 'org-1',
    featuredEventId,
    phase,
    plan: Object.freeze([...plan]),
  });
}

async function renderHome(): Promise<string> {
  const state = await loadHomepageCampaignState();
  const ctx = await buildHomeRenderContext(state);
  return renderToStaticMarkup(createElement('div', null, renderHomepage(state.plan, RENDERERS, ctx)));
}

const HERO_MARK = 'data-mock="SpaceHeroBg"';
const NEWS_MARK = 'id="news"';

describe('marketing registry composition data flow (#1846, preserved by #2167)', () => {
  beforeEach(() => {
    loadHomepageCampaignState.mockReset();
    loadHomepageSectionData.mockReset();
    loadHomepageSectionData.mockResolvedValue(injectedSectionData);
    loadHomepageData.mockReset();
    loadHomepageData.mockResolvedValue(homepageData());
    renderedSectionData.length = 0;
    renderedFeaturedEventCta.length = 0;
  });

  it('renders the registry rows in registry order, not source order', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('NEWS', 0), row('HERO', 1)]),
    );
    const html = await renderHome();

    expect(loadHomepageCampaignState).toHaveBeenCalledTimes(1);
    expect(loadHomepageSectionData).toHaveBeenCalledTimes(1);
    const [receivedPlan, receivedArgs] = loadHomepageSectionData.mock.calls[0];
    expect(receivedPlan).toEqual([
      expect.objectContaining({ key: 'row:NEWS', type: 'NEWS' }),
      expect.objectContaining({ key: 'row:HERO', type: 'HERO' }),
    ]);
    expect(receivedArgs).toEqual({
      orgId: 'org-1',
      featuredEventId: 'event-1',
    });
    expect(renderedSectionData).toHaveLength(1);
    expect(renderedSectionData[0]).toBe(injectedSectionData);

    // Both rows rendered, with content only the renderer reading ctx can produce.
    expect(html).toContain('Zephyr Quarterly');
    expect(html).toContain(HERO_MARK);
    // NEWS before HERO — the opposite of source order.
    expect(html.indexOf(NEWS_MARK)).toBeGreaterThan(-1);
    expect(html.indexOf(NEWS_MARK)).toBeLessThan(html.indexOf(HERO_MARK));
    // Rows the registry omitted do not appear, even always-on ones.
    expect(html).not.toContain('id="events"');
    expect(html).not.toContain('id="subscribe"');
    expect(html).not.toContain('aria-label="Site directory"');
  });

  it('hides everything the registry omits', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)]),
    );
    const html = await renderHome();

    expect(html).toContain(HERO_MARK);
    expect(html).not.toContain(NEWS_MARK);
    expect(html).not.toContain('Zephyr Quarterly');
    expect(html).not.toContain('id="events"');
    expect(html).not.toContain('id="subscribe"');
  });

  it('passes the same resolved phase into the hero renderer', async () => {
    const phase = Object.freeze({
      key: 'tickets',
      label: 'Tickets available',
      startsAt: '2026-09-15T12:00:00.000Z',
      primaryCta: Object.freeze({
        text: 'Campaign primary',
        href: 'https://tickets.example.test/helios',
        external: true,
      }),
      secondaryCta: Object.freeze({
        text: 'Campaign secondary',
        href: '#subscribe',
        external: false,
      }),
      showKeys: Object.freeze([]),
      hideKeys: Object.freeze([]),
    });
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)], phase),
    );

    const html = await renderHome();

    expect(html).toContain('Campaign primary');
    expect(html).toContain('https://tickets.example.test/helios');
    expect(html).toContain('Campaign secondary');
    expect(html).toContain('href="#subscribe"');
  });

  it('defaults the root hero CTA to the featured event page when no destination is passed (#1973)', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)]),
    );

    const html = await renderHome();

    // `/` never passes featuredEventCta; the builder must derive it from the
    // featured event's slug. homepage-renderers.test.ts supplies this value
    // explicitly, so only this assertion catches a regression in the default.
    expect(renderedFeaturedEventCta).toEqual([
      { href: '/events/helios-2027', external: false },
    ]);
    expect(html).toContain('href="/events/helios-2027"');
  });

  it('defaults the root hero CTA to null when there is no featured or next event (#1973)', async () => {
    loadHomepageData.mockResolvedValue(homepageData({ featuredEvent: null }));
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)], null, null),
    );

    const html = await renderHome();

    expect(renderedFeaturedEventCta).toEqual([null]);
    expect(html).toContain(HERO_MARK);
    expect(html).not.toContain('href="/events/');
  });

  it('keeps the hero on the same cached phase as the header when secondary data is stale', async () => {
    const wrongEventPhase = Object.freeze({
      key: 'wrong-event',
      label: 'Wrong event',
      startsAt: '2026-09-15T12:00:00.000Z',
      primaryCta: Object.freeze({
        text: 'Wrong event CTA',
        href: 'https://wrong.example.test',
        external: true,
      }),
      secondaryCta: null,
      showKeys: Object.freeze([]),
      hideKeys: Object.freeze([]),
    });
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)], wrongEventPhase, 'event-2'),
    );

    const html = await renderHome();

    expect(html).toContain('Wrong event CTA');
    expect(html).toContain('href="https://wrong.example.test"');
    expect(html).not.toContain('href="/events/helios-2027"');
    expect(html).not.toContain('Register');
  });

  it('renders no section at all when the registry resolves to nothing', async () => {
    loadHomepageCampaignState.mockResolvedValue(resolvedState([]));
    const html = await renderHome();

    expect(html).not.toContain('<section');
    expect(html).toBe('<div></div>');
  });

  it('does not link from SITE_DIRECTORY to omitted registry sections', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('SITE_DIRECTORY', 0)]),
    );
    const html = await renderHome();

    expect(html).toContain('aria-label="Site directory"');
    expect(html).not.toContain('href="/#events"');
    expect(html).not.toContain('href="/#past"');
    expect(html).not.toContain('href="#contact"');
    // Non-target organizer navigation is preserved exactly.
    expect(html).toContain('href="/speakers"');
    expect(html).toContain('Configured speakers');
  });
});

function parseJsonLd(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1] ?? '{}') as Record<string, unknown>,
  );
}

describe('homepage JSON-LD (#2007)', () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    loadHomepageCampaignState.mockReset();
    loadHomepageSectionData.mockReset();
    loadHomepageSectionData.mockResolvedValue(injectedSectionData);
    loadHomepageData.mockReset();
    loadHomepageData.mockResolvedValue(homepageData());
    renderedSectionData.length = 0;
    renderedFeaturedEventCta.length = 0;
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com';
  });

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it('renders Organization and WebSite JSON-LD when an Organization row exists', async () => {
    loadHomepageCampaignState.mockResolvedValue(resolvedState([row('HERO', 0)]));
    const html = renderToStaticMarkup(await EventDirectoryPage({ mode: 'upcoming' }));
    const blocks = parseJsonLd(html);
    const types = blocks.map((block) => block['@type']);

    expect(types).toEqual(expect.arrayContaining(['Organization', 'WebSite']));
    expect(blocks.find((block) => block['@type'] === 'Organization')).toMatchObject({
      name: 'Helios Summit',
      url: 'https://app.example.com',
    });
    expect(blocks.find((block) => block['@type'] === 'WebSite')).toMatchObject({
      name: 'Helios Summit',
      url: 'https://app.example.com',
    });
  });

  it('renders neither Organization nor WebSite JSON-LD when the Organization row is absent', async () => {
    loadHomepageData.mockResolvedValue({
      ...homepageData({ featuredEvent: null }),
      organization: null,
    });
    loadHomepageCampaignState.mockResolvedValue(
      resolvedState([row('HERO', 0)], null, null),
    );
    const html = renderToStaticMarkup(await EventDirectoryPage({ mode: 'upcoming' }));

    expect(html).not.toContain('application/ld+json');
    expect(html).not.toContain('"@type":"Organization"');
    expect(html).not.toContain('"@type":"WebSite"');
  });
});
