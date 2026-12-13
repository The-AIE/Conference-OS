/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1973: the featured event's public landing page renders the organization's
 * composed homepage plan; every other shape keeps the standard landing page.
 *
 * Mocks follow tests/unit/homepage-page-flow.test.ts: the page module is the
 * real one, its data edges are stubbed, and assertions read the markup.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloneElement, createElement, type ReactNode } from 'react';
import { renderFeaturedEventHero } from '@/components/homepage/featured-event-hero';
import { getEventTypeCapabilities } from '@/lib/event-type';
import * as exploreModule from '@/lib/event-explore';
import { resolveComposedHeroCta } from '@/lib/featured-event-composition';
import { parseSiteChrome } from '@/lib/site-chrome-config';
import type * as LandingSectionsModule from '@/app/(public)/events/[eventSlug]/components/event-landing-sections';
import type * as PreviewQueriesModule from '@/lib/public-preview-queries';
import { PUBLIC_PREVIEW_BUDGETS } from '@/lib/public-preview-queries';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  attendeeOrganizationsLoader,
  buildHomeRenderContext,
  findUnique,
  getOrganization,
  loadHomepageCampaignState,
  standardLoaderCalls,
  pageCoverage, sessionFindMany, sessionFindFirst, queryRaw, sessionStartTime,
} = vi.hoisted(() => ({
  attendeeOrganizationsLoader: vi.fn(),
  buildHomeRenderContext: vi.fn(),
  findUnique: vi.fn(),
  getOrganization: vi.fn(),
  loadHomepageCampaignState: vi.fn(),
  standardLoaderCalls: [] as string[],
  pageCoverage: { partners: false, enabled: false, sections: [] as string[], hero: false },
  sessionFindMany: vi.fn(), sessionFindFirst: vi.fn(), queryRaw: vi.fn(), sessionStartTime: Object.freeze({ modelName: 'Session', name: 'startTime' }),
}));

vi.mock('@/lib/db', () => ({ prisma: { $queryRaw: queryRaw, event: { findUnique }, organization: { findFirst: async () => null }, ticketType: { findMany: async () => [{ quantity: 100, sold: 0 }] }, session: { count: async () => 0, fields: { startTime: sessionStartTime }, findFirst: sessionFindFirst, findMany: sessionFindMany } } }));
vi.mock('@/lib/organization', () => ({ getOrganization }));
vi.mock('@/lib/homepage-campaign-server', () => ({ loadHomepageCampaignState }));
vi.mock('@/lib/homepage-render-context', () => ({ buildHomeRenderContext }));
vi.mock('@/lib/referral-click-server', () => ({
  captureReferralClickFromRequest: async () => undefined,
}));
vi.mock('@/components/homepage-renderers', () => ({
  RENDERERS: {
    HERO: (ctx: Parameters<typeof renderFeaturedEventHero>[0]) => pageCoverage.hero ? renderFeaturedEventHero(ctx, {}) : createElement('div', { 'data-mock': 'ComposedHero' }),
    NEWS: () => createElement('div', { 'data-mock': 'ComposedNews' }),
  },
}));
vi.mock('@/app/(public)/homepage-campaign-phase-client', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(public)/homepage-campaign-phase-client')>(),
  HomepageCampaignPhaseBridge: () =>
    createElement('div', { 'data-mock': 'PhaseBridge' }),
}));
vi.mock('@/app/(public)/events/[eventSlug]/event-wrapper', async importOriginal => {
  const actual = await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/event-wrapper')>();
  return { ...actual, EventWrapper: (props: Parameters<typeof actual.EventWrapper>[0]) => pageCoverage.enabled
    ? createElement(actual.EventWrapper, props) : createElement('div', { 'data-mock': 'EventWrapper' }, props.children) };
});
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-pathname': '/events/helios-2027' }), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', async importOriginal => ({ ...await importOriginal<typeof import('next/navigation')>(), usePathname: () => '/events/helios-2027', useParams: () => ({ eventSlug: 'helios-2027' }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/public-event-access', () => ({ resolvePublicEventAccess: async () => ({ ok: true }) }));
vi.mock('@/lib/nav-items-query', () => ({ getEventHeaderNavOverride: async () => null, getSiteFooterOverride: async () => null, getSiteFooterLegalOverride: async () => null, getSiteFooterLegalLinks: async () => [] }));
vi.mock('@/lib/site-announcement-public', () => ({ getPublicSiteAnnouncement: async () => null }));
vi.mock('@/lib/organization-root-branding', () => ({ getCachedOrgRootBranding: async () => ({ blurb: null }) }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/workshop-access-server', () => ({ viewerHoldsEventTicket: async () => false }));
vi.mock('@/components/clerk-provider-wrapper', () => ({ ConditionalUserButton: () => null }));
vi.mock('@/components/contextual-help-panel', () => ({ ContextualHelpPanel: () => null }));
vi.mock('@/components/analytics/site-analytics', () => ({ SiteAnalytics: () => null }));
vi.mock('@/components/analytics/marketing-consent-banner', () => ({ MarketingConsentBanner: () => null }));
vi.mock('@/app/(public)/events/[eventSlug]/components/event-landing-sections', async (importOriginal) => {
  const actual = await importOriginal<typeof LandingSectionsModule>();
  return { ...actual, EventLandingSections: (props: Parameters<typeof actual.EventLandingSections>[0]) =>
    { pageCoverage.sections = props.resolved.sections; return pageCoverage.enabled ? createElement(actual.EventLandingSections, props) : createElement('div', { 'data-mock': 'EventLandingSections' }); } };
});
vi.mock('@/components/testimonials-section', () => ({
  TestimonialsSection: () =>
    createElement('div', { 'data-mock': 'TestimonialsSection' }),
}));
vi.mock('@/components/conference-reviews-section', () => ({
  ConferenceReviewsSection: () =>
    createElement('div', { 'data-mock': 'ConferenceReviewsSection' }),
}));
vi.mock('@/lib/testimonials', () => ({
  loadCrossEventHighlightedTestimonials: async () => {
    standardLoaderCalls.push('crossEventTestimonials');
    return [];
  },
  loadEventApprovedTestimonials: async () => {
    standardLoaderCalls.push('approvedTestimonials');
    return [];
  },
}));
vi.mock('@/lib/event-reviews-data', () => ({
  loadPublicEventReviewSocialProof: async () => {
    standardLoaderCalls.push('reviewSocialProof');
    return { averageRating: null, count: 0, nps: null, featured: [] };
  },
}));
vi.mock('@/lib/public-preview-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof PreviewQueriesModule>();
  return { ...actual,
  countEventPublishedSessions: async () => 0,
  loadEventAttendeeOrganizationsPage: attendeeOrganizationsLoader,
  loadEventCommunityPartners: async () => pageCoverage.partners ? [{ sponsor: { id: 'community', companyName: 'Community', logoUrl: null, website: null } }] : [],
  loadEventFeaturedKeynotes: async () => [],
  loadEventFeaturedSessions: async (input: Parameters<typeof actual.loadEventFeaturedSessions>[0]) => {
    if (pageCoverage.enabled) return actual.loadEventFeaturedSessions(input);
    standardLoaderCalls.push('featuredSessions');
    return [];
  },
  loadEventFeaturedSpeakers: async (input: Parameters<typeof actual.loadEventFeaturedSpeakers>[0]) => {
    if (pageCoverage.enabled) return actual.loadEventFeaturedSpeakers(input);
    return [];
  },
  loadEventPaidSponsors: async () => [],
  };
});
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: async () => new Map(),
}));

import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import PublicLayout from '@/app/(public)/layout';
import ScheduleSessionPage from '@/app/(public)/events/[eventSlug]/schedule/[sessionId]/page';
import EventPage from '@/app/(public)/events/[eventSlug]/page';

const EVENT_ID = 'event-1';

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT_ID,
    slug: 'helios-2027',
    name: 'Helios Summit 2027',
    description: null,
    logoUrl: null,
    bannerUrl: null,
    themeAccentColor: null,
    themePrimaryColor: null,
    eventType: 'CONFERENCE',
    eventFormat: 'IN_PERSON',
    features: null,
    startDate: new Date('2027-05-01T00:00:00.000Z'),
    endDate: new Date('2027-05-02T00:00:00.000Z'),
    timezone: 'America/New_York',
    status: 'PUBLISHED',
    scheduleStatus: 'DRAFT',
    visibility: null,
    demoMode: false,
    ticketSaleOpen: false,
    sessionSignupsEnabled: false,
    externalTicketUrl: null,
    cfpOpen: false,
    scholarshipOpen: false,
    totalCapacity: null,
    agentName: 'Helios',
    agentEnabled: false,
    agentGreeting: null,
    agentAvatarUrl: null,
    supportEmail: null,
    reviewIcon: null,
    sizzleVideoUrl: null,
    sizzlePosterUrl: null,
    venue: null,
    pageConfig: null,
    pageSections: [],
    tracks: [],
    ticketTypes: [],
    _count: { registrations: 0, volunteerNeeds: 0 },
    ...overrides,
  };
}

