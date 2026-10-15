/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  HOME_HERO_ACCEPTED_SHAPE,
  parseHomeHeroConfig,
  renderHomeHero,
} from '@/components/homepage/home-hero';
import type { HomeRenderContext } from '@/components/homepage-renderers';

const EVENT_PATH = '/events/all-things-ai-2027';
const MEETUP = 'https://www.meetup.com/all-things-ai-live/';

const featured = {
  eventType: 'CONFERENCE',
  name: 'All Things AI 2027',
  description: null,
  startDate: new Date('2027-04-18T12:00:00Z'),
  endDate: new Date('2027-04-20T12:00:00Z'),
  slug: 'all-things-ai-2027',
  scheduleStatus: null,
  venue: { name: 'Raleigh Convention Center', city: 'Raleigh' },
} satisfies HomeRenderContext['featured'];

function context(overrides: Partial<HomeRenderContext> = {}): HomeRenderContext {
  return {
    featured,
    featuredCaps: {
      registerCtaLabel: 'Register',
      showScheduleCta: false,
      scheduleCtaLabel: 'Schedule',
    },
    featuredEventCta: { href: EVENT_PATH, external: false },
    onFeaturedEventPage: false,
    ...overrides,
  } as HomeRenderContext;
}

const FULL = {
  eyebrow: '  All Things AI  ',
  headline: ' We have a track record. ',
  subhead: ' We built experiences that help people learn. ',
  primaryCta: { label: ' See what is next ', href: ' /events ' },
  secondaryCta: { label: 'Join us on Meetup', href: MEETUP },
  media: {
    videoUrl: 'https://cdn.example.com/sizzle.mp4',
    posterUrl: '/brand/hero-poster.webp',
    alt: ' Attendees at All Things AI ',
  },
  unknown: 'dropped',
};

function markup(config: Record<string, unknown>, ctx = context()): string {
  const node = renderHomeHero(ctx, config);
  return node == null ? '' : renderToStaticMarkup(node);
}

describe('HOME_HERO config parser (#1983)', () => {
  it('parses a full config, trimming strings and dropping unknown keys', () => {
    expect(parseHomeHeroConfig(FULL)).toEqual({
      eyebrow: 'All Things AI',
      headline: 'We have a track record.',
      subhead: 'We built experiences that help people learn.',
      primaryCta: { label: 'See what is next', href: '/events' },
      secondaryCta: { label: 'Join us on Meetup', href: MEETUP },
      media: {
        videoUrl: 'https://cdn.example.com/sizzle.mp4',
        posterUrl: '/brand/hero-poster.webp',
        alt: 'Attendees at All Things AI',
      },
      showNextEvent: true,
    });
    for (const key of Object.keys(FULL).filter((k) => k !== 'unknown')) {
      expect(HOME_HERO_ACCEPTED_SHAPE).toContain(key);
    }
  });

  it('fails closed without a usable headline', () => {
    for (const config of [{}, { headline: '   ' }, { headline: 42 }, null, [], 'x']) {
      expect(parseHomeHeroConfig(config)).toBeNull();
    }
    const accessor = {};
    Object.defineProperty(accessor, 'headline', { get: () => 'From a getter', enumerable: true });
    expect(parseHomeHeroConfig(accessor)).toBeNull();
  });

  it('rejects unsafe hrefs and media URLs', () => {
    const unsafe = [
      'javascript:alert(1)',
      '//evil.example/x',
      'http://example.com/',
      'https://user:pass@example.com/',
      'https://localhost/x',
      'https://127.0.0.1/x',
      '/\\evil.example',
      '/%2e//127.0.0.1/admin',
      '/path​hidden',
      'data:text/html,hi',
      'mailto:hello@example.com',
      'events',
    ];
    for (const href of unsafe) {
      const parsed = parseHomeHeroConfig({
        headline: 'Hi',
        primaryCta: { label: 'Go', href },
        media: { videoUrl: href, posterUrl: href, alt: 'x' },
      });
      expect(parsed?.primaryCta, href).toBeNull();
      expect(parsed?.media, href).toBeNull();
    }
  });

  it('ignores malformed optional fields and defaults showNextEvent to true', () => {
    const parsed = parseHomeHeroConfig({
      headline: 'Hi',
      eyebrow: 7,
      primaryCta: { href: '/events' },
      secondaryCta: 'https://example.com/',
      media: { posterUrl: '/poster.webp', videoUrl: 'javascript:void 0' },
      showNextEvent: 'false',
    });
    expect(parsed).toMatchObject({
      eyebrow: null,
      primaryCta: null,
      secondaryCta: null,
      media: { videoUrl: null, posterUrl: '/poster.webp', alt: null },
      showNextEvent: true,
    });
    expect(parseHomeHeroConfig({ headline: 'Hi', showNextEvent: false })?.showNextEvent).toBe(false);
  });
});

