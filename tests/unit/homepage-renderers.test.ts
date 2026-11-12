/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  planHomepage,
  RENDERABLE_SECTION_TYPES,
  renderHomepage,
} from '@/lib/homepage-compose';
import type {
  HomepageSectionType,
  ResolvedSection,
} from '@/lib/homepage-sections';

const componentMocks = vi.hoisted(() => ({
  pastSpeakers: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children?: ReactNode;
    className?: string;
  }) => createElement('a', { href, className }, children),
}));

vi.mock('@/components/events-directory', () => ({
  EventsDirectory: () =>
    createElement('div', { 'data-mock': 'EventsDirectory' }),
}));

vi.mock('@/components/company-marquee', () => ({
  CompanyMarquee: (props: { items: { length: number } }) =>
    createElement('div', {
      'data-mock': 'CompanyMarquee',
      'data-count': String(props.items.length),
    }),
}));

vi.mock('@/components/newsletter-signup-form', () => ({
  NewsletterSignupForm: () =>
    createElement('div', { 'data-mock': 'NewsletterSignupForm' }),
}));

vi.mock('@/components/contact-form', () => ({
  ContactForm: () => createElement('div', { 'data-mock': 'ContactForm' }),
}));

vi.mock('@/components/hero-background-media', () => ({
  HeroBackgroundMedia: (props: {
    imageUrl?: string | null;
    videoUrl?: string | null;
    posterUrl?: string | null;
  }) =>
    createElement('div', {
      'data-mock': 'HeroBackgroundMedia',
      'data-image-url': props.imageUrl ?? '',
      'data-video-url': props.videoUrl ?? '',
      'data-poster-url': props.posterUrl ?? '',
    }),
}));

vi.mock('@/components/hero-photo-slides', () => ({
  HeroPhotoSlides: (props: {
    slides: Array<{ imageUrl: string; alt: string }>;
  }) =>
    createElement('div', {
      'data-mock': 'HeroPhotoSlides',
      'data-slide-count': String(props.slides.length),
      'data-first-image': props.slides[0]?.imageUrl ?? '',
      'data-first-alt': props.slides[0]?.alt ?? '',
    }),
}));

vi.mock('@/components/countdown-timer', () => ({
  CountdownTimer: (props: { eventName: string; eventHref: string | null }) =>
    createElement('div', {
      'data-mock': 'CountdownTimer',
      'data-event-name': props.eventName,
      'data-event-href': props.eventHref ?? undefined,
    }),
}));

vi.mock('@/components/past-speakers', () => ({
  PastSpeakers: (props: { speakers: unknown[] }) => {
    componentMocks.pastSpeakers(props.speakers);
    return createElement('div', {
      'data-mock': 'PastSpeakers',
      'data-count': String(props.speakers.length),
      'data-speakers': JSON.stringify(props.speakers),
    });
  },
}));

vi.mock('@/components/homepage/speaker-flip-grid', () => ({
  SpeakerFlipGrid: (props: {
    speakers: Array<{ name: string; title: string; blurb: string | null }>;
  }) =>
    createElement('div', {
      'data-mock': 'SpeakerFlipGrid',
      'data-count': String(props.speakers.length),
      'data-first-name': props.speakers[0]?.name ?? '',
      'data-first-title': props.speakers[0]?.title ?? '',
      'data-first-blurb': props.speakers[0]?.blurb ?? '',
    }),
}));

vi.mock('@/components/space-hero-bg', () => ({
  SpaceHeroBg: () => createElement('div', { 'data-mock': 'SpaceHeroBg' }),
}));

import {
  RENDERABLE,
  RENDERERS,
  type HomeOrg,
  type HomeRenderContext,
} from '@/components/homepage-renderers';
import type { RenderableSectionType } from '@/lib/homepage-compose';

const fullOrg: HomeOrg = {
  heroHeadline: null,
  heroSubhead: null,
  sizzlePosterUrl: 'https://example.test/poster.jpg',
  contactEmail: 'hello@example.test',
  markSvgUrl: null,
  logoUrl: null,
  blurb: 'A gathering for operators.',
  location: 'Durham, NC',
  linkedinUrl: 'https://linkedin.com/company/helios',
  youtubeUrl: null,
  xUrl: null,
  newsletterUrl: 'https://example.test/newsletter',
};