function campaignState(overrides: Record<string, unknown> = {}) {
  return Object.freeze({
    organizationId: 'org-1',
    featuredEventId: EVENT_ID,
    adopted: true,
    phase: null,
    plan: Object.freeze([
      { key: 'row:NEWS', type: 'NEWS', config: {} },
      { key: 'row:HERO', type: 'HERO', config: {} },
    ]),
    // #1983: with no home- rows both surfaces carry the same plan.
    eventPlan: Object.freeze([
      { key: 'row:NEWS', type: 'NEWS', config: {} },
      { key: 'row:HERO', type: 'HERO', config: {} },
    ]),
    ...overrides,
  });
}

async function render(demo?: string, shell = false): Promise<string> {
  const element = await EventPage({
    params: Promise.resolve({ eventSlug: 'helios-2027' }),
    searchParams: Promise.resolve(demo ? { demo } : {}),
  });
  return shell ? renderPublic(element) : renderToStaticMarkup(element);
}
async function renderPublic(children: ReactNode) {
  const layout = await PublicLayout({ children });
  return ['compact', 'brand'].map(presentation => renderToStaticMarkup(cloneElement(layout, { siteChrome: parseSiteChrome({ presentation }) }))).join('');
}

const COMPOSED_HERO = 'data-mock="ComposedHero"';
const COMPOSED_NEWS = 'data-mock="ComposedNews"';
const STANDARD = 'data-mock="EventLandingSections"';

/** Unset SITE_CHROME_CONFIG. A hardcoded copy of these fields still matches. */
const NEUTRAL_CHROME_FIELDS = {
  marqueeTile: 'standard' as const,
  orgMarks: {},
};

function parseJsonLd(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1] ?? '{}') as Record<string, unknown>,
  );
}

const countLiteral = (value: string, needle: string) =>
  needle ? value.split(needle).length - 1 : 0;
const DURHAM_VENUE = {
  name: 'Durham Convention Center',
  address: '301 W Morgan St',
  city: 'Durham',
  state: 'NC',
  zip: '27701',
  country: 'US',
};

