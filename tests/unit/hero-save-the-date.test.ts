/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderFeaturedEventHero } from '@/components/homepage/featured-event-hero';
import { renderHomeHero } from '@/components/homepage/home-hero';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { renderHeroBeforeInlineSaveTheDate } from './hero-renderer-baseline';
import { eventCalendarLinks, type EventCalendarSource } from '@/lib/event-calendar';
import {
  decideHeroPrimaryCta,
  heroCalendarLinks,
  isExactSaveTheDateHref,
  saveTheDatePath,
} from '@/lib/hero-save-the-date';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';

const SLUG = 'helios-2027';
const PATH = saveTheDatePath(SLUG);
const ORIGIN = resolvePublicAppOrigin();

const calendarEvent: EventCalendarSource = {
  slug: SLUG,
  name: 'Helios Summit 2027',
  description: 'Operators, not spectators.',
  startDate: new Date('2027-04-18T16:00:00.000Z'),
  endDate: new Date('2027-04-21T16:00:00.000Z'),
  timezone: 'America/New_York',
  status: 'PUBLISHED',
  updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  venue: {
    name: 'Raleigh Convention Center',
    address: '500 S Salisbury St',
    city: 'Raleigh',
    state: 'NC',
    zip: '27601',
  },
};

function featuredContext(overrides: Partial<HomeRenderContext> = {}): HomeRenderContext {
  return {
    org: {
      heroHeadline: null,
      heroSubhead: 'A long subhead that stays in the markup.',
      sizzlePosterUrl: null,
      contactEmail: null,
      markSvgUrl: null,
      logoUrl: null,
      blurb: null,
      location: null,
      linkedinUrl: null,
      youtubeUrl: null,
      xUrl: null,
      newsletterUrl: null,
    },
    featured: { ...calendarEvent, eventType: 'CONFERENCE', scheduleStatus: 'PUBLISHED' },
    featuredCaps: {
      registerCtaLabel: 'Get tickets',
      showScheduleCta: true,
      scheduleCtaLabel: 'View schedule',
    },
    campaignPhase: null,
    featuredEventCta: { href: PATH, external: false, label: 'Get the announcements' },
    onFeaturedEventPage: true,
    siteName: 'Helios',
    tagline: null,
    posts: [],
    pastSpeakers: [],
    marqueeItems: [],
    reelUrl: null,
    heroBgImageUrl: null,
    heroBgVideoUrl: null,
    heroBgPosterUrl: null,
    hasHeroBackgroundMedia: false,
    sectionData: {},
    plannedSectionTypes: new Set(),
    eventsColumnLinks: [],
    legalLinks: [],
    ...overrides,
  } as HomeRenderContext;
}

function heroMarkup(overrides: Partial<HomeRenderContext> = {}): string {
  return renderToStaticMarkup(
    renderFeaturedEventHero(featuredContext(overrides), {}) as ReactElement,
  );
}

function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

describe('decideHeroPrimaryCta (#2104)', () => {
  it('is inline for the relative save-the-date path and the same path on the public origin', () => {
    expect(isExactSaveTheDateHref(PATH, SLUG, ORIGIN)).toBe(true);
    expect(isExactSaveTheDateHref(`${ORIGIN}${PATH}`, SLUG, ORIGIN)).toBe(true);
    expect(decideHeroPrimaryCta({ cta: { href: PATH }, eventSlug: SLUG, publicOrigin: ORIGIN })).toBe(
      'inline',
    );
    expect(
      decideHeroPrimaryCta({
        cta: { href: `${ORIGIN}${PATH}` },
        eventSlug: SLUG,
        publicOrigin: ORIGIN,
      }),
    ).toBe('inline');
  });

  it('treats an explicit https :443 and a differently cased host as the same origin', () => {
    const host = new URL(ORIGIN).hostname;
    expect(isExactSaveTheDateHref(`https://${host}:443${PATH}`, SLUG, ORIGIN)).toBe(
      ORIGIN.startsWith('https://'),
    );
    expect(isExactSaveTheDateHref(`https://${host.toUpperCase()}${PATH}`, SLUG, ORIGIN)).toBe(
      ORIGIN.startsWith('https://'),
    );
  });

  it('is not inline for a register CTA, an external href, another path, or no CTA', () => {
    const cases = [
      `/events/${SLUG}/register`,
      'https://tickets.example.test/helios',
      `/events/other-event/save-the-date`,
      'https://events.example.test' + PATH,
    ];
    for (const href of cases) {
      expect(decideHeroPrimaryCta({ cta: { href }, eventSlug: SLUG, publicOrigin: ORIGIN }), href).toBe(
        'button',
      );
    }
    expect(decideHeroPrimaryCta({ cta: null, eventSlug: SLUG, publicOrigin: ORIGIN })).toBe('none');
    expect(decideHeroPrimaryCta({ cta: { href: PATH }, eventSlug: null, publicOrigin: ORIGIN })).toBe(
      'button',
    );
  });

  it('rejects a trailing slash, query, and hash on both the relative and absolute forms', () => {
    const rejected = [
      `${PATH}/`,
      `${PATH}?utm=1`,
      `${PATH}#list`,
      `${ORIGIN}${PATH}/`,
      `${ORIGIN}${PATH}?utm=1`,
      `${ORIGIN}${PATH}#list`,
      `http://${new URL(ORIGIN).hostname}${PATH}`,
      `https://user:pass@${new URL(ORIGIN).hostname}${PATH}`,
    ];
    for (const href of rejected) {
      expect(isExactSaveTheDateHref(href, SLUG, ORIGIN), href).toBe(false);
      expect(decideHeroPrimaryCta({ cta: { href }, eventSlug: SLUG, publicOrigin: ORIGIN }), href).toBe(
        'button',
      );
    }
  });
});