const fullCtx: HomeRenderContext = {
  org: fullOrg,
  featured: null,
  featuredCaps: {
    registerCtaLabel: 'Get tickets',
    showScheduleCta: true,
    scheduleCtaLabel: 'View schedule',
  },
  campaignPhase: null,
  featuredEventCta: null,
  onFeaturedEventPage: false,
  siteName: 'Helios Summit',
  tagline: 'Operators, not spectators',
  posts: [
    {
      id: 'post-1',
      slug: 'zephyr-quarterly',
      category: 'Notes',
      title: 'Zephyr Quarterly',
      excerpt: 'A dispatch from the deck.',
      publishedAt: new Date('2026-08-01T00:00:00.000Z'),
      authorName: 'Ada',
    },
  ],
  pastSpeakers: [
    {
      name: 'Ada Lovelace',
      title: 'Analyst',
      company: 'Analytical Engine',
      photo: null,
      eventSlug: null,
      sessionId: null,
    },
  ],
  marqueeItems: [
    {
      name: 'Acme',
      imageUrl: 'https://example.test/acme.png',
      kind: 'company',
    },
    {
      name: 'Globex',
      imageUrl: 'https://example.test/globex.png',
      kind: 'company',
    },
  ],
  attendeeOrganizations: [],
  reelUrl: 'https://reel.public.blob.vercel-storage.com/reel.mp4',
  heroBgImageUrl: 'https://example.test/hero.jpg',
  heroBgVideoUrl: 'https://example.test/hero.mp4',
  heroBgPosterUrl: 'https://example.test/hero-poster.jpg',
  hasHeroBackgroundMedia: true,
  sectionData: Object.freeze(Object.create(null) as Record<string, unknown>),
  plannedSectionTypes: new Set(RENDERABLE_SECTION_TYPES),
  eventsColumnLinks: [
    { href: '/#events', label: 'Helios Calendar' },
    { href: '/#past', label: 'Helios Archive' },
  ],
  legalLinks: [{ href: '/terms', label: 'Helios Terms' }],
};

const minimalCtx: HomeRenderContext = {
  org: null,
  featured: null,
  featuredCaps: {
    registerCtaLabel: 'Register',
    showScheduleCta: false,
    scheduleCtaLabel: 'Schedule',
  },
  campaignPhase: null,
  featuredEventCta: null,
  onFeaturedEventPage: false,
  siteName: 'ConferenceOS',
  tagline: null,
  posts: [],
  pastSpeakers: [],
  marqueeItems: [],
  attendeeOrganizations: [],
  reelUrl: null,
  heroBgImageUrl: null,
  heroBgVideoUrl: null,
  heroBgPosterUrl: null,
  hasHeroBackgroundMedia: false,
  sectionData: Object.freeze(Object.create(null) as Record<string, unknown>),
  plannedSectionTypes: new Set(RENDERABLE_SECTION_TYPES),
  eventsColumnLinks: [],
  legalLinks: [],
};

const ALWAYS_ON: readonly RenderableSectionType[] = [
  'HERO',
  'EVENTS_DIRECTORY',
  'NEWSLETTER',
  'SITE_DIRECTORY',
];

function markup(
  type: RenderableSectionType,
  ctx: HomeRenderContext = fullCtx,
  config: Record<string, unknown> = {},
): string {
  const node = RENDERERS[type](ctx, config);
  if (node == null) return '';
  return renderToStaticMarkup(node);
}

function mk(type: HomepageSectionType, key?: string): ResolvedSection {
  return {
    key: key ?? `default:${type}`,
    type,
    orderIndex: 0,
    config: Object.create(null) as Record<string, unknown>,
    isDefault: true,
  };
}