describe('featured event page composition (#1973)', () => {
  beforeEach(() => {
    findUnique.mockReset();
    getOrganization.mockReset();
    loadHomepageCampaignState.mockReset();
    buildHomeRenderContext.mockReset();
    buildHomeRenderContext.mockResolvedValue({ flowMarker: 'ctx' });
    getOrganization.mockResolvedValue(null);
    standardLoaderCalls.length = 0;
    attendeeOrganizationsLoader.mockReset();
    attendeeOrganizationsLoader.mockResolvedValue({ items: [], nextCursor: null });
    findUnique.mockResolvedValue(event());
  });

  it('renders the real adopted hero with the authoritative capacity gate and saved phase-null label', async () => {
    pageCoverage.hero = true;
    const featured = event({ ticketSaleOpen: true, totalCapacity: 1, _count: { registrations: 1 }, ticketTypes: [{ id: 'available', quantity: 100 }] });
    buildHomeRenderContext.mockImplementation(async (state, options) => ({ ...options, featured, featuredCaps: getEventTypeCapabilities('CONFERENCE'), campaignPhase: state.phase }));
    try {
      findUnique.mockResolvedValue(featured);
      loadHomepageCampaignState.mockResolvedValue(campaignState({ phase: { primaryCta: { text: 'Campaign tickets', href: '/events/helios-2027/register', external: false } } }));
      expect(await render()).not.toContain('href="/events/helios-2027/register"');
      findUnique.mockResolvedValue(event({ ticketSaleOpen: true, externalTicketUrl: 'https://tickets.example/helios', pageConfig: { heroCtaLabel: 'Saved pass label' } }));
      loadHomepageCampaignState.mockResolvedValue(campaignState());
      const html = await render(); expect(html).toContain('href="https://tickets.example/helios"'); expect(html).toContain('Saved pass label');
    } finally { pageCoverage.hero = false; }
  });

  it.each(['//evil.example/tickets', '/\\evil.example/tickets', 'javascript:alert(1)'])('rejects unsafe pre-sale fallback %s in the real adopted hero', async heroCtaHref => {
    pageCoverage.hero = true; const featured = event({ pageConfig: { heroCtaLabel: 'Unsafe fallback', heroCtaHref } });
    buildHomeRenderContext.mockImplementation(async (state, options) => ({ ...options, featured, featuredCaps: getEventTypeCapabilities('CONFERENCE'), campaignPhase: state.phase }));
    try { findUnique.mockResolvedValue(featured); loadHomepageCampaignState.mockResolvedValue(campaignState());
      const html = await render(); expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toBeNull(); expect(html).not.toContain(heroCtaHref); expect(html).not.toContain('href="/events/helios-2027/register"');
    } finally { pageCoverage.hero = false; }
  });

  it('renders the event plan, never the root home- rows (#1983)', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      campaignState({
        plan: Object.freeze([{ key: 'home-news', type: 'NEWS', config: {} }]),
        eventPlan: Object.freeze([{ key: 'row:HERO', type: 'HERO', config: {} }]),
      }),
    );
    const html = await render();

    expect(html).toContain(COMPOSED_HERO);
    expect(html).not.toContain(COMPOSED_NEWS);
  });

  it('renders the adopted registry plan, in registry order, for the featured event', async () => {
    const state = campaignState();
    loadHomepageCampaignState.mockResolvedValue(state);
    const html = await render();

    expect(buildHomeRenderContext).toHaveBeenCalledTimes(1);
    // ticketSaleOpen=false → hidden ticket CTA → the composed hero omits its
    // fallback button rather than linking to this very page (Codex r1 P2).
    expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
      featuredEventCta: null,
      onFeaturedEventPage: true,
      attendeeOrganizations: [],
      ...NEUTRAL_CHROME_FIELDS,
    });
    expect(html).toContain('data-mock="EventWrapper"');
    expect(html).toContain('data-mock="PhaseBridge"');
    expect(html).toContain(COMPOSED_NEWS);
    expect(html).toContain(COMPOSED_HERO);
    // NEWS before HERO — registry order, not renderer order.
    expect(html.indexOf(COMPOSED_NEWS)).toBeLessThan(html.indexOf(COMPOSED_HERO));
    // The standard landing page and its trailers are not rendered…
    expect(html).not.toContain(STANDARD);
    expect(html).not.toContain('data-mock="ConferenceReviewsSection"');
    expect(html).not.toContain('data-mock="TestimonialsSection"');
    // …and none of its queries ran.
    expect(standardLoaderCalls).toEqual([]);
    expect(attendeeOrganizationsLoader).toHaveBeenCalledWith({ eventId: EVENT_ID });
  });

  it('passes curated attendee organizations to the composed event hero', async () => {
    attendeeOrganizationsLoader.mockResolvedValue({
      items: [
        { name: 'IBM', logoUrl: 'https://example.test/ibm.svg' },
        { name: 'Fidelity Investments', logoUrl: 'https://example.test/fidelity.svg' },
      ],
      nextCursor: null,
    });
    const state = campaignState();
    loadHomepageCampaignState.mockResolvedValue(state);

    await render();

    expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
      featuredEventCta: null,
      onFeaturedEventPage: true,
      attendeeOrganizations: [
        { name: 'IBM', imageUrl: 'https://example.test/ibm.svg', kind: 'company' },
        {
          name: 'Fidelity Investments',
          imageUrl: 'https://example.test/fidelity.svg',
          kind: 'company',
        },
      ],
      ...NEUTRAL_CHROME_FIELDS,
    });
  });

  it('forwards the install chrome tile and marks, not a hardcoded neutral copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'event-chrome-'));
    const path = join(dir, 'chrome.json');
    writeFileSync(
      path,
      JSON.stringify({
        presentation: 'compact',
        marquee: { tile: 'compact', preferPlaceMarks: false },
        marks: { 'example.com': 'symbol' },
      }),
    );
    const previous = process.env.SITE_CHROME_CONFIG;
    process.env.SITE_CHROME_CONFIG = path;
    try {
      const state = campaignState();
      loadHomepageCampaignState.mockResolvedValue(state);
      await render();
      expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
        featuredEventCta: null,
        onFeaturedEventPage: true,
        attendeeOrganizations: [],
        marqueeTile: 'compact',
        orgMarks: { 'example.com': 'symbol' },
      });
    } finally {
      if (previous === undefined) delete process.env.SITE_CHROME_CONFIG;
      else process.env.SITE_CHROME_CONFIG = previous;
    }
  });

  it.each([0, 1])('applies external capacity to the composed hero with %i occupied seats', async occupied => {
    for (const heroCtaHref of [null, 'https://tickets.example/helios']) {
    findUnique.mockResolvedValue(event({ ticketSaleOpen: true, totalCapacity: 1, _count: { registrations: occupied }, externalTicketUrl: 'https://tickets.example/helios', pageConfig: { heroCtaLabel: 'Buy passes', heroCtaHref } })); loadHomepageCampaignState.mockResolvedValue(campaignState()); await render();
    expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toEqual({ href: 'https://tickets.example/helios', external: true, ...(heroCtaHref ? {} : { label: 'Buy passes' }) });
    }
  });
  it('hands the composed hero the external ticket URL, never this page (#1973 r2)', async () => {
    findUnique.mockResolvedValue(
      event({ ticketSaleOpen: true, externalTicketUrl: 'https://tickets.example/helios' }),
    );
    const state = campaignState();
    loadHomepageCampaignState.mockResolvedValue(state);
    await render();

    expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
      featuredEventCta: { href: 'https://tickets.example/helios', external: true },
      onFeaturedEventPage: true,
      attendeeOrganizations: [],
      ...NEUTRAL_CHROME_FIELDS,
    });
  });

  it('hands the composed hero /register only with purchasable native inventory (#1973 r2)', async () => {
    const saleWindow = {
      saleStartsAt: new Date('2026-01-01T00:00:00.000Z'),
      saleEndsAt: new Date('2027-04-30T00:00:00.000Z'),
      tierGroup: null,
      tierOrder: null,
      tierProgressionRule: null,
      isComped: false,
      isScholarship: false,
    };
    findUnique.mockResolvedValue(
      event({
        ticketSaleOpen: true,
        ticketTypes: [{ id: 'tt-1', quantity: 100, ...saleWindow }],
      }),
    );
    const state = campaignState();
    loadHomepageCampaignState.mockResolvedValue(state);
    await render();

    expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
      featuredEventCta: { href: '/events/helios-2027/register', external: false },
      onFeaturedEventPage: true,
      attendeeOrganizations: [],
      ...NEUTRAL_CHROME_FIELDS,
    });
  });

  it('routes landing and composed ticket CTAs through one resolver with the same label-only override', async () => {
    const label = 'Reserve a Helios pass', href = 'https://tickets.example/helios', sharedResolver = vi.spyOn(exploreModule, 'resolveLandingTicketCta');
    findUnique.mockResolvedValue(event({ ticketSaleOpen: true, externalTicketUrl: href, pageConfig: { heroCtaLabel: `  ${label}  `, heroCtaHref: null, sections: [{ key: 'hero', visible: true }] } }));
    try { pageCoverage.enabled = true; loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted: false })); expect(await render()).toContain(label);
      expect(sharedResolver.mock.results.some(({ value }) => value?.label === label && value.href === href && value.external)).toBe(true);
      pageCoverage.enabled = false; sharedResolver.mockClear(); loadHomepageCampaignState.mockResolvedValue(campaignState()); await render();
      expect(sharedResolver).toHaveBeenCalledTimes(1); expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toEqual({ href, external: true, label });
    } finally { pageCoverage.enabled = false; sharedResolver.mockRestore(); }
  });

  it('keeps a custom waitlist destination out of sold-out native composed checkout', async () => {
    findUnique.mockResolvedValue(event({ ticketSaleOpen: true, ticketTypes: [{ id: 'sold', quantity: 0 }], pageConfig: { heroCtaLabel: 'Waitlist', heroCtaHref: '/waitlist' } })); loadHomepageCampaignState.mockResolvedValue(campaignState()); await render(); expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toBeNull();
  });
  it("hands the composed hero the owner's pre-sale CTA while tickets are closed", async () => {
    findUnique.mockResolvedValue(
      event({
        pageConfig: {
          heroCtaLabel: 'Get the announcements',
          heroCtaHref: '/events/helios-2027/save-the-date',
        },
      }),
    );
    const state = campaignState();
    loadHomepageCampaignState.mockResolvedValue(state);
    await render();

    expect(buildHomeRenderContext).toHaveBeenCalledWith(state, {
      featuredEventCta: {
        href: '/events/helios-2027/save-the-date',
        external: false,
        label: 'Get the announcements',
      },
      onFeaturedEventPage: true,
      attendeeOrganizations: [],
      ...NEUTRAL_CHROME_FIELDS,
    });
  });

  it('keeps the standard landing page for a non-featured event', async () => {
    loadHomepageCampaignState.mockResolvedValue(
      campaignState({ featuredEventId: 'event-2' }),
    );
    const html = await render();

    expect(buildHomeRenderContext).not.toHaveBeenCalled();
    expect(html).toContain(STANDARD);
    expect(html).toContain('data-mock="ConferenceReviewsSection"');
    expect(html).not.toContain(COMPOSED_HERO);
    expect(standardLoaderCalls).toContain('featuredSessions');
  });

  it('keeps the standard landing page when the registry is the zero-row default', async () => {
    loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted: false }));
    const html = await render();

    expect(buildHomeRenderContext).not.toHaveBeenCalled();
    expect(html).toContain(STANDARD);
    expect(html).not.toContain(COMPOSED_HERO);
  });

  it('keeps the standard landing page for a demo-role projection of the featured event', async () => {
    findUnique.mockResolvedValue(event({ demoMode: true }));
    loadHomepageCampaignState.mockResolvedValue(campaignState());
    const html = await render('attendee');

    expect(buildHomeRenderContext).not.toHaveBeenCalled();
    expect(html).toContain(STANDARD);
    expect(html).not.toContain(COMPOSED_HERO);
  });

  it('returns 404 semantics before consulting the registry when the event is missing', async () => {
    findUnique.mockResolvedValue(null);
    loadHomepageCampaignState.mockResolvedValue(campaignState());

    // Next's notFound() throws a tagged error, not a generic one.
    await expect(render()).rejects.toMatchObject({
      digest: expect.stringMatching(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/),
    });
    expect(loadHomepageCampaignState).not.toHaveBeenCalled();
    expect(buildHomeRenderContext).not.toHaveBeenCalled();
  });
});

