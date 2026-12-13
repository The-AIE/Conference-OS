/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SECTION_ORDER,
  getDefaultSectionConfig,
  aboutBodyToSafeHtml,
  buildEventPageDataAvailability,
  parseSectionConfig,
  resolveEventPageConfig,
} from '@/lib/event-page-config';
import { getReadableTextColor } from '@/lib/theme';

const FALLBACK = {
  name: 'Example Conf 2027',
  description: 'A fictional sample conference.',
  logoUrl: 'https://cdn.example.com/event-logo.svg',
  bannerUrl: 'https://cdn.example.com/banner.jpg',
  themeAccentColor: '#ef8b39',
  themePrimaryColor: '#307fe2',
};

const FULL_DATA = buildEventPageDataAvailability({
  explore: { eventSlug: 'test', eventType: 'CONFERENCE', sponsorsByTier: [], tracks: [], hasFaq: true, scholarshipOpen: true, ticketSaleOpen: true },
  hasAboutBody: true,
  hasFeaturedSessions: true,
  hasFeaturedSpeakers: true,
  hasSponsors: true,
  ticketSaleOpen: true,
  cfpOpen: true,
  scholarshipOpen: true,
  hasTracks: true,
  hasSizzleVideo: true,
  hasFeaturedKeynotes: true,
  hasHighlightedReviews: true,
  isCompleted: true,
  hasTravelInfo: true,
});

// The zero-config conference page: what the event feels like first, a tour
// of the rest of the site in the middle, the ways to take part last.
const CONFERENCE_DEFAULT_ORDER = [
  'hero',
  'sizzle',
  'about',
  'keynotes',
  'speakers',
  'tracks',
  'schedule',
  'explore',
  'sponsors',
  'reviews',
  'tickets',
  'travel',
  'cfp',
  'scholarships',
  'recap',
];

describe('parseSectionConfig', () => {
  it('returns the full default order when sections is null', () => {
    const entries = parseSectionConfig(null);
    expect(entries.map((e) => e.key)).toEqual(CONFERENCE_DEFAULT_ORDER);
    expect([...entries.map((e) => e.key)].sort()).toEqual(
      [...DEFAULT_SECTION_ORDER].sort()
    );
    expect(entries.every((e) => e.visible)).toBe(true);
  });

  it('returns defaults for non-array / invalid JSON shapes', () => {
    expect(parseSectionConfig('hero').map((e) => e.key)).toEqual(
      CONFERENCE_DEFAULT_ORDER
    );
    expect(parseSectionConfig({ key: 'hero' }).map((e) => e.key)).toEqual(
      CONFERENCE_DEFAULT_ORDER
    );
  });

  it('honors custom order and visibility; appends missing default keys', () => {
    const entries = parseSectionConfig([
      { key: 'sponsors', visible: true },
      { key: 'hero', visible: false },
      { key: 'unknown', visible: true },
      { key: 'sponsors', visible: false }, // duplicate ignored
      { key: 'about', visible: true },
    ]);
    expect(entries.map((e) => e.key)).toEqual([
      'sponsors',
      'hero',
      'about',
      // remaining defaults, in default order
      'schedule',
      'speakers',
      'tickets',
      'cfp',
      'scholarships',
      'tracks',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
      'travel',
      'explore',
    ]);
    expect(entries.find((e) => e.key === 'hero')?.visible).toBe(false);
    expect(entries.find((e) => e.key === 'sponsors')?.visible).toBe(true);
    expect(entries.find((e) => e.key === 'schedule')?.visible).toBe(true);
  });
});

describe('resolveEventPageConfig — merge + per-field fallback', () => {
  it('uses event defaults when config is null (zero-config polished default)', () => {
    // Without aboutBody data, about is omitted even though it is in the default order.
    const dataNoAbout = { ...FULL_DATA, about: false };
    const resolved = resolveEventPageConfig(null, FALLBACK, dataNoAbout);
    expect(resolved.sections).toEqual(
      CONFERENCE_DEFAULT_ORDER.filter((k) => k !== 'about')
    );
    expect(resolved.heroHeadline).toBe('Example Conf 2027');
    expect(resolved.heroSubhead).toBe('A fictional sample conference.');
    expect(resolved.heroCtaLabel).toBeNull();
    expect(resolved.heroCtaHref).toBeNull();
    expect(resolved.aboutBody).toBeNull();
    expect(resolved.logoUrl).toBe('https://cdn.example.com/event-logo.svg');
    expect(resolved.heroImageUrl).toBe('https://cdn.example.com/banner.jpg');
    expect(resolved.accentColor).toBe('#ef8b39');
    expect(resolved.accentTextColor).toBe(getReadableTextColor('#ef8b39'));
  });

  it('lets EventPageConfig overrides win when set; falls back when unset/blank', () => {
    const resolved = resolveEventPageConfig(
      {
        heroHeadline: 'Build the future',
        heroSubhead: '  ',
        heroCtaLabel: 'Get tickets',
        heroCtaHref: '/events/example-conf-2027/register',
        aboutBody: '## Why attend\n\nBecause it matters.',
        logoUrl: 'https://cdn.example.com/override-logo.png',
        heroImageUrl: null,
        accentColor: '#112233',
        sections: null,
      },
      FALLBACK,
      FULL_DATA
    );

    expect(resolved.heroHeadline).toBe('Build the future');
    // blank override falls back to event description
    expect(resolved.heroSubhead).toBe('A fictional sample conference.');
    expect(resolved.heroCtaLabel).toBe('Get tickets');
    expect(resolved.heroCtaHref).toBe('/events/example-conf-2027/register');
    expect(resolved.aboutBody).toBe('## Why attend\n\nBecause it matters.');
    expect(resolved.logoUrl).toBe('https://cdn.example.com/override-logo.png');
    // null override falls back to banner
    expect(resolved.heroImageUrl).toBe('https://cdn.example.com/banner.jpg');
    // #661 accent authority: Event.themeAccentColor is canonical; config
    // accent is legacy fallback only when Event accent is null.
    expect(resolved.accentColor).toBe('#ef8b39');
  });

  it('uses legacy EventPageConfig.accentColor only when Event accent is null', () => {
    const resolved = resolveEventPageConfig(
      { accentColor: '#112233' },
      {
        name: 'No accent event',
        themeAccentColor: null,
        themePrimaryColor: '#307fe2',
      },
      { hero: true }
    );
    expect(resolved.accentColor).toBe('#112233');
  });

  it('ignores invalid accent hex and falls back to event theme', () => {
    const resolved = resolveEventPageConfig(
      { accentColor: 'not-a-color' },
      FALLBACK,
      { hero: true }
    );
    expect(resolved.accentColor).toBe('#ef8b39');
  });
});

