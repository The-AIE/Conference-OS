/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1983: section data and planned types follow the page being rendered. The
 * featured event page must load data for its own plan, never for the root's
 * home- rows, and the root must never load the event page's rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadedPlans, sponsors } = vi.hoisted(() => ({
  loadedPlans: [] as Array<ReadonlyArray<{ key: string; type: string }>>,
  sponsors: [] as Array<{ companyName: string; logoUrl: string | null }>,
}));

vi.mock('@/lib/homepage-data', () => ({
  loadHomepageData: async () => ({
    nextEvent: null,
    sponsors,
    organization: {
      id: 'org-1',
      name: 'All Things AI',
      tagline: null,
      featuredEvent: null,
      featuredSpeakerNames: [],
      sizzleVideoUrl: null,
      heroBackgroundImageUrl: null,
      heroBackgroundVideoUrl: null,
      heroBackgroundPosterUrl: null,
    },
    pastSpeakerSessions: [],
    posts: [],
  }),
}));
vi.mock('@/lib/nav-items-query', () => ({
  getSiteFooterLegalLinks: async () => [],
  getSiteFooterEventsLinks: async () => [],
}));
vi.mock('@/lib/homepage-section-data', () => ({
  loadHomepageSectionData: async (plan: ReadonlyArray<{ key: string; type: string }>) => {
    loadedPlans.push(plan);
    return Object.freeze({});
  },
}));

import { buildHomeRenderContext } from '@/lib/homepage-render-context';

type CampaignState = Parameters<typeof buildHomeRenderContext>[0];

const STATE = Object.freeze({
  organizationId: 'org-1',
  featuredEventId: null,
  adopted: true,
  phase: null,
  plan: Object.freeze([{ key: 'home-track-record', type: 'TRACK_RECORD', config: {} }]),
  eventPlan: Object.freeze([{ key: 'audience', type: 'AUDIENCE_BAND', config: {} }]),
}) as unknown as CampaignState;

describe('buildHomeRenderContext surface selection (#1983)', () => {
  beforeEach(() => {
    loadedPlans.length = 0;
    sponsors.length = 0;
  });

  it('loads section data and planned types from the root plan by default', async () => {
    const ctx = await buildHomeRenderContext(STATE);

    expect(loadedPlans).toHaveLength(1);
    expect(loadedPlans[0].map((entry) => entry.key)).toEqual(['home-track-record']);
    expect([...ctx.plannedSectionTypes]).toEqual(['TRACK_RECORD']);
  });

  it('loads section data and planned types from the event plan on the featured event page', async () => {
    const ctx = await buildHomeRenderContext(STATE, { onFeaturedEventPage: true });

    expect(loadedPlans).toHaveLength(1);
    expect(loadedPlans[0].map((entry) => entry.key)).toEqual(['audience']);
    expect([...ctx.plannedSectionTypes]).toEqual(['AUDIENCE_BAND']);
  });

  it('shows the AITP chapter once despite the two imported names, on both surfaces', async () => {
    sponsors.push(
      { companyName: 'Association of IT Professionals – Research Triangle Park', logoUrl: '/2025/aitp.jpg' },
      { companyName: 'Association of IT Professionals Research Triangle', logoUrl: '/2026/aitp.png' },
      { companyName: 'AITP Research Triangle', logoUrl: '/aitp.png' },
      { companyName: 'AITP Charlotte', logoUrl: '/charlotte.png' },
      { companyName: 'AITP', logoUrl: '/national.png' },
    );
    for (const onFeaturedEventPage of [false, true]) {
      const ctx = await buildHomeRenderContext(STATE, { onFeaturedEventPage });
      expect(ctx.marqueeItems.map((item) => item.name)).toEqual([
        'AITP', 'AITP Charlotte', 'AITP Research Triangle',
      ]);
    }
  });

  it('collapses case and spacing differences while retaining distinct organization names', async () => {
    sponsors.push(...['  Acorn  Labs ', 'ACORN LABS', 'Acorn Labs', 'C++', 'C', 'AI Tinkerers RTP', 'AI – RTP Meetup Group']
      .map((companyName, index) => ({ companyName, logoUrl: `/logo-${index}.png` })));
    const ctx = await buildHomeRenderContext(STATE);
    expect(ctx.marqueeItems).toHaveLength(5);
    expect(ctx.marqueeItems.filter((item) => /acorn/i.test(item.name))).toEqual([
      { name: 'Acorn Labs', imageUrl: '/logo-0.png', kind: 'company' },
    ]);
  });

  it('does not let an unusable logo suppress a later usable duplicate', async () => {
    sponsors.push(
      { companyName: 'Acorn Labs', logoUrl: null },
      { companyName: 'ACORN LABS', logoUrl: 'https://api.dicebear.com/seed.svg' },
      { companyName: 'Acorn Labs', logoUrl: '/acorn.png' },
    );
    const ctx = await buildHomeRenderContext(STATE);
    expect(ctx.marqueeItems).toEqual([{ name: 'Acorn Labs', imageUrl: '/acorn.png', kind: 'company' }]);
  });
});