describe('event page JSON-LD (#2007)', () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    findUnique.mockReset();
    getOrganization.mockReset();
    loadHomepageCampaignState.mockReset();
    buildHomeRenderContext.mockReset();
    buildHomeRenderContext.mockResolvedValue({ flowMarker: 'ctx' });
    getOrganization.mockResolvedValue({
      name: 'Helios Collective',
      logoUrl: null,
      blurb: null,
    });
    standardLoaderCalls.length = 0;
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com';
    loadHomepageCampaignState.mockResolvedValue(
      campaignState({ featuredEventId: 'event-2' }),
    );
  });

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it('renders Event JSON-LD matching the live event on the standard landing page', async () => {
    findUnique.mockResolvedValue(event({ venue: DURHAM_VENUE }));
    const html = await render();
    const blocks = parseJsonLd(html);

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      '@type': 'Event',
      name: 'Helios Summit 2027',
      startDate: '2027-05-01T00:00:00.000Z',
      endDate: '2027-05-02T00:00:00.000Z',
      eventStatus: 'https://schema.org/EventScheduled',
      url: 'https://app.example.com/events/helios-2027',
      location: {
        '@type': 'Place',
        name: 'Durham Convention Center',
        address: {
          '@type': 'PostalAddress',
          streetAddress: '301 W Morgan St',
          addressLocality: 'Durham',
          addressRegion: 'NC',
          postalCode: '27701',
          addressCountry: 'US',
        },
      },
      organizer: {
        '@type': 'Organization',
        name: 'Helios Collective',
        url: 'https://app.example.com',
      },
    });
  });

  it('renders Event JSON-LD on the composed featured-event path too', async () => {
    findUnique.mockResolvedValue(event({ venue: DURHAM_VENUE }));
    loadHomepageCampaignState.mockResolvedValue(campaignState());
    const html = await render();

    expect(html).toContain('data-mock="ComposedHero"');
    expect(parseJsonLd(html)[0]).toMatchObject({
      '@type': 'Event',
      name: 'Helios Summit 2027',
      url: 'https://app.example.com/events/helios-2027',
    });
  });

  it('skips the JSON-LD script when the event has no venue (incomplete Event)', async () => {
    findUnique.mockResolvedValue(event({ venue: null }));
    const html = await render();
    expect(html).not.toContain('application/ld+json');
  });

  it('skips the JSON-LD script when the venue has a name but no address', async () => {
    findUnique.mockResolvedValue(
      event({
        venue: { name: 'The Lawn', address: '', city: '', state: '' },
      }),
    );
    const html = await render();
    expect(html).not.toContain('application/ld+json');
  });

  it('escapes </script> in organizer-authored event fields', async () => {
    findUnique.mockResolvedValue(
      event({
        name: 'Helios </script><script>alert(1)',
        venue: DURHAM_VENUE,
      }),
    );
    const html = await render();
    expect(html).toContain('\\u003c/script>');
    expect(html).not.toMatch(
      /<script type="application\/ld\+json">[\s\S]*<\/script><script>/,
    );
    expect(parseJsonLd(html)[0]?.name).toBe('Helios </script><script>alert(1)');
  });
});
describe('real event page Explore availability (#726)', () => {
  const visible = { id: 'visible', title: 'Visible session', isPublished: true, startTime: new Date('2027-05-01T10:00:00Z'), endTime: new Date('2027-05-01T11:00:00Z'), speakers: [], track: null, room: null, virtualSession: null };
  beforeEach(() => {
    pageCoverage.enabled = true; sessionFindMany.mockClear(); queryRaw.mockReset(); queryRaw.mockResolvedValue([]); getOrganization.mockResolvedValue(null);
    attendeeOrganizationsLoader.mockResolvedValue({ items: [], nextCursor: null });
    loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted: false }));
  });
  afterEach(() => { pageCoverage.enabled = false; });
  it('composes the speaker section from the fixed raw roster response', async () => {
    queryRaw.mockResolvedValue([{ name: 'Fixed Roster', photo: null, title: null, company: null }]);
    matchPublicSessionQueries([]); findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED', pageConfig: { sections: [{ key: 'speakers', visible: true }] } }));
    expect(await render()).toContain('Fixed Roster');
  });
  function matchPublicSessionQueries(sessions: Array<Omit<typeof visible, 'speakers'> & { speakers: readonly unknown[] } & Record<string, unknown>>) {
    sessionFindMany.mockImplementation(async ({ where }) => { expect(where).toEqual({ eventId: EVENT_ID, isPublished: true, startTime: { gte: event().startDate }, endTime: { gt: sessionStartTime, lte: event().endDate } }); return sessions; });
  }
  it('rejects an input-date substitute for the featured-session field reference', async () => { matchPublicSessionQueries([]); findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED' })); await render(); expect(sessionFindMany).toHaveBeenCalledTimes(1); });
  it.each([
    ['out-of-window-only', { ...visible, speakerName: 'Outside Speaker', sessionType: 'TALK',
      startTime: new Date('2027-04-30T22:00:00Z'), endTime: new Date('2027-04-30T23:00:00Z') }],
    ['zero-duration-only', { ...visible, speakerName: 'Zero Speaker', endTime: visible.startTime, sessionType: 'TALK' }],
  ] as const)('does not advertise an unreachable %s speaker roster', async (_name, session) => {
    queryRaw.mockResolvedValue([]); matchPublicSessionQueries([]);
    findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED', pageConfig: { sections: [{ key: 'speakers', visible: true }] }, }));
    const html = await render(); expect(html).not.toContain(String(session.speakerName));
    expect(html).not.toContain('href="/events/helios-2027/speakers"'); expect(html).not.toContain('See all speakers');
  });
  it('renders a reachable profile href for an in-window positive-duration named speaker', async () => {
    queryRaw.mockResolvedValue([{ name: 'Reachable Speaker', photo: null, title: null, company: null }]);
    matchPublicSessionQueries([{ ...visible, speakerName: 'Reachable Speaker', sessionType: 'TALK', speakerPhoto: null, speakerTitle: null, speakerCompany: null, speakerClerkUserId: null, cfpSubmission: null }]);
    findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED', pageConfig: { sections: [{ key: 'speakers', visible: true }] }, }));
    const html = await render(); expect(html).toContain('Reachable Speaker'); expect(html).toContain('href="/events/helios-2027/speakers/reachable-speaker"');
    expect(html).toContain('href="/events/helios-2027/speakers"'); expect(html).toContain('See all speakers');
  });
  it.each([0, 3, 12])('uses one bounded speaker read for %i identities and the teaser existence flag', async count => {
    queryRaw.mockResolvedValue(Array.from({ length: count }, (_, i) => ({ sessionId: `s-${i}`, name: `Person ${i}`, photo: null, title: null, company: null })));
    matchPublicSessionQueries(Array.from({ length: count }, (_, i) => ({ ...visible, speakerName: `Person ${i}`, sessionType: 'TALK' })));
    findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED', pageConfig: { sections: [{ key: 'speakers', visible: true }] } }));
    const html = await render(); expect(queryRaw).toHaveBeenCalledTimes(1); expect(sessionFindMany).toHaveBeenCalledTimes(1); // featured sessions only
    expect(html.includes('See all speakers')).toBe(count > 0); expect((html.match(/href="\/events\/helios-2027\/speakers\/person-/g) ?? [])).toHaveLength(Math.min(count, 8));
    const budget = PUBLIC_PREVIEW_BUDGETS.featuredSpeakers; Object.assign(PUBLIC_PREVIEW_BUDGETS, { featuredSpeakers: { fetched: 5, shown: 3 } });
    try {
      const changed = await render(); expect(queryRaw.mock.lastCall?.[0].values.at(-1)).toBe(5);
      expect((changed.match(/href="\/events\/helios-2027\/speakers\/person-/g) ?? [])).toHaveLength(Math.min(count, 3));
    } finally { Object.assign(PUBLIC_PREVIEW_BUDGETS, { featuredSpeakers: budget }); }
  });
  it.each(['CONFERENCE', 'DINNER', 'MEETUP', 'COHORT', 'WEBINAR', 'DESTINATION', 'VIRTUAL'])('pins native/external paid, free and unavailable Explore copy for %s', async eventType => {
    matchPublicSessionQueries([]);
    const common = { eventType, venue: DURHAM_VENUE, scholarshipOpen: true, _count: { registrations: 0, volunteerNeeds: 0, faqItems: 1 }, pageConfig: { sections: ['explore', 'tickets'].map(key => ({ key, visible: true })) } };
    const freeCopy = ['DINNER', 'MEETUP'].includes(eventType) ? 'RSVP is open. Save your place.' : eventType === 'COHORT' ? 'Enrollment is open. Save your place.' : 'Registration is open. Save your place.';
    for (const externalTicketUrl of [null, 'https://tickets.example/helios']) for (const price of [0, 49900]) {
      const offer = { ...common, ticketSaleOpen: true, externalTicketUrl, ticketTypes: [{ id: 'offer', price, quantity: 100, saleStartsAt: null, saleEndsAt: null }] };
      findUnique.mockResolvedValue(event(offer)); const html = await render();
      if (!externalTicketUrl && eventType === 'WEBINAR') expect(html).toContain('Register and we&#x27;ll email you the link.');
      if (!externalTicketUrl && eventType === 'DINNER') expect(html).toContain('Reserve your seat — capacity is limited for this seated dinner.');
      const copy = externalTicketUrl ? 'Registration is open. View ticket options.' : price > 0 ? 'Tickets are on sale. Claim yours.' : freeCopy;
      expect(html).toContain(copy); expect(countLiteral(html, copy)).toBe(!externalTicketUrl && ['COHORT', 'DESTINATION'].includes(eventType) ? 1 : 2);
      if ((['CONFERENCE', 'VIRTUAL'].includes(eventType) || externalTicketUrl)) {
        expect(html.slice(html.indexOf('id="tickets-heading"')).match(/<p[^>]*>(.*?)<\/p>/)?.[1]).toBe(copy); expect(countLiteral(html, 'registration is open')).toBe(0); expect(countLiteral(html, 'enrollment is open')).toBe(0);
      }
      if (price > 0) expect(html).not.toContain('Free to attend');
      findUnique.mockResolvedValue(event({ ...offer, ticketSaleOpen: false })); const closed = await render();
      expect(closed).not.toContain('Tickets are on sale. Claim yours.'); expect(closed).not.toContain(freeCopy); expect(closed).not.toContain('tickets-heading');
    }
    findUnique.mockResolvedValue(event({ ...common, ticketSaleOpen: true, externalTicketUrl: 'https://tickets.example/helios',
      ticketTypes: [{ id: 'free', price: 0, quantity: 100 }, { id: 'expired', price: 100, quantity: 100, saleEndsAt: new Date('2020-01-01') },
        { id: 'sold-out', price: 100, quantity: 0 }] }));
    const absent = await render(); expect(absent).toContain('Registration is open. View ticket options.'); // External prices are unknown.
    expect(absent).not.toContain('Free to attend'); expect(absent).not.toContain('Tickets are on sale. Claim yours.');
    findUnique.mockResolvedValue(event({ ...common, ticketSaleOpen: true })); const unavailable = await render();
    expect(unavailable).not.toContain(freeCopy); // no native inventory
    expect(unavailable).not.toContain('tickets-heading');
  });
  it.each(['CONFERENCE', 'WEBINAR', 'MEETUP', 'DINNER', 'COHORT'])('closes native ticket presentation at total capacity for %s', async eventType => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2027-04-01'));
    try { matchPublicSessionQueries([]);
      for (const totalCapacity of [0, -1, 1]) for (const price of [0, 49900]) for (const occupied of [0, 1]) for (const externalTicketUrl of [null, 'https://tickets.example/helios']) {
        findUnique.mockResolvedValue(event({ eventType, totalCapacity, ticketSaleOpen: true, externalTicketUrl,
          venue: DURHAM_VENUE, scholarshipOpen: true, _count: { registrations: occupied, faqItems: 1 },
          pageConfig: { sections: ['hero', 'explore', 'tickets'].map(key => ({ key, visible: true })) },
          ticketTypes: [{ id: 'remaining', price, quantity: 100 }] }));
        const html = await render(undefined, true); if (externalTicketUrl) { expect(html).toContain(`href="${externalTicketUrl}"`); expect(html).not.toContain('Sold out'); expect(html).not.toContain('Only 1 spot left'); } expect(html.includes('tickets-heading')).toBe(totalCapacity <= 0 || occupied === 0 || Boolean(externalTicketUrl));
        if (totalCapacity > 0 && occupied && !externalTicketUrl) {
          for (const copy of ['Tickets are on sale', 'Registration is open', 'RSVP is open', 'Enrollment is open']) expect(html).not.toContain(copy);
          expect(html).not.toContain('href="/events/helios-2027/register"'); if (externalTicketUrl) expect(html).not.toContain(`href="${externalTicketUrl}"`);
        } else if (price) expect(html).toContain(externalTicketUrl ? 'Registration is open. View ticket options.' : 'Tickets are on sale. Claim yours.');
      }
      expect(findUnique.mock.calls.filter(([args]) => args.include).at(-1)?.[0].include._count.select.registrations).toEqual({ where: occupyingInventoryWhere({}, new Date()) });
    } finally { vi.useRealTimers(); }
  });
  it.each([null, 'https://tickets.example/helios'])('pairs the native/external %s hero and band with a separate custom Explore destination', async externalTicketUrl => {
    const heroCtaHref = 'https://legacy.example/checkout';
    findUnique.mockResolvedValue(event({ ticketSaleOpen: true, externalTicketUrl, venue: DURHAM_VENUE,
      ticketTypes: [{ id: 'remaining', price: 100, quantity: 100 }], _count: { registrations: 0, faqItems: 1 },
      pageConfig: { heroCtaLabel: 'Join the waitlist', heroCtaHref, sections: ['hero', 'tickets', 'explore'].map(key => ({ key, visible: true })) } }));
    const html = await render(); expect(countLiteral(html, `href="${externalTicketUrl ?? '/events/helios-2027/register'}"`)).toBe(3);
    expect(countLiteral(html, `href="${heroCtaHref}"`)).toBe(0); expect(html).not.toContain('Join the waitlist'); expect(countLiteral(html, 'target="_blank"')).toBe(externalTicketUrl ? 3 : 0);
    findUnique.mockResolvedValue(event({ externalTicketUrl, venue: DURHAM_VENUE, scholarshipOpen: true, _count: { registrations: 0, faqItems: 1 }, pageConfig: { heroCtaLabel: 'Save the date', heroCtaHref, sections: ['hero', 'tickets', 'explore'].map(key => ({ key, visible: true })) } }));
    const closed = await render(); expect(countLiteral(closed, `href="${heroCtaHref}"`)).toBe(externalTicketUrl ? 0 : 1); if (externalTicketUrl) expect(closed).not.toContain('Save the date');
    expect(closed).not.toContain(`href="${externalTicketUrl ?? '/events/helios-2027/register'}"`); expect(closed).not.toContain('tickets-heading');
  });
  it('hides a custom CTA when a configured external destination is corrupt', async () => {
    const custom = { heroCtaLabel: 'Join the waitlist', heroCtaHref: '/events/helios-2027/register' }, corrupt = event({ ticketSaleOpen: true, externalTicketUrl: 'http://insecure.example/tickets', pageConfig: { ...custom, sections: [{ key: 'hero', visible: true }] } });
    for (const adopted of [false, true]) { loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted })); findUnique.mockResolvedValue(corrupt);
      const html = await render(); expect(html).not.toContain(custom.heroCtaLabel); expect(html).not.toContain(`href="${custom.heroCtaHref}"`); if (adopted) expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toBeNull(); }
    expect(exploreModule.resolveLandingTicketCta({ eventSlug: corrupt.slug, ticketSaleOpen: true, ticketCtaKind: 'hidden', externalTicketConfigured: true, resolved: custom })).toBeNull(); expect(resolveComposedHeroCta({ showRegister: false, ticketCta: { kind: 'hidden' }, allowCustomFallback: false, ...custom })).toBeNull();
  });
  it('hides sold-out workshop registration even with remaining event capacity', async () => {
    const fullEvent = event({ ticketSaleOpen: true, scheduleStatus: 'PUBLISHED', ticketTypes: [{ id: 'sold', quantity: 1, sold: 1 }] });
    sessionFindFirst.mockResolvedValue({ ...visible, sessionType: 'WORKSHOP', event: fullEvent, signups: [], tags: [], workshopMaterials: [{ id: 'material', title: 'Workbook', url: 'https://example.test/workbook', isGated: true }] });
    const html = renderToStaticMarkup(await ScheduleSessionPage({ params: Promise.resolve({ eventSlug: fullEvent.slug, sessionId: 'visible' }) }));
    expect(html).toContain('Workbook'); expect(html).not.toContain('href="/events/helios-2027/register"');
  });
  it.each([null, 'https://tickets.example/helios'])('hides full-event shell and session registration for %s including pending holds', async externalTicketUrl => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2027-04-01'));
    try {
      for (const totalCapacity of [0, -1, 1]) for (const occupied of [0, 1]) {
        const fullEvent = event({ ticketTypes: [{ quantity: 100, sold: 0 }], totalCapacity, ticketSaleOpen: true, externalTicketUrl, scheduleStatus: 'PUBLISHED', _count: { registrations: occupied } });
        findUnique.mockResolvedValue(fullEvent);
        sessionFindFirst.mockResolvedValue({ id: 'talk', title: 'Capacity workshop', sessionType: 'WORKSHOP', startTime: fullEvent.startDate, endTime: fullEvent.endDate,
          event: fullEvent, speakers: [], signups: [], tags: [], workshopMaterials: [{ id: 'material', title: 'Workbook', url: 'https://example.test/workbook', isGated: true }] });
        const detail = await ScheduleSessionPage({ params: Promise.resolve({ eventSlug: fullEvent.slug, sessionId: 'talk' }) }); const html = await renderPublic(detail);
        expect(html.includes(`href="${externalTicketUrl ?? '/events/helios-2027/register'}"`)).toBe(totalCapacity <= 0 || !occupied || Boolean(externalTicketUrl));
        expect(renderToStaticMarkup(detail).includes(`href="${externalTicketUrl ?? '/events/helios-2027/register'}"`)).toBe(totalCapacity <= 0 || !occupied || Boolean(externalTicketUrl));
        if (occupied && totalCapacity > 0) expect(html).not.toContain('href="/events/helios-2027/register"');
        expect(findUnique.mock.lastCall?.[0].select._count.select.registrations).toEqual({ where: occupyingInventoryWhere({}, new Date()) }); expect(sessionFindFirst.mock.lastCall?.[0].select.event.select._count.select.registrations).toEqual({ where: occupyingInventoryWhere({}, new Date()) });
      }
    } finally { vi.useRealTimers(); }
  });
  it.each(['Buy passes', null, '   ', '  Buy passes  '])('uses the shared %s CTA label on all three surfaces', async heroCtaLabel => {
    findUnique.mockResolvedValue(event({ ticketSaleOpen: true, externalTicketUrl: 'https://tickets.example/helios', venue: DURHAM_VENUE,
      _count: { registrations: 0, faqItems: 1 }, pageConfig: { heroCtaLabel, sections: ['hero', 'tickets', 'explore'].map(key => ({ key, visible: true })) } }));
    const html = await render(); expect(countLiteral(html.replace(/<[^>]*>/g, ''), heroCtaLabel?.trim() || 'Register')).toBe(3);
  });
  it.each(['COMPLETED', 'CANCELLED', 'past', 'boundary', 'future'])('gates standard and composed custom CTAs at %s', async state => {
    vi.useFakeTimers(); const now = new Date('2027-05-02'); vi.setSystemTime(now);
    try { sessionFindMany.mockResolvedValue([]); for (const adopted of [false, true]) {
      loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted })); const closed = ['COMPLETED', 'CANCELLED', 'past'].includes(state);
      findUnique.mockResolvedValue(event({ status: ['COMPLETED', 'CANCELLED'].includes(state) ? state : 'PUBLISHED',
        endDate: new Date(+now + (state === 'past' ? -1 : state === 'future' ? 1 : 0)),
        pageConfig: { heroCtaLabel: 'Join the waitlist', heroCtaHref: '/waitlist', sections: [{ key: 'hero', visible: true }] } }));
      const html = await render(); if (adopted) expect(buildHomeRenderContext.mock.lastCall?.[1].featuredEventCta).toEqual(closed ? null : { href: '/waitlist', external: false, label: 'Join the waitlist' });
      else expect(html.includes('href="/waitlist"')).toBe(!closed);
    } } finally { vi.useRealTimers(); }
  });
  it('builds one canonical card set for partner and ticket availability and rendering', async () => {
    const build = vi.spyOn(exploreModule, 'buildExploreCards');
    try { for (const partners of [false, true]) for (const available of [false, true]) {
      pageCoverage.partners = partners; build.mockClear();
      findUnique.mockResolvedValue(event({ ticketSaleOpen: true, venue: DURHAM_VENUE, _count: { registrations: 0, faqItems: 1 },
        ticketTypes: [{ id: 'offer', price: 100, quantity: available ? 100 : 0 }], pageConfig: { heroCtaLabel: 'Waitlist', heroCtaHref: '/waitlist', sections: [{ key: 'explore', visible: true }] } }));
      const html = await render(); expect(build).toHaveBeenCalledTimes(1); expect(pageCoverage.sections.includes('explore')).toBe(partners || available); expect(html.includes('explore-event-heading')).toBe(partners || available); expect(html.includes('Sponsors &amp; partners')).toBe(partners); expect(html.includes('Tickets are on sale. Claim yours.')).toBe(available); expect(html).not.toContain('/waitlist');
    } } finally { pageCoverage.partners = false; build.mockRestore(); }
  });
  it('counts copy containing regular-expression metacharacters literally', () => expect(countLiteral('Join (now)? Join (now)?', 'Join (now)?')).toBe(2));
  it('renders truthful Explore copy for signup-off, paid-sale, and free dinner RSVP states', async () => {
    matchPublicSessionQueries([{ ...visible, speakerName: null, sessionType: 'TALK' }]);
    const common = {
      scheduleStatus: 'PUBLISHED', scholarshipOpen: true, venue: DURHAM_VENUE,
      tracks: [{ id: 'track-1', name: 'Systems', description: null, color: null, sessions: [{ id: 'visible' }] }],
      _count: { registrations: 0, volunteerNeeds: 0, faqItems: 1 }, pageConfig: { sections: [{ key: 'explore', visible: true }] }, };
    findUnique.mockResolvedValue(event(common)); const signupOff = await render();
    expect(signupOff).toContain('Every session by day, room and track.'); expect(signupOff).not.toContain('Build your own agenda.'); expect(signupOff).toContain('Explore the topics that fit the work you do.');
    expect(signupOff).not.toContain('Pick the room that fits the job you do.');
    findUnique.mockResolvedValue(event({ ...common, ticketSaleOpen: true, ticketTypes: [{ id: 'paid', price: 2500, quantity: 100, isComped: false, isScholarship: false, saleStartsAt: null, saleEndsAt: null, tierGroup: null, tierOrder: null, tierProgressionRule: null }] })); const paid = await render();
    expect(paid).toContain('Tickets are on sale. Claim yours.');
    findUnique.mockResolvedValue(event({ ...common, eventType: 'DINNER', ticketSaleOpen: true, ticketTypes: [{ id: 'free', price: 0, quantity: 100, isComped: false, isScholarship: false, saleStartsAt: null, saleEndsAt: null, tierGroup: null, tierOrder: null, tierProgressionRule: null }] })); const dinner = await render();
    expect(dinner).toContain('RSVP</h3>'); expect(dinner).toContain('RSVP is open. Save your place.'); expect(dinner).not.toContain('Tickets are on sale.');
  });
  it.each([
    ['reports no public content when there are zero sessions', [], 'PUBLISHED', false],
    ['hides the schedule when only unpublished or out-of-window sessions exist', [
      { ...visible, isPublished: false }, { ...visible, startTime: new Date('2027-04-30T23:00:00Z') },
      { ...visible, endTime: new Date('2027-05-02T01:00:00Z') }, ], 'PUBLISHED', false],
    ['excludes unpublished and out-of-window sessions', [{ ...visible, isPublished: false }], 'PUBLISHED', false],
    ['keeps a published session inside the event window', [visible], 'PUBLISHED', true],
    ['rejects an otherwise eligible zero-length session', [{ ...visible, endTime: visible.startTime }], 'PUBLISHED', false],
    ['hides visible sessions while the schedule is draft', [visible], 'DRAFT', false],
  ] as const)('%s', async (_name, sessions, scheduleStatus, shown) => {
    // Fixed database results; the exact query assertion owns predicate coverage.
    matchPublicSessionQueries(shown ? [...sessions] : []);
    findUnique.mockResolvedValue(event({ scheduleStatus, scholarshipOpen: true, _count: { registrations: 0, volunteerNeeds: 0, faqItems: 1 }, pageConfig: { sections: [{ key: 'explore', visible: true }] }, }));
    const html = await render();
    expect(html.includes('aria-labelledby="explore-event-heading"')).toBe(shown); expect(html.includes('Every session by day, room and track.')).toBe(shown);
    if (shown) {
      expect(html).toContain('Everything at Helios Summit 2027'); expect(html).toContain('href="/events/helios-2027/schedule"');
    }
  });
  it.each([
    ['an out-of-window named speaker', { ...visible, speakerName: 'Outside Speaker', sessionType: 'TALK',
      startTime: new Date('2027-04-30T22:00:00Z'), endTime: new Date('2027-04-30T23:00:00Z') }, false, {}],
    ['an in-window linked-only speaker', { ...visible, speakerName: null, sessionType: 'TALK',
      speakers: [{ name: 'Linked Speaker', displayOrder: 0 }] }, true, {}],
    ['type-hidden tracks', { ...visible, speakerName: null, sessionType: 'TALK' }, false, { eventType: 'DINNER', tracks: [{ id: 't', name: 'Topic', description: null, color: null, sessions: [{ id: 'visible' }] }] }],
  ] as const)('%s controls the speaker card and three-card cutoff', async (_name, session, shown, overrides) => {
    queryRaw.mockResolvedValue(shown ? [{ name: 'Linked Speaker', photo: null, title: null, company: null }] : []);
    matchPublicSessionQueries(shown ? [session] : []);
    findUnique.mockResolvedValue(event({ scheduleStatus: 'PUBLISHED', scholarshipOpen: true, _count: { registrations: 0, volunteerNeeds: 0, faqItems: 1 }, pageConfig: { sections: [{ key: 'explore', visible: true }] }, ...overrides, }));
    const html = await render(); expect(pageCoverage.sections.includes('explore')).toBe(shown); expect(html.includes('href="/events/helios-2027/speakers"')).toBe(shown);
    expect(html.includes('aria-labelledby="explore-event-heading"')).toBe(shown);
    if (shown) expect(html).toContain('href="/events/helios-2027/schedule"');
  });
});
