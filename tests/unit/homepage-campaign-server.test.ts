/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactModule from 'react';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import type * as HomepageSections from '@/lib/homepage-sections';
import type {
  HomepageSectionSnapshot,
  ResolvedSection,
} from '@/lib/homepage-sections';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  loadCampaignPhase: vi.fn(),
  loadHomepageSectionSnapshot: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    cache: <T extends () => Promise<unknown>>(fn: T) => {
      let cached: ReturnType<T> | undefined;
      return (() => {
        cached ??= fn() as ReturnType<T>;
        return cached;
      }) as unknown as T;
    },
  };
});

vi.mock('@/lib/db', () => ({
  prisma: { organization: { findFirst: mocks.findFirst } },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn }),
}));

vi.mock('@/lib/campaign-phase-server', () => ({
  loadCampaignPhase: mocks.loadCampaignPhase,
}));

vi.mock('@/lib/homepage-sections', async (importOriginal) => {
  const actual = await importOriginal<typeof HomepageSections>();
  return {
    ...actual,
    loadHomepageSectionSnapshot: mocks.loadHomepageSectionSnapshot,
  };
});

import {
  isHomepageAnchorReady,
  loadHomepageCampaignState,
  resolveHomepageCampaignState,
} from '@/lib/homepage-campaign-server';

function candidate(
  key: string,
  type: ResolvedSection['type'],
  orderIndex: number,
  isVisible = true,
) {
  return Object.freeze({
    key,
    type,
    orderIndex,
    config: Object.freeze(Object.create(null) as Record<string, unknown>),
    isDefault: false,
    isVisible,
  });
}

function snapshot(): HomepageSectionSnapshot {
  return Object.freeze({
    status: 'adopted',
    invalidRowCount: 0,
    sections: Object.freeze([
      candidate('hero', 'HERO', 0),
      candidate('news', 'NEWS', 1),
      candidate('join', 'NEWSLETTER', 2, false),
    ]),
  });
}

function phase(): ResolvedCampaignPhase {
  return Object.freeze({
    key: 'tickets',
    label: 'Tickets available',
    startsAt: '2026-09-15T12:00:00.000Z',
    primaryCta: Object.freeze({
      text: 'Join us',
      href: '#subscribe',
      external: false,
    }),
    secondaryCta: Object.freeze({
      text: 'View schedule',
      href: '/events/helios/schedule',
      external: false,
    }),
    showKeys: Object.freeze(['join']),
    hideKeys: Object.freeze(['news']),
  });
}

describe('request-scoped homepage campaign state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue({
      id: 'org-1',
      featuredEventId: 'event-1',
    });
    mocks.loadHomepageSectionSnapshot.mockResolvedValue(snapshot());
  });

  it('validates candidate anchors against their effective plan and returns that plan', async () => {
    mocks.loadCampaignPhase.mockImplementation(async (input) => {
      const resolved = phase();
      return input.isHomepageAnchorReady({
        href: resolved.primaryCta.href,
        phase: resolved,
      })
        ? resolved
        : null;
    });

    const state = await resolveHomepageCampaignState();

    expect(mocks.loadHomepageSectionSnapshot).toHaveBeenCalledOnce();
    expect(mocks.loadHomepageSectionSnapshot).toHaveBeenCalledWith('org-1');
    expect(mocks.loadCampaignPhase).toHaveBeenCalledWith({
      eventId: 'event-1',
      isHomepageAnchorReady: expect.any(Function),
    });
    expect(state.phase?.primaryCta.href).toBe('#subscribe');
    expect(state.plan.map(({ key }) => key)).toEqual(['hero', 'join']);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.plan)).toBe(true);
    expect(state.plan.every(Object.isFrozen)).toBe(true);
  });

  it('fails unknown and hidden homepage anchors closed', () => {
    const visible: ResolvedSection[] = [
      candidate('hero', 'HERO', 0),
      candidate('news', 'NEWS', 1),
      candidate('events', 'EVENTS_DIRECTORY', 2),
      candidate('join', 'NEWSLETTER', 3),
    ];

    // NEWS, CONTACT, and the past-events subsection render only when their
    // content predicates pass. Plan membership alone cannot prove those ids
    // exist, so campaign CTAs must fail them closed.
    expect(isHomepageAnchorReady('#news', visible)).toBe(false);
    expect(isHomepageAnchorReady('#contact', visible)).toBe(false);
    expect(isHomepageAnchorReady('#past', visible)).toBe(false);
    expect(isHomepageAnchorReady('/#events', visible)).toBe(true);
    expect(isHomepageAnchorReady('#subscribe', visible)).toBe(true);
    expect(isHomepageAnchorReady('#future-section', visible)).toBe(false);
    expect(isHomepageAnchorReady('https://example.test', visible)).toBe(false);
  });

  it('keeps the baseline plan and no phase when the featured event is absent', async () => {
    mocks.findFirst.mockResolvedValue({ id: 'org-1', featuredEventId: null });
    mocks.loadCampaignPhase.mockResolvedValue(null);

    const state = await resolveHomepageCampaignState();

    expect(mocks.loadCampaignPhase).toHaveBeenCalledWith({
      eventId: null,
      isHomepageAnchorReady: expect.any(Function),
    });
    expect(state.phase).toBeNull();
    expect(state.plan.map(({ key }) => key)).toEqual(['hero', 'news']);
  });

  it('degrades an organization query failure without leaking details', async () => {
    mocks.findFirst.mockRejectedValue(
      Object.assign(new Error('sensitive connection detail'), { code: 'P1001' }),
    );
    mocks.loadCampaignPhase.mockResolvedValue(null);

    const state = await resolveHomepageCampaignState();

    expect(mocks.loadHomepageSectionSnapshot).toHaveBeenCalledWith(null);
    expect(state.organizationId).toBeNull();
    expect(state.featuredEventId).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(
      'homepage campaign organization load failed; using defaults',
      { code: 'P1001' },
    );
  });

  it('memoizes one exact object for layout and page calls in a request', async () => {
    mocks.loadCampaignPhase.mockResolvedValue(phase());

    const [layoutState, pageState] = await Promise.all([
      loadHomepageCampaignState(),
      loadHomepageCampaignState(),
    ]);

    expect(layoutState).toBe(pageState);
    expect(mocks.findFirst).toHaveBeenCalledOnce();
    expect(mocks.loadHomepageSectionSnapshot).toHaveBeenCalledOnce();
    expect(mocks.loadCampaignPhase).toHaveBeenCalledOnce();
  });
});
