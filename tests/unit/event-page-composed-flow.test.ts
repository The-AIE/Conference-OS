/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1973: the featured event's public landing page renders the organization's
 * composed homepage plan; every other shape keeps the standard landing page.
 *
 * Mocks follow tests/unit/homepage-page-flow.test.ts: the page module is the
 * real one, its data edges are stubbed, and assertions read the markup.
 */

import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  buildHomeRenderContext,
  findUnique,
  loadHomepageCampaignState,
  standardLoaderCalls,
} = vi.hoisted(() => ({
  buildHomeRenderContext: vi.fn(),
  findUnique: vi.fn(),
  loadHomepageCampaignState: vi.fn(),
  standardLoaderCalls: [] as string[],
}));

vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique } } }));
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
  EventLandingSections: () =>
    createElement('div', { 'data-mock': 'EventLandingSections' }),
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
  loadEventAttendeeOrganizationsPage: async () => ({ items: [], nextCursor: null }),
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

describe('featured event page composition (#1973)', () => {
  beforeEach(() => {
    findUnique.mockReset();
    loadHomepageCampaignState.mockReset();
    buildHomeRenderContext.mockReset();
    buildHomeRenderContext.mockResolvedValue({ flowMarker: 'ctx' });
    standardLoaderCalls.length = 0;
    findUnique.mockResolvedValue(event());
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
