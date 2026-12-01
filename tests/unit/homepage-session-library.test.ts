/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeRenderContext } from '@/components/homepage-renderers';

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: {
      findMany: vi.fn(),
    },
    event: {
      findMany: vi.fn(),
    },
    session: {
      findMany: vi.fn(),
    },
  },
}));

import {
  MAX_SESSION_LIBRARY_LIMIT,
  loadSessionLibraryData,
  normalizeYoutubeRecording,
  parseSessionLibraryConfig,
  prepareSessionLibrary,
  renderSessionLibrary,
  type SessionLibraryCandidate,
  type SessionLibraryData,
} from '@/components/homepage/session-library';
import { YouTubeClickToLoad } from '@/components/homepage/youtube-click-to-load';
import { prisma } from '@/lib/db';
import { buildContentSecurityPolicy } from '@/lib/security-headers';
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
  type SectionData,
  type SectionDataLoaderArgs,
} from '@/lib/homepage-section-data';

const FIND_MANY = vi.mocked(prisma.session.findMany);
const FIND_ORGANIZATIONS = vi.mocked(prisma.organization.findMany);
const FIND_EVENTS = vi.mocked(prisma.event.findMany);
const NOW = new Date('2027-01-01T00:00:00.000Z');
const LOADER_ARGS: SectionDataLoaderArgs = {
  orgId: 'org-1',
  featuredEventId: 'future-event-not-used',
};
const CONFIG = Object.freeze({ eventSlug: 'past-event', limit: 1 });

function candidate(
  overrides: Partial<SessionLibraryCandidate> = {},
): SessionLibraryCandidate {
  return {
    id: 'session-1',
    title: 'A useful recorded session',
    slug: 'useful-recorded-session',
    startTime: new Date('2026-04-20T14:00:00.000Z'),
    isPublished: true,
    sessionType: 'TALK',
    recordingUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    track: {
      id: 'track-1',
      name: 'Applied AI',
      orderIndex: 0,
    },
    ...overrides,
  };
}

function mockPortableEventResolution(
  eventSlug = 'past-event',
  eventId = 'internal-event-id',
): void {
  FIND_ORGANIZATIONS.mockResolvedValue([{ id: 'org-1' }] as never);
  FIND_EVENTS.mockResolvedValue([{ id: eventId, slug: eventSlug }] as never);
}

function libraryFixture(
  count: number,
  overrides: Partial<SessionLibraryCandidate> = {},
  idPrefix = 'session',
): SessionLibraryCandidate[] {
  return Array.from({ length: count }, (_, index) =>
    candidate({
      id: `${idPrefix}-${String(index + 1).padStart(3, '0')}`,
      title: `Recorded session ${index + 1}`,
      slug: `${idPrefix}-${String(index + 1).padStart(3, '0')}`,
      ...overrides,
    }),
  );
}

function mockFindManyHonoringTake(
  fixture: readonly SessionLibraryCandidate[],
): void {
  FIND_MANY.mockImplementation((args) =>
    Promise.resolve(
      fixture.slice(0, args?.take ?? fixture.length),
    ) as never,
  );
}

function rendererContext(sectionData: Readonly<SectionData>): HomeRenderContext {
  return { sectionData } as HomeRenderContext;
}

