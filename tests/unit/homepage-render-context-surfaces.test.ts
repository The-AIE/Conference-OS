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

const { loadedPlans } = vi.hoisted(() => ({
  loadedPlans: [] as Array<ReadonlyArray<{ key: string; type: string }>>,
}));

vi.mock('@/lib/homepage-data', () => ({
  loadHomepageData: async () => ({
    nextEvent: null,
    sponsors: [],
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
});