describe('featured-event hero markup outside the save-the-date path', () => {
  function pair(overrides: Partial<HomeRenderContext>): { before: string; after: string } {
    const ctx = featuredContext(overrides);
    return {
      before: renderToStaticMarkup(
        renderHeroBeforeInlineSaveTheDate(ctx, {}) as ReactElement,
      ),
      after: renderToStaticMarkup(renderFeaturedEventHero(ctx, {}) as ReactElement),
    };
  }

  it('is byte-for-byte the pre-move hero for a register CTA, an external CTA, and no CTA', () => {
    const register = pair({
      featuredEventCta: { href: `/events/${SLUG}/register`, external: false, label: 'Get tickets' },
    });
    const external = pair({
      featuredEventCta: {
        href: 'https://tickets.example.test/helios',
        external: true,
        label: 'Get tickets',
      },
    });
    const none = pair({ featuredEventCta: null });

    expect(register.after).toBe(register.before);
    expect(external.after).toBe(external.before);
    expect(none.after).toBe(none.before);
    expect(register.after).toContain('href="/events/helios-2027/register"');
    expect(register.after).not.toContain('target="_blank"');
    expect(external.after).toContain('href="https://tickets.example.test/helios"');
    expect(external.after).toContain('target="_blank"');
    expect(none.after).not.toContain('href="/events/helios-2027/register"');
    expect(none.after).toContain('href="/events/helios-2027/schedule"');
    expect(register.after).not.toContain('data-hero-save-the-date');
    expect(external.after).not.toContain('data-hero-save-the-date');
    expect(none.after).not.toContain('data-hero-save-the-date');
  });
});

