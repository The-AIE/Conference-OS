/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Codex review of the speaker-tile change: a talk title (and the flip-card
 * link built from it) must not reveal a session whose event schedule the
 * organizer has returned to DRAFT. Legacy null schedules stay public, as on
 * the schedule page itself. Existing grid fields are unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { pastSpeakerSessions } = vi.hoisted(() => ({
  pastSpeakerSessions: [] as Record<string, unknown>[],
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
    pastSpeakerSessions,
    posts: [],
  }),
}));
vi.mock('@/lib/nav-items-query', () => ({
  getSiteFooterLegalLinks: async () => [],
  getSiteFooterEventsLinks: async () => [],
}));
vi.mock('@/lib/homepage-section-data', () => ({
  loadHomepageSectionData: async () => Object.freeze({}),
}));

import { buildHomeRenderContext } from '@/lib/homepage-render-context';

type CampaignState = Parameters<typeof buildHomeRenderContext>[0];

const STATE = Object.freeze({
  organizationId: 'org-1',
  featuredEventId: null,
  adopted: true,
  phase: null,
  plan: Object.freeze([]),
}) as unknown as CampaignState;

function row(key: string, scheduleStatus: 'DRAFT' | 'PUBLISHED' | null) {
  return {
    id: `session-${key}`,
    title: `Talk ${key}`,
    speakerName: `Speaker ${key}`,
    speakerTitle: 'Role',
    speakerCompany: 'Company',
    speakerBlurb: null,
    speakerPhoto: `https://images.example.test/${key}.jpg`,
    event: { slug: 'all-things-ai-2026', scheduleStatus },
  };
}

describe('buildHomeRenderContext past-speaker talk projection', () => {
  beforeEach(() => {
    pastSpeakerSessions.length = 0;
  });

  it('exposes the talk title only when the event schedule is published (legacy null counts)', async () => {
    pastSpeakerSessions.push(
      row('published', 'PUBLISHED'),
      row('legacy', null),
      row('draft', 'DRAFT'),
    );

    const ctx = await buildHomeRenderContext(STATE);
    const byName = new Map(ctx.pastSpeakers.map((speaker) => [speaker.name, speaker]));

    expect(byName.get('Speaker published')?.talkTitle).toBe('Talk published');
    expect(byName.get('Speaker legacy')?.talkTitle).toBe('Talk legacy');
    expect(byName.get('Speaker draft')?.talkTitle).toBeNull();
    // The tile itself is unchanged for a draft schedule: name, company,
    // photo and event slug were public before this feature and remain so.
    expect(byName.get('Speaker draft')).toMatchObject({
      company: 'Company',
      photo: 'https://images.example.test/draft.jpg',
      eventSlug: 'all-things-ai-2026',
    });
  });
});