describe('resolveEventPageConfig — ordering + omit-when-no-data', () => {
  it('omits sections that have no data even when visible', () => {
    const resolved = resolveEventPageConfig(null, FALLBACK, {
      hero: true,
      about: false,
      schedule: false,
      speakers: false,
      sponsors: true,
      tickets: false,
      cfp: false,
      scholarships: false,
      tracks: false,
      recap: false,
    });
    expect(resolved.sections).toEqual(['hero', 'sponsors']);
  });

  it('honors organizer order and hides toggled-off sections', () => {
    const resolved = resolveEventPageConfig(
      {
        sections: [
          { key: 'speakers', visible: true },
          { key: 'hero', visible: true },
          { key: 'sponsors', visible: false },
          { key: 'schedule', visible: true },
        ],
      },
      FALLBACK,
      {
        hero: true,
        speakers: true,
        sponsors: true,
        schedule: true,
      }
    );
    // sponsors hidden by config; about/tickets/… have no data so omitted
    expect(resolved.sections).toEqual(['speakers', 'hero', 'schedule']);
  });

  it('never leaves an unconfigured event empty — hero remains when name exists', () => {
    const resolved = resolveEventPageConfig(null, { name: 'Solo Meetup' }, {});
    // hero defaults to available unless explicitly false
    expect(resolved.sections).toEqual(['hero']);
    expect(resolved.heroHeadline).toBe('Solo Meetup');
  });
});

describe('getReadableTextColor accent contrast (WCAG-AA helper)', () => {
  it('picks black on light accents and white on dark accents', () => {
    expect(getReadableTextColor('#ffffff')).toBe('#000000');
    expect(getReadableTextColor('#ffff00')).toBe('#000000');
    expect(getReadableTextColor('#000000')).toBe('#ffffff');
    expect(getReadableTextColor('#112233')).toBe('#ffffff');
    expect(getReadableTextColor('#ef8b39')).toBe('#000000');
    expect(getReadableTextColor(null)).toBe('#ffffff');
    expect(getReadableTextColor('nope')).toBe('#ffffff');
  });

  it('wires accentTextColor through the resolver', () => {
    // Pass Event accent so authority is on Event.themeAccentColor (#661).
    const light = resolveEventPageConfig(
      null,
      { ...FALLBACK, themeAccentColor: '#ffffff', themePrimaryColor: null },
      { hero: true }
    );
    const dark = resolveEventPageConfig(
      null,
      { ...FALLBACK, themeAccentColor: '#0b1426', themePrimaryColor: null },
      { hero: true }
    );
    expect(light.accentTextColor).toBe('#000000');
    expect(dark.accentTextColor).toBe('#ffffff');
  });
});

describe('aboutBodyToSafeHtml', () => {
  it('escapes raw HTML and formats light markdown safely', () => {
    const html = aboutBodyToSafeHtml(
      'Hello <script>alert(1)</script>\n\n**Bold** and [link](https://example.com)\n\n- one\n- two'
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>Bold</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('<ul');
    expect(html).toContain('<li>one</li>');
  });
});

it.each([
  ['CONFERENCE', 'hero sizzle about keynotes speakers tracks schedule explore sponsors reviews tickets travel cfp scholarships recap'],
  ['WEBINAR', 'hero about tickets speakers schedule explore sponsors sizzle keynotes reviews recap cfp scholarships tracks travel'],
  ['MEETUP', 'hero about schedule speakers tickets explore sponsors sizzle keynotes reviews recap cfp scholarships tracks travel'],
  ['VIRTUAL', 'hero about schedule speakers explore tickets cfp sponsors scholarships tracks sizzle keynotes reviews recap travel'],
  ['DINNER', 'hero about tickets schedule explore speakers sponsors cfp scholarships tracks sizzle keynotes reviews recap travel'],
  ['COHORT', 'hero about schedule tickets explore speakers sponsors cfp scholarships tracks sizzle keynotes reviews recap travel'],
  ['DESTINATION', 'hero about travel schedule speakers explore tickets tracks scholarships sponsors cfp sizzle keynotes reviews recap'],
])('places Explore deliberately in the complete %s default', (type, order) => {
  expect(getDefaultSectionConfig(type).map(entry => entry.key)).toEqual(order.split(' '));
});