describe('featured-event hero inline block', () => {
  it('renders the block for a relative save-the-date primary and keeps the schedule link a button', () => {
    const html = heroMarkup();
    expect(html).toContain('data-hero-save-the-date');
    expect(html).toContain('>Save the date<');
    expect(html).toContain('name="website"');
    expect(html).toContain('Tickets, speakers, and schedule updates. No spam, unsubscribe anytime.');
    expect(html).toContain('href="/events/helios-2027/schedule"');
    expect(html).toContain('>View schedule<');
    expect(html).not.toContain('>Get the announcements<');
    expect(html).toContain('hidden max-w-xl');
  });

  it('renders the block for the absolute public-origin href, including when the CTA has no label', () => {
    const html = heroMarkup({
      featuredEventCta: { href: `${ORIGIN}${PATH}`, external: true },
    });
    expect(html).toContain('data-hero-save-the-date');
    expect(html).not.toContain(`href="${ORIGIN}${PATH}"`);
  });

  it('leaves a non-matching primary as a button, including trailing-slash and query variants', () => {
    for (const href of [`${PATH}/`, `${PATH}?x=1`, `/events/${SLUG}/register`, 'https://tickets.example/x']) {
      const html = heroMarkup({
        featuredEventCta: { href, external: href.startsWith('http'), label: 'Get the announcements' },
      });
      expect(html, href).not.toContain('data-hero-save-the-date');
      expect(html, href).toContain('>Get the announcements<');
    }
  });

  it('does not inline when the campaign primary is something else, even if the fallback is save-the-date', () => {
    const html = heroMarkup({
      featuredEventCta: { href: PATH, external: false, label: 'Get the announcements' },
      campaignPhase: {
        key: 'tickets',
        label: 'Tickets',
        startsAt: '2026-09-15T12:00:00.000Z',
        primaryCta: { text: 'Get your pass', href: 'https://tickets.example.test/helios', external: true },
        secondaryCta: { text: 'Join updates', href: '#subscribe', external: false },
        showKeys: [],
        hideKeys: [],
      },
    });
    expect(html).not.toContain('data-hero-save-the-date');
    expect(html).toContain('>Get your pass<');
    expect(html).toContain('href="#subscribe"');
  });

  it('inlines a campaign primary that points at this event save-the-date page and keeps the secondary a button', () => {
    const html = heroMarkup({
      campaignPhase: {
        key: 'announce',
        label: 'Announced',
        startsAt: '2026-09-15T12:00:00.000Z',
        primaryCta: { text: 'Get the announcements', href: `${ORIGIN}${PATH}`, external: true },
        secondaryCta: { text: 'See the schedule', href: `/events/${SLUG}/schedule`, external: false },
        showKeys: [],
        hideKeys: [],
      },
    });
    expect(html).toContain('data-hero-save-the-date');
    expect(html).not.toContain('>Get the announcements<');
    expect(html).toContain('>See the schedule<');
    expect(html).toContain(`href="/events/${SLUG}/schedule"`);
  });

  it('matches chip hrefs to eventCalendarLinks and hides them for DRAFT', () => {
    const links = eventCalendarLinks(calendarEvent, ORIGIN);
    const html = heroMarkup();
    expect(heroCalendarLinks(calendarEvent, ORIGIN)).toEqual(links);
    expect(html).toContain(`href="${attr(links.icsHref)}"`);
    expect(html).toContain(`href="${attr(links.google)}"`);
    expect(html).toContain(`href="${attr(links.outlookCom)}"`);
    expect(html).toContain(`href="${attr(links.microsoft365)}"`);
    expect(html).toContain('Apple / iCal (.ics)');

    const draft = heroMarkup({
      featured: {
        eventType: 'CONFERENCE',
        name: calendarEvent.name,
        description: calendarEvent.description ?? null,
        startDate: calendarEvent.startDate,
        endDate: calendarEvent.endDate,
        timezone: calendarEvent.timezone ?? null,
        slug: calendarEvent.slug,
        scheduleStatus: 'PUBLISHED',
        status: 'DRAFT',
        updatedAt: calendarEvent.updatedAt,
        venue: {
          name: calendarEvent.venue?.name ?? 'Raleigh Convention Center',
          city: calendarEvent.venue?.city ?? 'Raleigh',
          address: calendarEvent.venue?.address ?? null,
          state: calendarEvent.venue?.state ?? null,
          zip: calendarEvent.venue?.zip ?? null,
        },
      },
    });
    expect(heroCalendarLinks({ ...calendarEvent, status: 'DRAFT' }, ORIGIN)).toBeNull();
    expect(draft).toContain('data-hero-save-the-date');
    expect(draft).not.toContain('Apple / iCal');
    expect(draft).not.toContain('calendar.google.com');
  });
});

describe('HOME_HERO primary only', () => {
  function homeMarkup(config: Record<string, unknown>, ctxOverrides: Partial<HomeRenderContext> = {}) {
    const node = renderHomeHero(featuredContext(ctxOverrides), config);
    return node == null ? '' : renderToStaticMarkup(createElement('div', null, node));
  }

  const base = {
    headline: 'All Things AI',
    subhead: 'Still in the DOM on small screens.',
    secondaryCta: { label: 'Join us on Meetup', href: 'https://www.meetup.com/all-things-ai-live/' },
    showNextEvent: true,
  };

  it('inlines a relative or absolute primary and leaves the secondary and the strip as buttons', () => {
    for (const href of [PATH, `${ORIGIN}${PATH}`]) {
      const html = homeMarkup(
        { ...base, primaryCta: { label: 'Get the announcements', href } },
        {
          featuredEventCta: { href: `/events/${SLUG}`, external: false },
          onFeaturedEventPage: false,
        },
      );
      expect(html, href).toContain('data-hero-save-the-date');
      expect(html, href).toContain('hidden max-w-2xl');
      expect(html, href).toContain('>Join us on Meetup<');
      expect(html, href).toContain('>See the event<');
      expect(html, href).not.toContain('>Get the announcements<');
      expect(html.match(/data-hero-save-the-date/g)).toHaveLength(1);
    }
  });

  it('does not inline a non-matching primary even when the strip CTA is the save-the-date path', () => {
    const html = homeMarkup(
      { ...base, primaryCta: { label: 'See what is next', href: '/events' } },
      { featuredEventCta: { href: PATH, external: false, label: 'Get the announcements' } },
    );
    expect(html).not.toContain('data-hero-save-the-date');
    expect(html).toContain('>See what is next<');
    expect(html).toContain(`href="${PATH}"`);
    expect(html).toContain('>Get the announcements<');
  });
});