describe('RENDERERS map is exactly the renderable set', () => {
  it('has the same keys as RENDERABLE_SECTION_TYPES, and RENDERABLE lists each', () => {
    expect(Object.keys(RENDERERS).sort()).toEqual(
      [...RENDERABLE_SECTION_TYPES].sort(),
    );
    expect(RENDERABLE.size).toBe(21);
    for (const type of RENDERABLE_SECTION_TYPES) {
      expect(RENDERABLE.has(type)).toBe(true);
    }
  });
});

describe('each key draws its own block from ctx', () => {
  it('HERO renders siteName/tagline and the HeroBackgroundMedia marker', () => {
    const html = markup('HERO');
    expect(html).toContain('Helios Summit');
    expect(html).toContain('Operators, not spectators');
    expect(html).toContain('data-mock="HeroBackgroundMedia"');
  });

  it('EVENTS_DIRECTORY renders id=events and the EventsDirectory marker', () => {
    const html = markup('EVENTS_DIRECTORY');
    expect(html).toContain('id="events"');
    expect(html).toContain('data-mock="EventsDirectory"');
  });

  it('SIZZLE_REEL renders the poster and reel URLs from ctx', () => {
    const html = markup('SIZZLE_REEL');
    expect(html).toContain('https://reel.public.blob.vercel-storage.com/reel.mp4');
    expect(html).toContain('https://example.test/poster.jpg');
    expect(html).toContain(
      'aria-label="Play sizzle reel"',
    );
    expect(html.match(/Play sizzle reel/g)).toHaveLength(1);
    expect(html).toContain('What It Actually');
    expect(html).toContain('motion-safe:transition-opacity');
    expect(html).toContain('motion-safe:group-hover:opacity-75');
    expect(html).toContain('motion-safe:transition-transform');
    expect(html).toContain('motion-safe:group-hover:scale-105');
    expect(html).not.toContain(' transition group-hover:opacity-75');
    expect(html).not.toContain(' transition group-hover:scale-105');
    expect(html).not.toContain('opacity-0');
    expect(html).not.toContain('<script');
  });

  it('SPONSOR_MARQUEE renders the CompanyMarquee marker with data-count=2', () => {
    const html = markup('SPONSOR_MARQUEE');
    expect(html).toContain('data-mock="CompanyMarquee"');
    expect(html).toContain('data-count="2"');
  });

  it('SPEAKERS renders the PastSpeakers marker with data-count=1', () => {
    const html = markup('SPEAKERS');

    expect(html).toContain('data-mock="PastSpeakers"');
    expect(html).toContain('data-count="1"');
  });

  it('SPEAKERS keeps default and explicit grid markup byte-identical', () => {
    const current = markup('SPEAKERS');

    expect(current).toBe(markup('SPEAKERS', fullCtx, { style: 'grid' }));
    expect(current).toBe(markup('SPEAKERS', fullCtx, { style: 'FLIP' }));
    expect(current).toContain('data-mock="PastSpeakers"');
    expect(current).toContain('data-count="1"');
    expect(current).not.toContain('data-mock="SpeakerFlipGrid"');
  });

  it('SPEAKERS passes every safe legacy grid field and row through unchanged', () => {
    const first = {
      name: ' Ada\n\t\u200b\u0007 Lovelace ',
      title: ' Analyst\n\t\u200b\u0001 ',
      company: ' Analytical\tEngine ',
      blurb: ' Stored\nline\twithout normalization. ',
      photo: '/portraits/ada original.jpg',
      eventSlug: ' archive\nevent ',
      sessionId: ' session\tid ',
    };
    const pastSpeakers = [
      first,
      ...Array.from({ length: 14 }, (_, index) => ({
        name: `Legacy speaker ${index + 2}`,
        title: index % 2 === 0 ? null : `Role ${index + 2}`,
        company: `Company ${index + 2}`,
        blurb: null,
        photo: `https://images.example.test/speaker-${index + 2}.jpg`,
        eventSlug: `event-${index + 2}`,
        sessionId: `session-${index + 2}`,
      })),
    ];
    const ctx = { ...fullCtx, pastSpeakers };
    componentMocks.pastSpeakers.mockClear();

    const defaultGrid = markup('SPEAKERS', ctx);
    const explicitGrid = markup('SPEAKERS', ctx, { style: 'grid' });
    const malformedGrid = markup('SPEAKERS', ctx, { style: 'FLIP' });

    expect(defaultGrid).toBe(explicitGrid);
    expect(defaultGrid).toBe(malformedGrid);
    expect(defaultGrid).toContain('data-count="15"');
    expect(componentMocks.pastSpeakers).toHaveBeenCalledTimes(3);
    for (const [received] of componentMocks.pastSpeakers.mock.calls) {
      expect(received).toBe(pastSpeakers);
      expect(received).toStrictEqual(pastSpeakers);
      expect(received[0]).toBe(first);
    }
  });

  it('SPEAKERS flip style consumes only the existing bounded packet', () => {
    const html = markup(
      'SPEAKERS',
      {
        ...fullCtx,
        pastSpeakers: [
          {
            ...fullCtx.pastSpeakers[0]!,
            blurb: 'Organizer-authored card line.',
          },
        ],
      },
      { style: 'flip' },
    );

    expect(html).toContain('data-mock="SpeakerFlipGrid"');
    expect(html).toContain('data-count="1"');
    expect(html).toContain('data-first-name="Ada Lovelace"');
    expect(html).toContain('data-first-title="Analyst"');
    expect(html).toContain('data-first-blurb="Organizer-authored card line."');
    expect(html).not.toContain('data-mock="PastSpeakers"');
  });

  it('SPEAKERS contains hostile config and flip packet data', () => {
    const hostileConfig = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('private config trap');
        },
      },
    );
    expect(() => markup('SPEAKERS', fullCtx, hostileConfig)).not.toThrow();
    expect(markup('SPEAKERS', fullCtx, hostileConfig)).toBe(
      markup('SPEAKERS'),
    );

    const hostilePacket = new Proxy([], {
      getOwnPropertyDescriptor() {
        throw new Error('private packet trap');
      },
    });
    expect(() =>
      markup('SPEAKERS', { ...fullCtx, pastSpeakers: hostilePacket }),
    ).not.toThrow();
    expect(
      markup('SPEAKERS', { ...fullCtx, pastSpeakers: hostilePacket }),
    ).toBe('');
    expect(() =>
      markup(
        'SPEAKERS',
        { ...fullCtx, pastSpeakers: hostilePacket },
        { style: 'flip' },
      ),
    ).not.toThrow();
    expect(
      markup(
        'SPEAKERS',
        { ...fullCtx, pastSpeakers: hostilePacket },
        { style: 'flip' },
      ),
    ).toBe('');
  });

  it('NEWS renders id=news and the post title from ctx', () => {
    const html = markup('NEWS');
    expect(html).toContain('id="news"');
    expect(html).toContain('Zephyr Quarterly');
    expect(html).toContain('A dispatch from the deck.');
    expect(html).toContain('Aug 1, 2026 · Ada');
    expect(html).toContain('motion-safe:transition');
    expect(html).toContain('motion-safe:hover:-translate-y-0.5');
    expect(html).not.toContain(' transition hover:-translate-y-0.5');
    expect(html.match(/text-white\/50/g)).toHaveLength(2);
    expect(html).not.toContain('text-white/45');
    expect(html).not.toContain('opacity-0');
    expect(html).not.toContain('<script');
  });

  it('NEWSLETTER renders id=subscribe and the NewsletterSignupForm marker', () => {
    const html = markup('NEWSLETTER');
    expect(html).toContain('id="subscribe"');
    expect(html).toContain('data-mock="NewsletterSignupForm"');
  });

  it('CONTACT renders id=contact and the ContactForm marker', () => {
    const html = markup('CONTACT');
    expect(html).toContain('id="contact"');
    expect(html).toContain('data-mock="ContactForm"');
  });

  it('AUDIENCE_BAND renders only its literal sourced config', () => {
    const html = markup('AUDIENCE_BAND', fullCtx, {
      anchor: 'Audience proof',
      tiles: [
        {
          value: 'Test value',
          label: 'Test label',
          source: 'Test source',
        },
      ],
    });

    expect(html).toContain('Audience proof');
    expect(html).toContain('Test value');
    expect(html).toContain('Test label');
    expect(html).toContain('Test source');
  });

  it('COMMITMENT renders its config-only values and sourced stat', () => {
    const html = markup('COMMITMENT', fullCtx, {
      eyebrow: 'Shared purpose',
      title: 'Build it together',
      intro: 'One room, three perspectives.',
      columns: [
        {
          eyebrow: 'Community',
          title: 'Learn together',
          body: 'Complete server-rendered content.',
        },
      ],
      stats: [
        { value: '12', label: 'verified groups', source: 'Public report' },
      ],
      cta: { label: 'Take part', href: '/participate' },
    });

    expect(html).toContain('Shared purpose');
    expect(html).toContain('Learn together');
    expect(html).toContain('12');
    expect(html).toContain('Public report');
    expect(html).toContain('href="/participate"');
  });

  it('SESSION_LIBRARY renders only the exact configured event packet', () => {
    const html = markup(
      'SESSION_LIBRARY',
      {
        ...fullCtx,
        sectionData: {
          sessionLibraries: [
            {
              eventSlug: 'past-event',
              limit: 1,
              groups: [
                {
                  key: 'track-1',
                  name: 'Applied AI',
                  orderIndex: 0,
                  sessions: [
                    {
                      id: 'session-1',
                      title: 'A recorded session',
                      videoId: 'dQw4w9WgXcQ',
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      { eventSlug: 'past-event', limit: 1 },
    );

    expect(html).toContain('Applied AI');
    expect(html).toContain('A recorded session');
    expect(html).not.toMatch(/<iframe|<script|<img/i);
  });

  it('SITE_DIRECTORY renders the landmark and a footer link label from ctx', () => {
    const html = markup('SITE_DIRECTORY');
    expect(html).toContain('aria-label="Site directory"');
    expect(html).toContain('href="/#events"');
    expect(html).toContain('href="/#past"');
    expect(html).toContain('href="#contact"');
    expect(html).toContain('Helios Terms');
  });

  it('SITE_DIRECTORY omits hidden-section anchors but preserves organizer links', () => {
    const html = markup('SITE_DIRECTORY', {
      ...fullCtx,
      plannedSectionTypes: new Set(['SITE_DIRECTORY']),
      eventsColumnLinks: [
        { href: '/#events', label: 'Configured upcoming' },
        { href: '/#past', label: 'Configured archive' },
        { href: '/speakers', label: 'Configured speakers' },
      ],
    });

    expect(html).not.toContain('href="/#events"');
    expect(html).not.toContain('href="/#past"');
    expect(html).not.toContain('href="#contact"');
    expect(html).toContain('href="/speakers"');
    expect(html).toContain('Configured speakers');
    expect(html).toContain('Helios Terms');
  });

  it('SITE_DIRECTORY renders one preferred mark, then logo, then text fallback', () => {
    const mark = markup('SITE_DIRECTORY', {
      ...fullCtx,
      org: {
        ...fullOrg,
        markSvgUrl: '/brand/vector-mark.svg',
        logoUrl: '/brand/legacy-logo.png',
      },
    });
    expect(mark).toContain('<img src="/brand/vector-mark.svg" alt="Helios Summit"');
    expect(mark).not.toContain('<img src="/brand/legacy-logo.png"');
    expect(mark.match(/<img /g)).toHaveLength(1);

    const logo = markup('SITE_DIRECTORY', {
      ...fullCtx,
      org: {
        ...fullOrg,
        markSvgUrl: '  ',
        logoUrl: '/brand/legacy-logo.png',
      },
    });
    expect(logo).toContain('<img src="/brand/legacy-logo.png" alt="Helios Summit"');
    expect(logo.match(/<img /g)).toHaveLength(1);

    const text = markup('SITE_DIRECTORY', {
      ...fullCtx,
      org: { ...fullOrg, markSvgUrl: null, logoUrl: '  ' },
    });
    expect(text).not.toContain('<img ');
    expect(text).toContain('>Helios Summit</p>');
  });
});

describe('HERO campaign CTA parity', () => {
  const featuredCtx: HomeRenderContext = {
    ...fullCtx,
    featured: {
      eventType: 'CONFERENCE',
      name: 'Helios Summit 2027',
      description: 'A conference for operators.',
      startDate: new Date('2027-05-01T00:00:00.000Z'),
      endDate: new Date('2027-05-02T00:00:00.000Z'),
      slug: 'helios-2027',
      scheduleStatus: 'PUBLISHED',
      venue: null,
    },
    // What `/` passes: the fallback button goes to the featured event's page.
    featuredEventCta: { href: '/events/helios-2027', external: false },
  };

  it('keeps the existing hero destinations when no phase resolves', () => {
    const html = markup('HERO', featuredCtx);

    expect(html).toContain('href="/events/helios-2027"');
    expect(html).toContain('>Get tickets</a>');
    expect(html).toContain('href="/events/helios-2027/schedule"');
    expect(html).toContain('>View schedule</a>');
  });

  it('renders attendee organizations below the featured event hero only on that event page', () => {
    const attendeeOrganizations = [
      { name: 'IBM', imageUrl: 'https://example.test/ibm.svg', kind: 'company' as const },
      {
        name: 'Fidelity Investments',
        imageUrl: 'https://example.test/fidelity.svg',
        kind: 'company' as const,
      },
    ];
    const eventPageHtml = markup('HERO', {
      ...featuredCtx,
      onFeaturedEventPage: true,
      attendeeOrganizations,
    });
    const heroEnd = eventPageHtml.indexOf('</section>');
    const marquee = eventPageHtml.indexOf('data-testid="attendee-orgs-marquee"');

    expect(marquee).toBeGreaterThan(heroEnd);
    expect(eventPageHtml).toContain('aria-label="Organizations at Helios Summit 2027"');
    expect(eventPageHtml).toContain('Organizations at Helios Summit 2027');
    expect(eventPageHtml).toContain('data-mock="CompanyMarquee" data-count="2"');

    const rootHtml = markup('HERO', { ...featuredCtx, attendeeOrganizations });
    expect(rootHtml).not.toContain('data-testid="attendee-orgs-marquee"');
  });

  // #1973: on the featured event's own page the fallback button must never be
  // a self-link; the page passes its registration destination or null. The
  // countdown's event link is a separate element, so assertions read the
  // button's own anchor rather than the whole markup.
  const registerButton = (html: string) =>
    /<a\b([^>]*)>Get tickets(?:<[^>]*>)*<\/a>/.exec(html)?.[1] ?? null;

  it('sends the fallback button to registration when composed on the event page', () => {
    const html = markup('HERO', {
      ...featuredCtx,
      featuredEventCta: { href: '/events/helios-2027/register', external: false },
    });
    const button = registerButton(html);

    expect(button).toContain('href="/events/helios-2027/register"');
    expect(button).not.toContain('target="_blank"');
    expect(html).toContain('href="/events/helios-2027/schedule"');
  });

  it('renders an external registration destination as a new-tab link', () => {
    const html = markup('HERO', {
      ...featuredCtx,
      featuredEventCta: { href: 'https://tickets.example.test/helios', external: true },
    });
    const button = registerButton(html);

    expect(button).toContain('href="https://tickets.example.test/helios"');
    expect(button).toContain('target="_blank"');
    expect(button).toContain('rel="noopener noreferrer"');
  });

  it('omits the fallback button when the event has nothing to register for', () => {
    const html = markup('HERO', { ...featuredCtx, featuredEventCta: null });

    expect(registerButton(html)).toBeNull();
    // The schedule link is gated separately and survives.
    expect(html).toContain('href="/events/helios-2027/schedule"');
    expect(html).toContain('>View schedule</a>');
  });

  it("renders the countdown title as text on the featured event's own page", () => {
    expect(markup('HERO', featuredCtx)).toContain(
      'data-event-href="/events/helios-2027"',
    );
    const html = markup('HERO', { ...featuredCtx, onFeaturedEventPage: true });
    expect(html).toContain('data-mock="CountdownTimer"');
    expect(html).not.toContain('data-event-href');
  });

  it("replaces the owner's pre-sale save-the-date button with the inline block", () => {
    const html = markup('HERO', {
      ...featuredCtx,
      featuredEventCta: {
        href: '/events/helios-2027/save-the-date',
        external: false,
        label: 'Get the announcements',
      },
    });
    expect(html).toContain('data-hero-save-the-date');
    expect(html).toContain('>Save the date<');
    expect(html).not.toContain('>Get the announcements<');
    expect(registerButton(html)).toBeNull();
  });

  it('the root shape still targets the event page (regression guard for the guard)', () => {
    expect(registerButton(markup('HERO', featuredCtx))).toContain(
      'href="/events/helios-2027"',
    );
  });

  it('keeps the event-status pulse static unless motion is safe', () => {
    const html = markup('HERO', featuredCtx);

    expect(html).toContain('motion-safe:animate-pulse');
    expect(html).not.toMatch(/(?:^|\s)animate-pulse(?:\s|$)/);
    expect(html).toContain('Conference');
    expect(html).not.toContain('<script');
  });

  it('renders the resolved primary and secondary links in complete SSR markup', () => {
    const html = markup('HERO', {
      ...featuredCtx,
      campaignPhase: Object.freeze({
        key: 'tickets',
        label: 'Tickets available',
        startsAt: '2026-09-15T12:00:00.000Z',
        primaryCta: Object.freeze({
          text: 'Get your pass',
          href: 'https://tickets.example.test/helios',
          external: true,
        }),
        secondaryCta: Object.freeze({
          text: 'Join updates',
          href: '#subscribe',
          external: false,
        }),
        showKeys: Object.freeze([]),
        hideKeys: Object.freeze([]),
      }),
    });

    expect(html).toContain('href="https://tickets.example.test/helios"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Get your pass');
    expect(html).toContain('href="#subscribe"');
    expect(html).toContain('Join updates');
    expect(html).not.toContain('>Get tickets</a>');
  });
});

describe('HERO starfield only when nothing covers it', () => {
  const noMedia: HomeRenderContext = {
    ...fullCtx,
    heroBgImageUrl: null,
    heroBgVideoUrl: null,
    heroBgPosterUrl: null,
    hasHeroBackgroundMedia: false,
  };
  const slides = {
    slides: [{ imageUrl: '/uploads/arrival.webp', alt: 'Attendees arriving' }],
  };

  it('marks the section as the page hero', () => {
    expect(markup('HERO', noMedia)).toContain('data-page-hero');
  });

  it('mounts the starfield when the hero has no still media', () => {
    expect(markup('HERO', noMedia)).toContain('data-mock="SpaceHeroBg"');
  });

  it('skips the covered starfield under photo slides', () => {
    expect(markup('HERO', noMedia, slides)).not.toContain('data-mock="SpaceHeroBg"');
  });

  it('skips it under a background image or poster', () => {
    expect(
      markup('HERO', { ...noMedia, heroBgImageUrl: 'https://example.test/hero.jpg', hasHeroBackgroundMedia: true }),
    ).not.toContain('data-mock="SpaceHeroBg"');
    expect(
      markup('HERO', { ...noMedia, heroBgPosterUrl: 'https://example.test/poster.jpg', hasHeroBackgroundMedia: true }),
    ).not.toContain('data-mock="SpaceHeroBg"');
  });

  it('keeps it behind a video-only hero, even when slides are configured', () => {
    expect(
      markup('HERO', { ...noMedia, heroBgVideoUrl: 'https://example.test/hero.mp4', hasHeroBackgroundMedia: true }, slides),
    ).toContain('data-mock="SpaceHeroBg"');
  });
});

describe('HERO photo slide precedence', () => {
  const configuredSlides = {
    slides: [
      {
        imageUrl: '/uploads/arrival.webp',
        alt: 'Attendees arriving at the conference',
      },
      {
        imageUrl: 'images.example.test/keynote.jpg',
        alt: 'A keynote speaker on stage',
      },
    ],
  };

  it('keeps the current single-media markup byte-identical when slides are empty', () => {
    expect(markup('HERO', fullCtx, { slides: [] })).toBe(
      markup('HERO', fullCtx),
    );
  });

  it('uses valid configured slides when no background video is configured', () => {
    const html = markup(
      'HERO',
      { ...fullCtx, heroBgVideoUrl: null },
      configuredSlides,
    );

    expect(html).toContain('data-mock="HeroPhotoSlides"');
    expect(html).toContain('data-slide-count="2"');
    expect(html).toContain('data-first-image="/uploads/arrival.webp"');
    expect(html).toContain(
      'data-first-alt="Attendees arriving at the conference"',
    );
    expect(html).not.toContain('data-mock="HeroBackgroundMedia"');
  });

  it('renders configured slides without requiring legacy single-media fields', () => {
    const html = markup('HERO', minimalCtx, configuredSlides);

    expect(html).toContain('data-mock="HeroPhotoSlides"');
    expect(html).not.toContain('data-mock="HeroBackgroundMedia"');
  });

  it('keeps video precedence and ignores configured slides', () => {
    const html = markup('HERO', fullCtx, configuredSlides);

    expect(html).toContain('data-mock="HeroBackgroundMedia"');
    expect(html).toContain(
      'data-video-url="https://example.test/hero.mp4"',
    );
    expect(html).not.toContain('data-mock="HeroPhotoSlides"');
  });

  it('falls back to current single-media behavior for malformed slides', () => {
    const html = markup('HERO', fullCtx, {
      slides: [{ imageUrl: 'javascript:alert(1)', alt: 'Unsafe' }],
    });

    expect(html).toContain('data-mock="HeroBackgroundMedia"');
    expect(html).not.toContain('data-mock="HeroPhotoSlides"');
  });
});

describe('guards hide the five optional blocks', () => {
  it('SIZZLE_REEL is null when reelUrl is null', () => {
    expect(
      RENDERERS.SIZZLE_REEL({ ...fullCtx, reelUrl: null }, {}),
    ).toBeNull();
  });

  it('SPONSOR_MARQUEE is null when marqueeItems is empty', () => {
    expect(
      RENDERERS.SPONSOR_MARQUEE({ ...fullCtx, marqueeItems: [] }, {}),
    ).toBeNull();
  });

  it('SPEAKERS is null when pastSpeakers is empty', () => {
    expect(
      RENDERERS.SPEAKERS({ ...fullCtx, pastSpeakers: [] }, {}),
    ).toBeNull();
  });

  it('NEWS is null when posts is empty', () => {
    expect(RENDERERS.NEWS({ ...fullCtx, posts: [] }, {})).toBeNull();
  });

  it('CONTACT is null when contactEmail is null', () => {
    expect(
      RENDERERS.CONTACT(
        { ...fullCtx, org: { ...fullOrg, contactEmail: null } },
        {},
      ),
    ).toBeNull();
  });

  it('the four always-on blocks render with fullCtx and with minimal ctx', () => {
    for (const type of ALWAYS_ON) {
      expect(RENDERERS[type](fullCtx, {})).not.toBeNull();
      expect(markup(type, fullCtx).length).toBeGreaterThan(0);
      expect(RENDERERS[type](minimalCtx, {})).not.toBeNull();
      expect(markup(type, minimalCtx).length).toBeGreaterThan(0);
    }
  });
});

describe('ordering is honoured through planHomepage + renderHomepage', () => {
  it('NEWS appears before HERO when the plan is NEWS then HERO', () => {
    const html = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        ...renderHomepage(
          planHomepage([mk('NEWS'), mk('HERO')], RENDERABLE),
          RENDERERS,
          fullCtx,
        ),
      ),
    );
    const newsIdx = html.indexOf('id="news"');
    const heroIdx = html.indexOf('Helios Summit');
    expect(newsIdx).toBeGreaterThanOrEqual(0);
    expect(heroIdx).toBeGreaterThanOrEqual(0);
    expect(newsIdx).toBeLessThan(heroIdx);
  });
});
