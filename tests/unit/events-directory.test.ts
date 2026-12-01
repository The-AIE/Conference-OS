/** @vitest-environment jsdom */


/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
  fetchDisplayMeetupEvents: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findMany: mocks.eventFindMany } },
}));

vi.mock('@/lib/meetup', () => ({
  fetchDisplayMeetupEvents: mocks.fetchDisplayMeetupEvents,
  MEETUP_GROUP_URL: 'https://www.meetup.com/example/',
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: ComponentProps<'a'>) =>
    createElement('a', { href, ...props }, children),
}));

import { EventsDirectory } from '@/components/events-directory';

type DirectoryEvent = {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  status: 'PUBLISHED' | 'COMPLETED';
  startDate: Date;
  endDate: Date;
  eventType: 'CONFERENCE' | 'VIRTUAL';
  bannerUrl?: string | null;
  websiteUrl: string;
  venue: null;
  _count: { registrations: number; sessions: number; tracks: number };
  sessions: Array<{
    id: string;
    recordingUrl: string | null;
    speakerName?: string | null;
    virtualSession: { recordingUrl: string | null; youtubeVideoId?: string | null } | null;
  }>;
};

function cardByHref(markup: string, href: string): HTMLAnchorElement {
  const root = document.createElement('div');
  root.innerHTML = markup;
  const card = root.querySelector(`a[href="${href}"]`);
  expect(card, `expected a card with href=${href}`).toBeInstanceOf(
    HTMLAnchorElement
  );
  return card as HTMLAnchorElement;
}

/** #2037: name comes from visible contents, not aria-label / aria-labelledby. */
function expectNameFromVisibleText(
  card: HTMLAnchorElement,
  expected: { name: string; cta: string; typeChip?: string }
): void {
  expect(card.hasAttribute('aria-label')).toBe(false);
  expect(card.hasAttribute('aria-labelledby')).toBe(false);
  const text = card.textContent ?? '';
  expect(text).toContain(expected.name);
  expect(text).toContain(expected.cta);
  if (expected.typeChip) expect(text).toContain(expected.typeChip);
  const nameIndex = text.indexOf(expected.name);
  const ctaIndex = text.lastIndexOf(expected.cta);
  expect(nameIndex).toBeGreaterThanOrEqual(0);
  expect(ctaIndex).toBeGreaterThan(nameIndex);
}

async function renderDirectory(event: DirectoryEvent): Promise<string> {
  mocks.eventFindMany.mockResolvedValue([event]);
  return renderToStaticMarkup(await EventsDirectory());
}

