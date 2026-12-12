/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  buildExploreCards,
  MIN_EXPLORE_CARDS,
} from '@/app/(public)/events/[eventSlug]/components/landing-sections/explore';
import {
  MARQUEE_TWO_ROW_THRESHOLD,
  splitMarqueeRows,
  type MarqueeEntry,
} from '@/components/company-marquee';
import {
  buildEventPageDataAvailability,
  EVENT_PAGE_SECTION_KEYS,
  getDefaultSectionConfig,
} from '@/lib/event-page-config';

type ExploreInput = Parameters<typeof buildExploreCards>[0];

const EMPTY: ExploreInput = {
  eventSlug: 'example-conf-2027',
  scheduleIsPublished: false,
  hasPublicScheduleContent: false,
  featuredSpeakers: [],
  sponsorsByTier: [],
  communityPartners: [],
  tracks: [],
  venue: null,
  ticketSaleOpen: false,
  scholarshipOpen: false,
};

const speaker = { name: 'Ada Example', photo: null, title: null, company: null };
const track = (id: string) => ({ id, name: `Track ${id}`, description: null, color: null });

describe('buildExploreCards', () => {
  it('offers nothing for an event with no published content', () => {
    expect(buildExploreCards(EMPTY)).toEqual([]);
    expect(MIN_EXPLORE_CARDS).toBe(3);
  });

  it('links only to pages that have something behind them, with real counts', () => {
    const cards = buildExploreCards({
      ...EMPTY,
      scheduleIsPublished: true,
      hasPublicScheduleContent: true,
      featuredSpeakers: [speaker],
      tracks: [track('a'), track('b')],
      venue: { name: 'Example Hall', city: 'Raleigh', state: 'NC' },
      hasFaq: true,
      scholarshipOpen: true,
      ticketSaleOpen: true,
    });
    expect(cards.map((card) => [card.key, card.href])).toEqual([
      ['schedule', '/events/example-conf-2027/schedule'],
      ['speakers', '/events/example-conf-2027/speakers'],
      ['tracks', '/events/example-conf-2027/tracks'],
      ['venue', '/events/example-conf-2027/venue'],
      ['faq', '/events/example-conf-2027/faq'],
      ['scholarships', '/events/example-conf-2027/scholarships'],
      ['tickets', '/events/example-conf-2027/register'],
    ]);
    expect(cards.find((card) => card.key === 'tracks')?.stat).toBe('2 tracks');
    expect(cards.find((card) => card.key === 'venue')?.stat).toBe('Raleigh, NC');
  });

  it('hides the schedule when the published schedule has zero sessions', () => {
    expect(
      buildExploreCards({
        ...EMPTY,
        scheduleIsPublished: true,
        hasPublicScheduleContent: false,
      }),
    ).toEqual([]);
  });

  it('hides the schedule when only unpublished or out-of-window sessions exist', () => {
    expect(
      buildExploreCards({
        ...EMPTY,
        scheduleIsPublished: true,
        hasPublicScheduleContent: false,
      }),
    ).toEqual([]);
  });

  it('shows the schedule when at least one session is publicly visible', () => {
    expect(
      buildExploreCards({
        ...EMPTY,
        scheduleIsPublished: true,
        hasPublicScheduleContent: true,
      }).map((card) => card.key),
    ).toEqual(['schedule']);
  });

  it('hides the schedule until it is published and when the event type has no schedule page', () => {
    expect(buildExploreCards({ ...EMPTY, scheduleIsPublished: false })).toEqual([]);
    expect(
      buildExploreCards({
        ...EMPTY,
        scheduleIsPublished: true,
        hasPublicScheduleContent: true,
        showScheduleCta: false,
      }),
    ).toEqual([]);
  });

  it('hides tracks while the schedule is draft and shows them after publication', () => {
    expect(
      buildExploreCards({ ...EMPTY, scheduleIsPublished: false, tracks: [track('a')] }),
    ).toEqual([]);
    expect(
      buildExploreCards({ ...EMPTY, scheduleIsPublished: true, tracks: [track('a')] }).map(
        (card) => card.key,
      ),
    ).toEqual(['tracks']);
  });

  it('sends the ticket card to an external seller in a new tab when one is configured', () => {
    const [card] = buildExploreCards({
      ...EMPTY,
      ticketSaleOpen: true,
      ticketCtaHref: 'https://tickets.example.com/conf',
      ticketCtaExternal: true,
      registerCtaLabel: 'Get tickets',
    });
    expect(card).toMatchObject({
      key: 'tickets',
      title: 'Get tickets',
      href: 'https://tickets.example.com/conf',
      external: true,
    });
  });
});

describe('explore section registration', () => {
  it('is a known section, always offered, and sits mid-page in the conference default', () => {
    expect(EVENT_PAGE_SECTION_KEYS).toContain('explore');
    expect(buildEventPageDataAvailability({}).explore).toBe(true);
    const order = getDefaultSectionConfig('CONFERENCE').map((entry) => entry.key);
    expect(order[0]).toBe('hero');
    expect(order.indexOf('speakers')).toBeLessThan(order.indexOf('explore'));
    expect(order.indexOf('explore')).toBeLessThan(order.indexOf('tickets'));
    expect([...order].sort()).toEqual([...EVENT_PAGE_SECTION_KEYS].sort());
  });
});

describe('splitMarqueeRows', () => {
  const entries: MarqueeEntry[] = Array.from({ length: 5 }, (_, index) => ({
    name: `Org ${index}`,
    imageUrl: null,
    kind: 'company',
  }));

  it('keeps one strip intact', () => {
    expect(splitMarqueeRows(entries, 1)).toEqual([entries]);
  });

  it('deals two rows alternately without losing or repeating an entry', () => {
    const [first, second] = splitMarqueeRows(entries, 2);
    expect(first.map((entry) => entry.name)).toEqual(['Org 0', 'Org 2', 'Org 4']);
    expect(second.map((entry) => entry.name)).toEqual(['Org 1', 'Org 3']);
  });

  it('never returns an empty second row', () => {
    expect(splitMarqueeRows(entries.slice(0, 1), 2)).toHaveLength(1);
    expect(MARQUEE_TWO_ROW_THRESHOLD).toBeGreaterThan(8);
  });
});