describe('SESSION_LIBRARY config and YouTube normalization', () => {
  it('requires an explicit normalized eventSlug and integer limit with no tenant defaults', () => {
    expect(
      parseSessionLibraryConfig({ eventSlug: ' PAST-Event ', limit: 57 }),
    ).toEqual({ eventSlug: 'past-event', limit: 57 });
    expect(
      parseSessionLibraryConfig({
        eventSlug: 'e'.repeat(200),
        limit: MAX_SESSION_LIBRARY_LIMIT,
        ignored: 'not returned',
      }),
    ).toEqual({
      eventSlug: 'e'.repeat(200),
      limit: MAX_SESSION_LIBRARY_LIMIT,
    });

    for (const input of [
      null,
      {},
      { eventId: 'internal-event-id', limit: 1 },
      { eventSlug: '', limit: 1 },
      { eventSlug: 'event slug with spaces', limit: 1 },
      { eventSlug: '../event', limit: 1 },
      { eventSlug: 'e'.repeat(201), limit: 1 },
      { eventSlug: 'event-1' },
      { eventSlug: 'event-1', limit: 0 },
      { eventSlug: 'event-1', limit: MAX_SESSION_LIBRARY_LIMIT + 1 },
      { eventSlug: 'event-1', limit: 1.5 },
      { eventSlug: 'event-1', limit: '57' },
    ]) {
      expect(parseSessionLibraryConfig(input)).toBeNull();
    }
  });

  it('requires own data properties and fails closed for hostile config access', () => {
    const inherited = Object.create({
      eventSlug: 'inherited-event',
      limit: 1,
    }) as Record<string, unknown>;
    const getter = vi.fn(() => 'getter-event');
    const accessorConfig = { limit: 1 } as Record<string, unknown>;
    Object.defineProperty(accessorConfig, 'eventSlug', {
      enumerable: true,
      get: getter,
    });
    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('private config detail');
        },
      },
    );

    for (const candidate of [inherited, accessorConfig, hostile]) {
      expect(() => parseSessionLibraryConfig(candidate)).not.toThrow();
      expect(parseSessionLibraryConfig(candidate)).toBeNull();
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it.each([
    ['dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    [' https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=example', 'dQw4w9WgXcQ'],
    ['https://youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('normalizes an allowlisted YouTube URL or bare ID: %s', (input, videoId) => {
    expect(normalizeYoutubeRecording(input)).toEqual({
      videoId,
      watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    });
  });

  it.each([
    null,
    '',
    '   ',
    'https://youtube.com/',
    'http://youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ',
    'https://user:pass@youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com:444/watch?v=dQw4w9WgXcQ',
    'https://vimeo.com/123456789',
    'javascript:alert(1)',
    'not-an-eleven-character-id',
    `https://youtube.com/watch?v=dQw4w9WgXcQ&x=${'a'.repeat(2_048)}`,
  ])('rejects blank, hostile, non-HTTPS, or non-YouTube input: %s', (input) => {
    expect(normalizeYoutubeRecording(input)).toBeNull();
  });
});

describe('SESSION_LIBRARY data preparation and loading', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('filters before limiting, then deterministically orders and groups by track', () => {
    const rows: unknown[] = [
      candidate({
        id: 'later-track',
        title: 'Later track',
        slug: 'later-track',
        track: { id: 'track-z', name: 'Leadership', orderIndex: 2 },
      }),
      candidate({
        id: 'same-time-z',
        title: 'Same time Z',
        slug: 'z-session',
        track: { id: 'track-a', name: 'Builders', orderIndex: 1 },
      }),
      candidate({
        id: 'same-time-a',
        title: 'Same time A',
        slug: 'a-session',
        track: { id: 'track-a', name: 'Builders', orderIndex: 1 },
      }),
      candidate({
        id: 'earliest',
        title: 'Earlier session',
        slug: null,
        startTime: new Date('2026-04-20T13:00:00.000Z'),
        recordingUrl: 'dQw4w9WgXcQ',
        track: { id: 'track-a', name: 'Builders', orderIndex: 1 },
      }),
      candidate({ id: 'workshop', sessionType: 'WORKSHOP' }),
      candidate({ id: 'draft', isPublished: false }),
      candidate({ id: 'blank-url', recordingUrl: '   ' }),
      candidate({ id: 'hostile-url', recordingUrl: 'https://evil.test/watch' }),
      candidate({ id: 'blank-title', title: '   ' }),
    ];

    const result = prepareSessionLibrary(rows, 3);

    expect(result.map((group) => group.name)).toEqual(['Builders']);
    expect(result[0]?.sessions.map((session) => session.id)).toEqual([
      'earliest',
      'same-time-a',
      'same-time-z',
    ]);
    expect(result.flatMap((group) => group.sessions)).toHaveLength(3);

    const withLaterTrack = prepareSessionLibrary(rows, 4);
    expect(withLaterTrack.map((group) => group.name)).toEqual([
      'Builders',
      'Leadership',
    ]);
    expect(withLaterTrack.flatMap((group) => group.sessions)).toHaveLength(4);
  });

  it('places valid untracked rows in a deterministic final group and skips hostile rows', () => {
    const hostile = new Proxy(candidate(), {
      get(_target, property) {
        if (property === 'recordingUrl') throw new Error('private row detail');
        return Reflect.get(_target, property);
      },
    });
    const groups = prepareSessionLibrary(
      [
        candidate({ id: 'untracked', title: 'No track', track: null }),
        hostile,
        candidate({ id: 'tracked', title: 'Tracked' }),
      ],
      3,
    );

    expect(groups.map((group) => group.name)).toEqual([
      'Applied AI',
      'Other sessions',
    ]);
    expect(groups.flatMap((group) => group.sessions).map(({ id }) => id)).toEqual([
      'tracked',
      'untracked',
    ]);
  });

  it('queries only the explicit public past event and applies the limit after URL eligibility', async () => {
    mockPortableEventResolution();
    FIND_MANY.mockResolvedValue([
      candidate({ id: 'invalid-first', recordingUrl: 'https://evil.test/video' }),
      candidate({ id: 'valid-second', title: 'Valid recording' }),
    ] as never);

    const result = await loadSessionLibraryData(LOADER_ARGS, [CONFIG]);

    expect(result.sessionLibraries).toEqual([
      {
        eventSlug: 'past-event',
        limit: 1,
        groups: [
          expect.objectContaining({
            name: 'Applied AI',
            sessions: [expect.objectContaining({ id: 'valid-second' })],
          }),
        ],
      },
    ]);
    expect(FIND_ORGANIZATIONS).toHaveBeenCalledTimes(1);
    expect(FIND_ORGANIZATIONS).toHaveBeenCalledWith({
      select: { id: true },
      take: 2,
    });
    expect(FIND_EVENTS).toHaveBeenCalledTimes(1);
    expect(FIND_EVENTS).toHaveBeenCalledWith({
      where: { AND: [publicEventListingWhere(), { slug: 'past-event' }] },
      select: { id: true, slug: true },
      take: 2,
    });
    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(FIND_MANY).toHaveBeenCalledWith({
      where: {
        eventId: 'internal-event-id',
        isPublished: true,
        sessionType: { not: 'WORKSHOP' },
        recordingUrl: { not: null },
        event: {
          endDate: { lt: NOW },
          status: { in: ['PUBLISHED', 'COMPLETED'] },
          AND: [
            { OR: [{ scheduleStatus: null }, { scheduleStatus: 'PUBLISHED' }] },
            publicEventListingWhere(),
          ],
        },
      },
      select: {
        id: true,
        title: true,
        slug: true,
        startTime: true,
        isPublished: true,
        sessionType: true,
        recordingUrl: true,
        track: { select: { id: true, name: true, orderIndex: true } },
      },
      orderBy: [
        { track: { orderIndex: 'asc' } },
        { track: { name: 'asc' } },
        { trackId: 'asc' },
        { startTime: 'asc' },
        { slug: 'asc' },
        { id: 'asc' },
      ],
      take: MAX_SESSION_LIBRARY_LIMIT,
    });
    expect(JSON.stringify(result)).not.toContain('internal-event-id');
    expect(JSON.stringify(result)).not.toContain('eventId');
  });

  it('bounds the session read to MAX_SESSION_LIBRARY_LIMIT and prepares the visible packet from that ceiling', async () => {
    mockPortableEventResolution();
    const fixture = libraryFixture(150);
    mockFindManyHonoringTake(fixture);

    const result = await loadSessionLibraryData(LOADER_ARGS, [
      { eventSlug: 'past-event', limit: MAX_SESSION_LIBRARY_LIMIT },
    ]);

    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(FIND_MANY.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ take: MAX_SESSION_LIBRARY_LIMIT }),
    );
    expect(result.sessionLibraries).toEqual([
      {
        eventSlug: 'past-event',
        limit: MAX_SESSION_LIBRARY_LIMIT,
        groups: prepareSessionLibrary(
          fixture.slice(0, MAX_SESSION_LIBRARY_LIMIT),
          MAX_SESSION_LIBRARY_LIMIT,
        ),
      },
    ]);
  });

  it('fetches one ceiling-bounded set per slug so a smaller limit first does not truncate a later larger request', async () => {
    mockPortableEventResolution();
    const fixture = libraryFixture(20);
    mockFindManyHonoringTake(fixture);

    const result = await loadSessionLibraryData(LOADER_ARGS, [
      { eventSlug: 'past-event', limit: 3 },
      { eventSlug: 'past-event', limit: 12 },
    ]);

    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(FIND_MANY.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ take: MAX_SESSION_LIBRARY_LIMIT }),
    );
    const boundedRows = fixture.slice(0, MAX_SESSION_LIBRARY_LIMIT);
    expect(result.sessionLibraries).toEqual([
      {
        eventSlug: 'past-event',
        limit: 3,
        groups: prepareSessionLibrary(boundedRows, 3),
      },
      {
        eventSlug: 'past-event',
        limit: 12,
        groups: prepareSessionLibrary(boundedRows, 12),
      },
    ]);
  });

  it('documents the accepted under-fill trade-off when >100 ineligible rows precede eligible ones in DB order', async () => {
    mockPortableEventResolution();
    const limit = 5;
    const ineligiblePrefix = MAX_SESSION_LIBRARY_LIMIT + 1;
    const fixture = [
      ...libraryFixture(
        ineligiblePrefix,
        { recordingUrl: 'https://vimeo.com/123456789' },
        'ineligible',
      ),
      ...libraryFixture(limit, {}, 'eligible'),
    ];
    mockFindManyHonoringTake(fixture);

    const result = await loadSessionLibraryData(LOADER_ARGS, [
      { eventSlug: 'past-event', limit },
    ]);

    const boundedCards =
      result.sessionLibraries?.[0]?.groups.flatMap(
        (group) => group.sessions,
      ) ?? [];
    const unboundedCards = prepareSessionLibrary(fixture, limit).flatMap(
      (group) => group.sessions,
    );

    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(FIND_MANY.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ take: MAX_SESSION_LIBRARY_LIMIT }),
    );
    expect(unboundedCards).toHaveLength(limit);
    expect(boundedCards.length).toBeLessThan(limit);
    expect(boundedCards.length).toBeLessThan(unboundedCards.length);
    expect(result.sessionLibraries?.[0]?.groups).toEqual(
      prepareSessionLibrary(
        fixture.slice(0, MAX_SESSION_LIBRARY_LIMIT),
        limit,
      ),
    );
  });

  it.each([
    ['no config', LOADER_ARGS, []],
    ['missing slug', LOADER_ARGS, [{ limit: 1 }]],
    ['legacy internal id', LOADER_ARGS, [{ eventId: 'past-event', limit: 1 }]],
    ['unsafe slug', LOADER_ARGS, [{ eventSlug: '../past-event', limit: 1 }]],
    [
      'missing organization id',
      { orgId: null, featuredEventId: 'unused' },
      [CONFIG],
    ],
  ])('does not query for %s', async (_name, args, configs) => {
    await expect(loadSessionLibraryData(args, configs)).resolves.toEqual({
      sessionLibraries: [],
    });
    expect(FIND_ORGANIZATIONS).not.toHaveBeenCalled();
    expect(FIND_EVENTS).not.toHaveBeenCalled();
    expect(FIND_MANY).not.toHaveBeenCalled();
  });

  it.each([
    ['zero organizations', []],
    ['wrong organization', [{ id: 'another-org' }]],
    ['ambiguous organizations', [{ id: 'org-1' }, { id: 'another-org' }]],
  ])('fails closed for %s without resolving an event', async (_name, rows) => {
    FIND_ORGANIZATIONS.mockResolvedValue(rows as never);

    await expect(
      loadSessionLibraryData(LOADER_ARGS, [CONFIG]),
    ).resolves.toEqual({
      sessionLibraries: [],
    });
    expect(FIND_EVENTS).not.toHaveBeenCalled();
    expect(FIND_MANY).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown slug', []],
    [
      'ambiguous slug',
      [
        { id: 'event-one', slug: 'past-event' },
        { id: 'event-two', slug: 'past-event' },
      ],
    ],
    ['mismatched slug', [{ id: 'event-one', slug: 'another-event' }]],
    ['unsafe id', [{ id: 'unsafe event id', slug: 'past-event' }]],
  ])('fails closed for an %s match', async (_name, rows) => {
    FIND_ORGANIZATIONS.mockResolvedValue([{ id: 'org-1' }] as never);
    FIND_EVENTS.mockResolvedValue(rows as never);

    await expect(
      loadSessionLibraryData(LOADER_ARGS, [CONFIG]),
    ).resolves.toEqual({
      sessionLibraries: [],
    });
    expect(FIND_EVENTS).toHaveBeenCalledWith({
      where: { AND: [publicEventListingWhere(), { slug: 'past-event' }] },
      select: { id: true, slug: true },
      take: 2,
    });
    expect(FIND_MANY).not.toHaveBeenCalled();
  });

  it('deduplicates an unknown portable slug across independent limits', async () => {
    FIND_ORGANIZATIONS.mockResolvedValue([{ id: 'org-1' }] as never);
    FIND_EVENTS.mockResolvedValue([]);

    await expect(
      loadSessionLibraryData(LOADER_ARGS, [
        { eventSlug: 'missing-event', limit: 1 },
        { eventSlug: 'missing-event', limit: 2 },
      ]),
    ).resolves.toEqual({ sessionLibraries: [] });
    expect(FIND_ORGANIZATIONS).toHaveBeenCalledTimes(1);
    expect(FIND_EVENTS).toHaveBeenCalledTimes(1);
    expect(FIND_MANY).not.toHaveBeenCalled();
  });

  it('deduplicates equivalent slug resolution and session reads while retaining limit order', async () => {
    mockPortableEventResolution();
    FIND_MANY.mockResolvedValue([candidate()] as never);

    const sectionData = await loadHomepageSectionData(
      [
        {
          type: 'SESSION_LIBRARY',
          config: { eventSlug: ' PAST-Event ', limit: 2 },
        },
        {
          type: 'SESSION_LIBRARY',
          config: { eventSlug: 'past-event', limit: 1 },
        },
        {
          type: 'SESSION_LIBRARY',
          config: { eventSlug: 'past-event', limit: 2 },
        },
      ],
      LOADER_ARGS,
    );

    expect(SECTION_DATA_LOADERS.SESSION_LIBRARY).toBe(loadSessionLibraryData);
    expect(FIND_ORGANIZATIONS).toHaveBeenCalledTimes(1);
    expect(FIND_EVENTS).toHaveBeenCalledTimes(1);
    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(
      sectionData.sessionLibraries?.map(({ eventSlug, limit }) => ({
        eventSlug,
        limit,
      })),
    ).toEqual([
      { eventSlug: 'past-event', limit: 2 },
      { eventSlug: 'past-event', limit: 1 },
    ]);
  });

  it.each(['P2021', 'P2022'])(
    'degrades a missing storage error %s to no slice with one sanitized log',
    async (code) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      FIND_ORGANIZATIONS.mockResolvedValue([{ id: 'org-1' }] as never);
      FIND_EVENTS.mockRejectedValue(
        Object.assign(new Error('private database detail'), { code }),
      );

      await expect(
        loadSessionLibraryData(LOADER_ARGS, [CONFIG]),
      ).resolves.toEqual({});

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toContain(code);
      expect(line).not.toContain('private database detail');
      warn.mockRestore();
    },
  );

  it('rethrows an unexpected query failure for sanitized aggregator isolation', async () => {
    mockPortableEventResolution();
    FIND_MANY.mockRejectedValue(new Error('private database detail'));

    await expect(
      loadSessionLibraryData(LOADER_ARGS, [CONFIG]),
    ).rejects.toThrow('private database detail');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await loadHomepageSectionData(
      [{ type: 'SESSION_LIBRARY', config: CONFIG }, { type: 'HERO' }],
      LOADER_ARGS,
      {
        SESSION_LIBRARY: loadSessionLibraryData,
        HERO: async () => ({ healthy: true }),
      },
    );
    expect(result).toEqual({ healthy: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('SESSION_LIBRARY');
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(
      'private database detail',
    );
    warn.mockRestore();
  });
});

