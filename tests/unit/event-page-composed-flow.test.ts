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
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  exploreLoader,
  mainBarrier,
  attendeeOrganizationsLoader,
  buildHomeRenderContext,
  findUnique,
  getOrganization,
  loadHomepageCampaignState,
  standardLoaderCalls,
} = vi.hoisted(() => ({
  exploreLoader: vi.fn<(input: unknown) => Promise<Array<{ key: string; title: string; body: string; href: string }>>>(async () => []),
  mainBarrier: vi.fn<() => Promise<void>>(async () => undefined),
  attendeeOrganizationsLoader: vi.fn(),
  buildHomeRenderContext: vi.fn(),
  findUnique: vi.fn(),
  getOrganization: vi.fn(),
  loadHomepageCampaignState: vi.fn(),
  standardLoaderCalls: [] as string[],
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique }, eventSponsor: { findMany: vi.fn(async () => []) } },
}));
vi.mock('@/lib/event-explore', async (original) => ({ ...await original<object>(), loadEventExplore: exploreLoader }));
vi.mock('@/lib/organization', () => ({ getOrganization }));
vi.mock('@/lib/homepage-campaign-server', () => ({ loadHomepageCampaignState }));
vi.mock('@/lib/homepage-render-context', () => ({ buildHomeRenderContext }));
vi.mock('@/lib/referral-click-server', () => ({
  captureReferralClickFromRequest: async () => undefined,
}));
vi.mock('@/components/homepage-renderers', () => ({
  RENDERERS: {
    HERO: () => createElement('div', { 'data-mock': 'ComposedHero' }),
    NEWS: () => createElement('div', { 'data-mock': 'ComposedNews' }),
  },
}));
vi.mock('@/app/(public)/homepage-campaign-phase-client', () => ({
  HomepageCampaignPhaseBridge: () =>
    createElement('div', { 'data-mock': 'PhaseBridge' }),
}));
vi.mock('@/app/(public)/events/[eventSlug]/event-wrapper', () => ({
  EventWrapper: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-mock': 'EventWrapper' }, children),
}));
vi.mock('@/app/(public)/events/[eventSlug]/components/event-landing-sections', () => ({
  EventLandingSections: (props: { resolved: { sections: string[] } }) =>
    createElement('div', { 'data-mock': 'EventLandingSections', 'data-explore': props.resolved.sections.includes('explore') }),
}));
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
    await mainBarrier();
    return [];
  },
}));
vi.mock('@/lib/event-reviews-data', () => ({
  loadPublicEventReviewSocialProof: async () => {
    standardLoaderCalls.push('reviewSocialProof');
    return { averageRating: null, count: 0, nps: null, featured: [] };
  },
}));
vi.mock('@/lib/public-preview-queries', () => ({
  countEventPublishedSessions: async () => 0,
  loadEventAttendeeOrganizationsPage: attendeeOrganizationsLoader,
  loadEventCommunityPartners: async () => [],
  loadEventFeaturedKeynotes: async () => [],
  loadEventFeaturedSessions: async () => {
    standardLoaderCalls.push('featuredSessions');
    return [];
  },
  loadEventFeaturedSpeakers: async () => [],
  loadEventPaidSponsors: async () => [],
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: async () => new Map(),
}));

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

async function render(demo?: string): Promise<string> {
  const element = await EventPage({
    params: Promise.resolve({ eventSlug: 'helios-2027' }),
    searchParams: Promise.resolve(demo ? { demo } : {}),
  });
  return renderToStaticMarkup(element);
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
    exploreLoader.mockClear();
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

  it("starts Explore alongside the main batch using the loaded event identity", async () => {
    loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted: false }));
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    mainBarrier.mockReturnValueOnce(pending);
    const rendering = EventPage({ params: Promise.resolve({ eventSlug: "helios-2027" }) });
    try {
      await vi.waitFor(() => expect(exploreLoader).toHaveBeenCalled());
      expect(exploreLoader.mock.calls.at(-1)?.[0]).toMatchObject({ event: { id: EVENT_ID, slug: "helios-2027" } });
      expect(findUnique).toHaveBeenCalledTimes(1);
    } finally { release(); await rendering; }
  });

  it("uses loader-approved destinations without a second minimum", async () => {
    loadHomepageCampaignState.mockResolvedValue(campaignState({ adopted: false }));
    exploreLoader.mockResolvedValueOnce(["schedule", "venue"].map((key) => ({ key, title: key, body: key, href: `/events/helios-2027/${key}` })));
    expect(await render()).toContain('data-explore="true"');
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