describe('HOME_HERO renderer (#1983)', () => {
  it('renders nothing without a headline', () => {
    expect(renderHomeHero(context(), { eyebrow: 'No headline' })).toBeNull();
  });

  it('renders one h1, the copy, CTAs with their hrefs, the hero marker, and the poster', () => {
    const html = markup(FULL);
    expect(html).toContain('data-page-hero');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>We have a track record\.<\/h1>/);
    expect(html).toContain('All Things AI</p>');
    expect(html).toContain('We built experiences that help people learn.');
    expect(html).toMatch(/<a[^>]*href="\/events"[^>]*>See what is next<\/a>/);
    expect(html).toContain(`href="${MEETUP}"`);
    expect(html).not.toContain('target="_blank"');
    expect(html).toMatch(/<img[^>]*src="\/brand\/hero-poster\.webp"[^>]*alt="Attendees at All Things AI"/);
    // The hero's own type is never bold. The next-event strip's countdown has
    // its own treatment and now server-renders a placeholder (#2292).
    expect(html.slice(0, html.indexOf('data-home-hero-next-event'))).not.toContain('font-bold');
  });

  it('fetches the poster (the LCP element) at high priority (#2292)', () => {
    const html = markup(FULL);
    expect(html).toMatch(/<img[^>]*src="\/brand\/hero-poster\.webp"[^>]*fetchPriority="high"/);
    expect(html).not.toMatch(/<img[^>]*src="\/brand\/hero-poster\.webp"[^>]*loading="lazy"/);
  });

  it('reserves the countdown space in server markup so hydration does not shift the hero (#2292)', () => {
    const html = markup(FULL);
    expect(html).toContain('data-countdown-pending="true"');
    expect(html).toMatch(/<div[^>]*class="[^"]*invisible[^"]*"[^>]*aria-hidden="true"/);
  });

  it('reserves no countdown space when the featured event has already started (#2292)', () => {
    const started = {
      ...featured,
      startDate: new Date('2020-04-18T12:00:00Z'),
      endDate: new Date('2020-04-20T12:00:00Z'),
    };
    const html = markup(FULL, context({ featured: started }));
    expect(html).toContain('data-home-hero-next-event');
    expect(html).not.toContain('data-countdown-pending');
    expect(html).not.toContain('Counting down to');
  });

  it('server markup never carries a video or the autoplay attribute (reduced-motion safe)', () => {
    const html = markup(FULL);
    expect(html).not.toContain('<video');
    expect(html.toLowerCase()).not.toContain('autoplay');
  });

  it('shows the next-event strip with name, dates, venue, and the featured CTA', () => {
    const html = markup(FULL);
    expect(html).toContain('data-home-hero-next-event');
    expect(html).toContain('All Things AI 2027');
    expect(html).toContain('April 18–20, 2027');
    expect(html).toContain('Raleigh Convention Center, Raleigh');
    expect(html).toMatch(new RegExp(`<a[^>]*href="${EVENT_PATH}"[^>]*>See the event</a>`));
    expect(html).not.toMatch(/>Register</);
  });

  it('reads the strip dates in the event timezone, not the server timezone', () => {
    // 6–9 p.m. Eastern on April 18 crosses midnight UTC.
    const evening = {
      ...featured,
      startDate: new Date('2027-04-18T22:00:00Z'),
      endDate: new Date('2027-04-19T01:00:00Z'),
    };
    expect(markup(FULL, context({ featured: evening }))).toContain('April 18, 2027');

    // 8–11 p.m. Pacific on April 18 is April 18–19 in Eastern and April 19 in UTC.
    const pacific = {
      ...featured,
      timezone: 'America/Los_Angeles',
      startDate: new Date('2027-04-19T03:00:00Z'),
      endDate: new Date('2027-04-19T06:00:00Z'),
    };
    const html = markup(FULL, context({ featured: pacific }));
    expect(html).toContain('April 18, 2027');
    expect(html).not.toContain('April 19');

    expect(markup(FULL, context({ featured: { ...evening, timezone: 'Not/A_Zone' } }))).toContain(
      'April 18, 2027',
    );
  });

  it('lays the strip out on a fixed grid at lg so a font swap cannot reflow it (#2297)', () => {
    const html = markup(FULL);
    const strip = html.slice(html.indexOf('data-home-hero-next-event'));
    expect(strip).toMatch(/class="[^"]*\blg:grid\b[^"]*lg:grid-cols-\[minmax\(0,1fr\)_auto_auto\]/);
    expect(strip).not.toContain('lg:justify-between');
  });

  it('omits the strip when disabled or when nothing is featured', () => {
    expect(markup({ ...FULL, showNextEvent: false })).not.toContain('data-home-hero-next-event');
    expect(markup(FULL, context({ featured: null }))).not.toContain('data-home-hero-next-event');
  });

  it('never links to the page it is on', () => {
    const html = markup(FULL, context({ onFeaturedEventPage: true }));
    expect(html).toContain('data-home-hero-next-event');
    expect(html).not.toContain(`href="${EVENT_PATH}"`);
  });

  it('gives every link a non-empty accessible name', () => {
    const html = markup(FULL, context({
      featuredEventCta: { href: 'https://tickets.example.com/ata', external: true, label: 'Get tickets' },
    }));
    const links = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)];
    expect(links.length).toBe(3);
    for (const [, inner] of links) {
      expect(inner.replace(/<[^>]+>/g, '').trim()).not.toBe('');
    }
    expect(html).toContain('Get tickets');
  });
});