describe('SESSION_LIBRARY SSR and click-to-load behavior', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('returns null for empty data and SSRs labelled groups, titles, and safe links', () => {
    expect(renderSessionLibrary(rendererContext({}), CONFIG)).toBeNull();

    const groups = prepareSessionLibrary(
      [candidate({ title: 'Title <script>alert(1)</script>' })],
      1,
    );
    const packet: readonly SessionLibraryData[] = Object.freeze([
      Object.freeze({ eventSlug: 'past-event', limit: 1, groups }),
    ]);
    const html = renderToStaticMarkup(
      renderSessionLibrary(
        rendererContext({ sessionLibraries: packet }),
        CONFIG,
      ),
    );
    const headingId = html.match(/<h2[^>]+id="([^"]+)"/)?.[1];

    expect(headingId).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${headingId}"`);
    expect(html).toContain('Applied AI');
    expect(html).toContain('Title &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain(
      'href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"',
    );
    expect(html).toContain('data-session-poster="true"');
    expect(html).not.toMatch(/<iframe|<script|<img/i);
    expect(html).not.toContain('i.ytimg.com');
    expect(html).not.toContain('evil.test');
  });

  it('matches only portable normalized slugs and fails closed for legacy ids or hostile data', () => {
    const groups = prepareSessionLibrary([candidate()], 1);
    const wrongEvent = Object.freeze([
      Object.freeze({ eventSlug: 'other-event', limit: 1, groups }),
    ]);
    const legacyIdPacket = Object.freeze([
      Object.freeze({ eventId: 'past-event', limit: 1, groups }),
    ]);
    const portablePacket = Object.freeze([
      Object.freeze({ eventSlug: 'past-event', limit: 1, groups }),
    ]);
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('private packet detail');
        },
      },
    );

    expect(renderSessionLibrary(rendererContext({}), {})).toBeNull();
    expect(
      renderSessionLibrary(
        rendererContext({ sessionLibraries: wrongEvent }),
        CONFIG,
      ),
    ).toBeNull();
    expect(
      renderSessionLibrary(
        rendererContext({
          sessionLibraries:
            legacyIdPacket as unknown as readonly SessionLibraryData[],
        }),
        CONFIG,
      ),
    ).toBeNull();
    expect(
      renderToStaticMarkup(
        renderSessionLibrary(
          rendererContext({ sessionLibraries: portablePacket }),
          { eventSlug: ' PAST-Event ', limit: 1 },
        ),
      ),
    ).toContain('Applied AI');
    expect(() =>
      renderSessionLibrary(
        rendererContext({ sessionLibraries: hostile as never }),
        CONFIG,
      ),
    ).not.toThrow();
    expect(
      renderSessionLibrary(
        rendererContext({ sessionLibraries: hostile as never }),
        CONFIG,
      ),
    ).toBeNull();
  });

  it('creates the privacy-enhanced iframe only after explicit button activation', async () => {
    await act(async () => {
      root.render(
        createElement(YouTubeClickToLoad, {
          videoId: 'dQw4w9WgXcQ',
          title: 'A useful recorded session',
        }),
      );
    });

    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    const button = container.querySelector<HTMLButtonElement>('button');
    expect(button?.getAttribute('aria-label')).toBe(
      'Play recording: A useful recorded session',
    );
    const fallbackLink = container.querySelector('a');
    expect(fallbackLink?.textContent).toBe('Watch on YouTube');
    expect(fallbackLink?.getAttribute('aria-label')).toBe(
      'Watch on YouTube: A useful recorded session (opens in a new tab)',
    );
    expect(fallbackLink?.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(fallbackLink?.getAttribute('target')).toBe('_blank');
    expect(fallbackLink?.getAttribute('rel')?.split(' ').sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);

    await act(async () => button?.click());

    const iframe = container.querySelector<HTMLIFrameElement>('iframe');
    expect(iframe?.src).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0',
    );
    expect(iframe?.title).toBe('A useful recorded session recording');
    const iframeOrigin = new URL(iframe!.src).origin;
    const frameSources = buildContentSecurityPolicy({ nonce: 'sessionNonce' })
      .split(';')
      .find((entry) => entry.trim().startsWith('frame-src'))
      ?.trim()
      .split(/\s+/)
      .slice(1);
    expect(iframeOrigin).toBe('https://www.youtube-nocookie.com');
    expect(frameSources).toContain(iframeOrigin);
    expect(container.querySelector('button')).toBeNull();
  });

  it('renders distinct session IDs sharing one video ID as distinct cards', () => {
    const groups = prepareSessionLibrary(
      [
        candidate({ id: 'session-one', title: 'First source session' }),
        candidate({ id: 'session-two', title: 'Second source session' }),
      ],
      2,
    );
    const packet: readonly SessionLibraryData[] = Object.freeze([
      Object.freeze({ eventSlug: 'past-event', limit: 2, groups }),
    ]);
    const html = renderToStaticMarkup(
      renderSessionLibrary(
        rendererContext({ sessionLibraries: packet }),
        { eventSlug: 'past-event', limit: 2 },
      ),
    );

    expect(html.match(/<article\b/g)).toHaveLength(2);
    expect(html).toContain('First source session');
    expect(html).toContain('Second source session');
  });

  it('refuses a malformed video id at the client boundary', () => {
    const html = renderToStaticMarkup(
      createElement(YouTubeClickToLoad, {
        videoId: 'not-a-video-id',
        title: 'Unsafe recording',
      }),
    );

    expect(html).toBe('');
  });

  it('keeps tenant/event copy out of the new generic source files', () => {
    const source = [
      'src/components/homepage/session-library.tsx',
      'src/components/homepage/youtube-click-to-load.tsx',
    ]
      .map((path) => readFileSync(join(process.cwd(), path), 'utf8'))
      .join('\n');

    expect(source).not.toMatch(/all things ai|ata 2026|57 recorded/i);
    expect(source).not.toMatch(/highlightVideoUrl|next\/script|i\.ytimg\.com/i);
    expect(source).not.toMatch(/font-(?:bold|semibold)|style=|<style/i);
    expect(source).not.toMatch(/hover:/i);

    const playerSource = readFileSync(
      join(
        process.cwd(),
        'src/components/homepage/youtube-click-to-load.tsx',
      ),
      'utf8',
    );
    expect(playerSource).not.toMatch(/@prisma|@\/lib\/db|server-only/i);
  });
});