describe('EventsDirectory EventCard pre-platform classifier (#1948)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchDisplayMeetupEvents.mockResolvedValue([]);
  });

  it('keeps an upcoming native event in-app even with zero counts and a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-upcoming-zero-zero-url',
      slug: 'upcoming-zero-zero-url',
      name: 'Upcoming Zero Zero Conference',
      status: 'PUBLISHED',
      startDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/upcoming',
      venue: null,
      _count: { registrations: 0, sessions: 0, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/upcoming-zero-zero-url');

    expect(card.hasAttribute('target')).toBe(false);
    expectNameFromVisibleText(card, {
      name: 'Upcoming Zero Zero Conference',
      cta: 'Register',
      typeChip: 'Conference',
    });
    expect(card.innerHTML).not.toContain('https://example.test/upcoming');
  });

  it('still externalizes a published-but-past zero-count event with a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-past-zero-zero-url',
      slug: 'past-zero-zero-url',
      name: 'Past Zero Zero Conference',
      status: 'PUBLISHED',
      startDate: new Date('2020-01-01T00:00:00.000Z'),
      endDate: new Date('2020-01-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/past',
      venue: null,
      _count: { registrations: 0, sessions: 0, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, 'https://example.test/past');

    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    expectNameFromVisibleText(card, {
      name: 'Past Zero Zero Conference',
      cta: 'View Recap',
      typeChip: 'Conference',
    });
  });

  it('keeps an upcoming event with real sessions native (no mutation of the upcoming conjunct can uniquely turn this red)', async () => {
    const event: DirectoryEvent = {
      id: 'evt-upcoming-with-sessions',
      slug: 'upcoming-with-sessions',
      name: 'Upcoming With Sessions Conference',
      status: 'PUBLISHED',
      startDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/upcoming-sessions',
      venue: null,
      _count: { registrations: 0, sessions: 2, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/upcoming-with-sessions');

    expect(card.hasAttribute('target')).toBe(false);
    expectNameFromVisibleText(card, {
      name: 'Upcoming With Sessions Conference',
      cta: 'Register',
      typeChip: 'Conference',
    });
  });

  it('does not externalize a past event that has native sessions even with a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-past-with-sessions',
      slug: 'past-with-sessions',
      name: 'Past With Sessions Conference',
      status: 'COMPLETED',
      startDate: new Date('2020-06-01T00:00:00.000Z'),
      endDate: new Date('2020-06-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/legacy-but-native',
      venue: null,
      _count: { registrations: 0, sessions: 2, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/past-with-sessions');

    expectNameFromVisibleText(card, {
      name: 'Past With Sessions Conference',
      cta: 'View Event',
      typeChip: 'Conference',
    });
    expect(card.getAttribute('href')).toBe('/events/past-with-sessions');
    expect(card.getAttribute('href')).not.toBe(
      'https://example.test/legacy-but-native'
    );
  });
});

describe('EventsDirectory EventCard accessible names (#2037)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchDisplayMeetupEvents.mockResolvedValue([]);
  });

  it('keeps an upcoming Register CTA, event name, and type chip in the link contents', async () => {
    const event: DirectoryEvent = {
      id: 'evt-upcoming-named',
      slug: 'upcoming-named',
      name: 'Triangle AI Summit',
      description: 'A conference for operators and builders.',
      status: 'PUBLISHED',
      startDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 9 * 24 * 60 * 60 * 1000),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/upcoming-named',
      venue: null,
      _count: { registrations: 12, sessions: 4, tracks: 2 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/upcoming-named');

    expectNameFromVisibleText(card, {
      name: 'Triangle AI Summit',
      cta: 'Register',
      typeChip: 'Conference',
    });
    expect(card.textContent).toContain('A conference for operators and builders.');
    expect(card.textContent).toContain('Online');
    expect(card.hasAttribute('target')).toBe(false);
  });

  it('keeps a past View Event CTA in the link contents', async () => {
    const event: DirectoryEvent = {
      id: 'evt-past-named',
      slug: 'past-named',
      name: 'Past Native Conference',
      status: 'COMPLETED',
      startDate: new Date('2020-06-01T00:00:00.000Z'),
      endDate: new Date('2020-06-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/past-named',
      venue: null,
      _count: { registrations: 4, sessions: 2, tracks: 1 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/past-named');

    expectNameFromVisibleText(card, {
      name: 'Past Native Conference',
      cta: 'View Event',
      typeChip: 'Conference',
    });
    expect(card.getAttribute('href')).toBe('/events/past-named');
  });

  it('deep-links a recap card with replays and keeps Watch replays discoverable', async () => {
    const event: DirectoryEvent = {
      id: 'evt-recap-replays',
      slug: 'recap-replays',
      name: 'Replay Conference',
      status: 'COMPLETED',
      startDate: new Date('2025-04-01T00:00:00.000Z'),
      endDate: new Date('2025-04-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/recap-replays',
      venue: null,
      _count: { registrations: 20, sessions: 3, tracks: 1 },
      sessions: [
        {
          id: 'sess-replay-1',
          recordingUrl: 'https://example.test/recording.mp4',
          virtualSession: { recordingUrl: null },
        },
      ],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/recap-replays/recap');

    expectNameFromVisibleText(card, {
      name: 'Replay Conference',
      cta: 'Watch replays',
      typeChip: 'Conference',
    });
    expect(card.hasAttribute('target')).toBe(false);
    expect(card.getAttribute('href')).toBe('/events/recap-replays/recap');
  });

  it('keeps an external pre-platform import on websiteUrl with target=_blank', async () => {
    const event: DirectoryEvent = {
      id: 'evt-import-named',
      slug: 'import-named',
      name: 'Imported Recap Conference',
      status: 'COMPLETED',
      startDate: new Date('2019-01-01T00:00:00.000Z'),
      endDate: new Date('2019-01-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/imported',
      venue: null,
      _count: { registrations: 0, sessions: 0, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, 'https://example.test/imported');

    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    expectNameFromVisibleText(card, {
      name: 'Imported Recap Conference',
      cta: 'View Recap',
      typeChip: 'Conference',
    });
  });
});

describe('EventsDirectory recording-backed virtual events (meetup recordings)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchDisplayMeetupEvents.mockResolvedValue([]);
  });

  const recordingEvent: DirectoryEvent = {
    id: 'evt-recording',
    slug: 'example-conf-workshop-2026-09-15',
    name: 'Example Conf Workshop',
    status: 'COMPLETED',
    startDate: new Date('2026-09-15T16:00:00.000Z'),
    endDate: new Date('2026-09-15T17:14:00.000Z'),
    eventType: 'VIRTUAL',
    bannerUrl: 'https://i.ytimg.com/vi/exconfvid01/hqdefault.jpg',
    websiteUrl: 'https://example.org/events/example-workshop',
    venue: null,
    _count: { registrations: 0, sessions: 1, tracks: 0 },
    sessions: [
      {
        id: 'ses-1',
        recordingUrl: 'https://www.youtube.com/watch?v=exconfvid01',
        speakerName: 'Avery Quinn',
        virtualSession: {
          recordingUrl: 'https://www.youtube.com/watch?v=exconfvid01',
          youtubeVideoId: 'exconfvid01',
        },
      },
    ],
  };

  it('links the archive card to the recording page with a Watch CTA and the YouTube thumbnail', async () => {
    const markup = await renderDirectory(recordingEvent);
    const card = cardByHref(markup, `/events/${recordingEvent.slug}`);

    expect(card.hasAttribute('target')).toBe(false);
    expectNameFromVisibleText(card, {
      name: recordingEvent.name,
      cta: 'Watch recording',
      typeChip: 'Virtual',
    });
    const text = card.textContent ?? '';
    expect(text).toContain('Recording');
    expect(text).toContain('Avery Quinn');
    expect(text).toContain('Online');
    expect(text).toContain('Sep 15, 2026');
    expect(text).not.toContain('Sep 15, 2026 – Sep 15, 2026');
    expect(text).not.toContain('Watch replays');
    expect(text).not.toMatch(/registered/i);
    expect(card.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.ytimg.com/vi/exconfvid01/hqdefault.jpg'
    );
    expect(markup).toContain('id="past"');
  });

  it('falls back to the YouTube thumbnail when an organizer cleared the banner', async () => {
    const markup = await renderDirectory({ ...recordingEvent, bannerUrl: null });
    const card = cardByHref(markup, `/events/${recordingEvent.slug}`);
    expect(card.querySelector('img')?.getAttribute('src')).toBe(
      'https://i.ytimg.com/vi/exconfvid01/hqdefault.jpg'
    );
  });

  it('classifies a session that carries only a YouTube id (no recording URLs) as a recording', async () => {
    const markup = await renderDirectory({
      ...recordingEvent,
      sessions: [
        {
          id: 'ses-id-only',
          recordingUrl: null,
          speakerName: null,
          virtualSession: { recordingUrl: null, youtubeVideoId: 'exconfvid01' },
        },
      ],
    });
    const card = cardByHref(markup, `/events/${recordingEvent.slug}`);
    expect(card.textContent).toContain('Watch recording');

    // The query itself must let an id-only session through.
    const where = mocks.eventFindMany.mock.calls.at(-1)?.[0]?.include?.sessions?.where;
    expect(where?.OR).toContainEqual({
      virtualSession: { is: { youtubeVideoId: { not: null } } },
    });
  });

  it('keeps a multi-session conference with replays on the /recap path', async () => {
    const markup = await renderDirectory({
      ...recordingEvent,
      slug: 'big-conf',
      name: 'Big Conference',
      eventType: 'CONFERENCE',
      _count: { registrations: 10, sessions: 30, tracks: 3 },
    });
    const card = cardByHref(markup, '/events/big-conf/recap');
    expect(card.textContent).toContain('Watch replays');
  });
});

describe('separate upcoming and past directories (#2167)', () => {
  const now = new Date('2026-10-05T16:00:00Z');
  const event = (slug: string, start: string, end: string, status: 'PUBLISHED' | 'COMPLETED' = 'PUBLISHED'): DirectoryEvent => ({
    id: slug, slug, name: slug, startDate: new Date(start), endDate: new Date(end), status,
    eventType: 'CONFERENCE', websiteUrl: '', venue: null,
    _count: { registrations: 1, sessions: 0, tracks: 0 }, sessions: [],
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    mocks.fetchDisplayMeetupEvents.mockResolvedValue([]);
    mocks.eventFindMany.mockResolvedValue([
      event('later-event', '2027-05-01', '2027-05-03'),
      event('ended-event', '2026-10-01', '2026-10-05T15:59:59Z'),
      event('running-event', '2026-10-04', '2026-10-06'),
      event('at-end-event', '2026-10-05', '2026-10-05T16:00:00Z'),
      event('completed-future-event', '2027-04-01', '2027-04-02', 'COMPLETED'),
    ]);
  });
  afterEach(() => vi.useRealTimers());

  it('shows only published events that have not ended, soonest first', async () => {
    const html = renderToStaticMarkup(await EventsDirectory({ mode: 'upcoming' }));
    expect(html).toContain('running-event');
    expect(html).toContain('at-end-event');
    expect(html).toContain('later-event');
    expect(html.indexOf('running-event')).toBeLessThan(html.indexOf('at-end-event'));
    expect(html.indexOf('at-end-event')).toBeLessThan(html.indexOf('later-event'));
    expect(html).not.toContain('ended-event');
    expect(html).not.toContain('completed-future-event');
    expect(html).not.toContain('Archive');
  });

  it('archives ended and completed events without loading upcoming meetups', async () => {
    const html = renderToStaticMarkup(await EventsDirectory({ mode: 'past' }));
    expect(html).toContain('ended-event');
    expect(html).toContain('completed-future-event');
    expect(html.indexOf('completed-future-event')).toBeLessThan(html.indexOf('ended-event'));
    expect(html).not.toContain('running-event');
    expect(html).not.toContain('at-end-event');
    expect(html).not.toContain('later-event');
    expect(html).not.toContain('Upcoming events');
    expect(mocks.fetchDisplayMeetupEvents).not.toHaveBeenCalled();
  });

  it.each(['all', 'upcoming', 'past'] as const)('filters fixture rows before rendering the %s directory (#528)', async (mode) => {
    const fixtures = [
      ['draft-public', 'DRAFT', 'PUBLIC', null],
      ['published-private', 'PUBLISHED', 'PRIVATE', null],
      ['published-password', 'PUBLISHED', 'PRIVATE', 'fixture-password-hash'],
      ['published-public', 'PUBLISHED', 'PUBLIC', null],
      ['completed-private', 'COMPLETED', 'PRIVATE', null],
      ['completed-public', 'COMPLETED', 'PUBLIC', null],
      ['published-legacy', 'PUBLISHED', null, null],
    ].flatMap(([slug, status, visibility, accessPasswordHash]) => ['ended', 'future'].map((time) => ({
      ...event(`${slug}-${time}`, '2026-01-01', time === 'ended' ? '2026-01-02' : '2027-01-01'),
      status, visibility, accessPasswordHash,
    })));
    function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
      return Object.entries(where).every(([key, value]) => {
        if (key === 'AND' || key === 'OR') {
          const results = (value as Record<string, unknown>[]).map((part) => matches(row, part));
          return key === 'AND' ? results.every(Boolean) : results.some(Boolean);
        }
        if (value && typeof value === 'object') {
          const filter = value as Record<string, unknown>;
          if ('in' in filter) return (filter.in as unknown[]).includes(row[key]);
          if ('gte' in filter) return (row[key] as Date) >= (filter.gte as Date);
          if ('lt' in filter) return (row[key] as Date) < (filter.lt as Date);
          throw new Error(`Unsupported fixture predicate: ${key}`);
        }
        return row[key] === value;
      });
    }
    const returned: string[] = [];
    mocks.eventFindMany.mockImplementation(async ({ where }) => {
      const rows = fixtures.filter((row) => matches(row, where));
      returned.push(...rows.map((row) => row.slug));
      return rows;
    });
    const html = renderToStaticMarkup(await EventsDirectory({ mode }));
    const expected = mode === 'upcoming'
      ? ['published-public-future', 'published-legacy-future']
      : ['published-public-ended', 'completed-public-ended', 'completed-public-future', 'published-legacy-ended',
        ...(mode === 'all' ? ['published-public-future', 'published-legacy-future'] : [])];
    expect(returned.sort()).toEqual(expected.sort());
    const root = document.createElement('div');
    root.innerHTML = html;
    expect(Array.from(root.querySelectorAll('a[href^="/events/"]')).map((a) => a.getAttribute('href')).sort())
      .toEqual(expected.map((slug) => `/events/${slug}`).sort());
  });

  it.each(['upcoming', 'past'] as const)('has an honest empty state for %s', async (mode) => {
    mocks.eventFindMany.mockResolvedValue([]);
    const html = renderToStaticMarkup(await EventsDirectory({ mode }));
    expect(html).toContain(mode === 'upcoming' ? 'No upcoming events published' : 'No past events published');
    expect(html).not.toContain('/events/undefined');
  });
});
