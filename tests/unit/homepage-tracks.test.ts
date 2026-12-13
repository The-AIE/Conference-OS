/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publishedScheduleWhere } from '@/lib/schedule-visibility';
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({
  prisma: {
    track: {
      findMany: vi.fn(),
    },
  },
}));

import {
  loadTracksData,
  parseTracksConfig,
  renderTracks,
  type HomepageTrack,
} from '@/components/homepage/tracks';
import { TRACK_ICON_TOKENS } from '@/components/homepage/track-icon-tokens';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { prisma } from '@/lib/db';
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
} from '@/lib/homepage-section-data';

const DEFAULTS = {
  eyebrow: 'Conference day · Tuesday 20 April',
  title: 'Ten tracks, so you never have to sit through the wrong one.',
  intro:
    'Twenty-five minute talks on a thirty-minute grid. More speakers, tighter talks, and a track for the job you actually do.',
  outroEyebrow: 'Whoever you are',
  outroTitle: 'Ten tracks, so nobody has to sit at the kids’ table.',
  outroBody:
    'A CFO, a state legislator, an NC State senior and a veteran retraining for a new career are in the same building on purpose. That only works if each of them can find a room where the level is right — technical depth for the people who want it, plain language for the people who need it, and no one made to feel tested. If you leave without the thing you came for, we got it wrong.',
} as const;

/** What the parser returns for defaults: the approved copy plus the list shown. */
const PARSED_DEFAULTS = { ...DEFAULTS, trackList: 'show' } as const;

const ICON_TOKENS = [
  'enterprise',
  'users',
  'builders',
  'engineers',
  'executives',
  'governance',
  'sovereignty',
  'demo-theater',
  'vector-memory',
  'small-business',
  'deep-thoughts',
  'workshop',
] as const;

const FIND_MANY = vi.mocked(prisma.track.findMany);

function track(
  overrides: Partial<HomepageTrack> = {},
): HomepageTrack {
  return {
    id: 'track-1',
    name: 'AI for operators',
    icon: 'enterprise',
    orderIndex: 0,
    marketingDescription: 'Practical systems for enterprise teams.',
    ...overrides,
  };
}

function context(tracks: unknown): HomeRenderContext {
  return {
    sectionData: { tracks },
  } as unknown as HomeRenderContext;
}

function markup(
  tracks: unknown = [track()],
  config: Record<string, unknown> = {},
): string {
  const node = renderTracks(context(tracks), config);
  return node == null ? '' : renderToStaticMarkup(node);
}

function cardMarkup(html: string, name: string): string {
  const nameIndex = html.indexOf(name);
  expect(nameIndex).toBeGreaterThanOrEqual(0);
  const start = html.lastIndexOf('<li', nameIndex);
  const end = html.indexOf('</li>', nameIndex);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(nameIndex);
  return html.slice(start, end + 5);
}

describe('parseTracksConfig', () => {
  it('returns the exact approved presentation for empty config', () => {
    expect(parseTracksConfig({})).toEqual(PARSED_DEFAULTS);

    const html = markup();
    for (const copy of Object.values(DEFAULTS)) {
      expect(html).toContain(copy);
    }
  });

  it('accepts non-empty overrides and drops unknown keys', () => {
    const parsed = parseTracksConfig({
      eyebrow: 'Choose your room',
      title: 'A track for every role',
      intro: 'Start with the job you need to do.',
      outroEyebrow: 'All together',
      outroTitle: 'Depth without gatekeeping',
      outroBody: 'Every attendee can find the right level.',
      ignored: 'not returned',
    });

    expect(parsed).toEqual({
      eyebrow: 'Choose your room',
      title: 'A track for every role',
      intro: 'Start with the job you need to do.',
      outroEyebrow: 'All together',
      outroTitle: 'Depth without gatekeeping',
      outroBody: 'Every attendee can find the right level.',
      trackList: 'show',
    });
    const html = markup([track()], { ...parsed });
    expect(html).toContain('A track for every role');
    expect(html).toContain('Every attendee can find the right level.');
    expect(html).not.toContain(DEFAULTS.title);
  });

  it('uses null only as the intro/outro omission sentinel and defaults wrong types', () => {
    expect(
      parseTracksConfig({
        eyebrow: null,
        title: null,
        intro: null,
        outroEyebrow: null,
        outroTitle: null,
        outroBody: null,
      }),
    ).toEqual({
      eyebrow: DEFAULTS.eyebrow,
      title: DEFAULTS.title,
      intro: null,
      outroEyebrow: null,
      outroTitle: null,
      outroBody: null,
      trackList: 'show',
    });

    expect(
      parseTracksConfig({
        eyebrow: 1,
        title: false,
        intro: [],
        outroEyebrow: {},
        outroTitle: '',
        outroBody: '   ',
      }),
    ).toEqual(PARSED_DEFAULTS);
  });

  it('never throws and fails closed to fresh defaults for malformed accessors', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('private config detail');
        },
      },
    );

    expect(() => parseTracksConfig(hostile)).not.toThrow();
    const first = parseTracksConfig(hostile);
    const second = parseTracksConfig(hostile);
    expect(first).toEqual(PARSED_DEFAULTS);
    expect(second).toEqual(PARSED_DEFAULTS);
    expect(first).not.toBe(second);
  });
});

describe('loadTracksData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries only the featured event in deterministic order with minimal public fields', async () => {
    const rows = [
      track({ id: 'track-b', name: 'Builders', orderIndex: 1 }),
      track({ id: 'track-a', name: 'Enterprise', orderIndex: 0 }),
    ];
    FIND_MANY.mockResolvedValue(rows as never);

    await expect(
      loadTracksData({
        orgId: 'must-not-scope-or-widen-the-query',
        featuredEventId: 'featured-event',
      }),
    ).resolves.toEqual({ tracks: rows });
    expect(FIND_MANY).toHaveBeenCalledTimes(1);
    expect(FIND_MANY).toHaveBeenCalledWith({
      where: { eventId: 'featured-event', event: { AND: [publicEventListingWhere(), publishedScheduleWhere] }, listed: true },
      take: undefined,
      orderBy: [
        { orderIndex: 'asc' },
        { name: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        name: true,
        icon: true,
        orderIndex: true,
        marketingDescription: true,
      },
    });
  });

  it('keeps unlisted rows such as keynotes out of the public track list (#1983)', async () => {
    const rows = [
      { ...track({ id: 'keynote', name: 'Closing Keynote', orderIndex: 0 }), listed: false },
      { ...track({ id: 'builders', name: 'Builders', orderIndex: 1 }), listed: true },
      { ...track({ id: 'ignition', name: 'Ignition Talks', orderIndex: 2 }), listed: false },
    ].map((row) => ({ ...row, eventId: 'featured-event', event: { visibility: 'PUBLIC', status: 'PUBLISHED', scheduleStatus: 'PUBLISHED' } }));
    function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
      return Object.entries(where).every(([key, value]) => {
        if (key === 'AND') return (value as Record<string, unknown>[]).every((v) => matches(row, v));
        if (key === 'OR') return (value as Record<string, unknown>[]).some((v) => matches(row, v));
        if (value && typeof value === 'object') {
          if ('in' in value) return (value.in as unknown[]).includes(row[key]);
          return matches(row[key] as Record<string, unknown>, value as Record<string, unknown>);
        }
        return row[key] === value;
      });
    }
    type Row = (typeof rows)[number];
    FIND_MANY.mockImplementation((async ({
      where,
      select,
    }: {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    }) =>
      rows
        .filter((row) =>
          matches(row, where),
        )
        .map((row) =>
          Object.fromEntries(
            Object.keys(select).map((key) => [key, row[key as keyof Row]]),
          ),
        )) as never);

    const data = await loadTracksData({
      orgId: 'org-1',
      featuredEventId: 'featured-event',
    });
    expect(data.tracks?.map((row) => row.name)).toEqual(['Builders']);
    const html = markup(data.tracks);
    expect(html).toContain('Builders');
    expect(html).not.toContain('Closing Keynote');
    expect(html).not.toContain('Ignition Talks');
  });

  it('does not query without a featured event', async () => {
    await expect(
      loadTracksData({ orgId: 'org-1', featuredEventId: null }),
    ).resolves.toEqual({ tracks: [] });
    expect(FIND_MANY).not.toHaveBeenCalled();
  });

  it('is registered and lets the section-data aggregator isolate a rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    FIND_MANY.mockRejectedValue(new Error('private database detail'));

    expect(Object.keys(SECTION_DATA_LOADERS)).toContain('TRACKS');
    expect(SECTION_DATA_LOADERS.TRACKS).toBe(loadTracksData);
    const result = await loadHomepageSectionData(
      [{ type: 'TRACKS' }],
      { orgId: 'org-1', featuredEventId: 'featured-event' },
    );

    expect(Object.keys(result)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain('TRACKS');
    expect(line).not.toContain('private database detail');
    warn.mockRestore();
  });
});

describe('renderTracks', () => {
  it('renders a labelled SSR-only semantic list with exact approved copy', () => {
    const html = markup([
      track({ id: 'track-1', name: 'Enterprise AI' }),
      track({
        id: 'track-2',
        name: 'Builders',
        marketingDescription: 'Build useful systems.',
      }),
    ]);

    expect(html).toMatch(/<section[^>]+aria-labelledby="([^"]+)"/);
    const labelledBy = html.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(html).toContain(`<h2 id="${labelledBy}"`);
    expect(html).toContain('<ul');
    expect((html.match(/<li\b/g) ?? [])).toHaveLength(2);
    for (const copy of Object.values(DEFAULTS)) {
      expect(html).toContain(copy);
    }
    expect(html).toContain('Enterprise AI');
    expect(html).toContain('Build useful systems.');
  });

  it('never falls back to operational description when marketing copy is null or blank', () => {
    const rows = [
      {
        ...track({
          id: 'track-null',
          name: 'Name only one',
          marketingDescription: null,
        }),
        description: 'Operational description must stay private',
      },
      {
        ...track({
          id: 'track-blank',
          name: 'Name only two',
          marketingDescription: '   ',
        }),
        description: 'Second operational description must stay private',
      },
    ];
    const html = markup(rows);

    expect(html).toContain('Name only one');
    expect(html).toContain('Name only two');
    expect(html).not.toContain('Operational description must stay private');
    expect(html).not.toContain('Second operational description must stay private');
  });

  it('renders a lightbulb for deep-thoughts and a wrench for workshop (#1983)', () => {
    const html = markup([
      track({ id: 'deep', name: 'Deep Thoughts', icon: 'deep-thoughts' }),
      track({ id: 'shop', name: 'Workshops', icon: 'workshop' }),
    ]);

    expect(cardMarkup(html, 'Deep Thoughts')).toContain('lucide-lightbulb');
    expect(cardMarkup(html, 'Workshops')).toContain('lucide-wrench');
  });

  it('maps exactly the twelve approved icon tokens and omits unknown or blank icons', () => {
    expect([...ICON_TOKENS]).toEqual([...TRACK_ICON_TOKENS]);
    const approved = ICON_TOKENS.map((icon, index) =>
      track({
        id: `approved-${index}`,
        name: `Approved ${index}`,
        icon,
        orderIndex: index,
      }),
    );
    const unknown = [
      track({ id: 'unknown', name: 'Unknown icon', icon: 'untrusted-icon' }),
      track({ id: 'blank', name: 'Blank icon', icon: '   ' }),
      track({ id: 'absent', name: 'Absent icon', icon: null }),
    ];
    const html = markup([...approved, ...unknown]);

    expect((html.match(/<svg\b/g) ?? [])).toHaveLength(ICON_TOKENS.length);
    expect((html.match(/aria-hidden="true"/g) ?? [])).toHaveLength(
      ICON_TOKENS.length,
    );
    expect(cardMarkup(html, 'Unknown icon')).not.toContain('<svg');
    expect(cardMarkup(html, 'Blank icon')).not.toContain('<svg');
    expect(cardMarkup(html, 'Absent icon')).not.toContain('<svg');
    expect(html).not.toContain('untrusted-icon');
  });

  it('omits intro and each outro field only for explicit null', () => {
    const html = markup([track()], {
      intro: null,
      outroEyebrow: null,
      outroTitle: null,
      outroBody: null,
    });

    expect(html).toContain(DEFAULTS.eyebrow);
    expect(html).toContain(DEFAULTS.title);
    expect(html).not.toContain(DEFAULTS.intro);
    expect(html).not.toContain(DEFAULTS.outroEyebrow);
    expect(html).not.toContain(DEFAULTS.outroTitle);
    expect(html).not.toContain(DEFAULTS.outroBody);
  });

  it('returns null for absent, empty, malformed, or zero-usable track rows', () => {
    expect(renderTracks(context(undefined), {})).toBeNull();
    expect(renderTracks(context([]), {})).toBeNull();
    expect(renderTracks(context('not-an-array'), {})).toBeNull();
    expect(
      renderTracks(
        context([
          track({ id: '', name: 'Missing id' }),
          track({ id: 'blank-name', name: '   ' }),
          { id: 'missing-order', name: 'Missing order' },
        ]),
        {},
      ),
    ).toBeNull();
  });

  it('keeps icon tokens inside a closed static, no-JS presentation boundary', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/tracks.tsx'),
      'utf8',
    );

    for (const token of ICON_TOKENS) {
      expect(source).toContain(token);
    }
    expect(source).toContain('aria-hidden="true"');
    expect(source).toContain('bg-space-900');
    expect(source).toContain('py-24 sm:py-32');
    expect(source).toContain('text-balance');
    expect(source).toContain('text-4xl');
    expect(source).toContain('sm:text-6xl');
    expect(source).toContain('rounded-[18px]');
    expect(source).toContain('bg-white/[0.04]');
    expect(source).toContain('max-w-prose');

    expect(source).not.toMatch(/['"]use client['"]/);
    expect(source).not.toMatch(/framer-motion|\bmotion\b|animate-|transition/);
    expect(source).not.toMatch(/font-(?:bold|semibold)/);
    expect(source).not.toMatch(/\bborder(?:-|\b)/);
    expect(source).not.toMatch(/<style|\bstyle=/);
    expect(source).not.toMatch(/dangerouslySetInnerHTML|\bimport\s*\(/);
    expect(source).not.toMatch(/className=\{[^}]*icon/i);
    expect(source).not.toMatch(/\bdescription\s*:\s*true/);
  });
});

describe('Track.listed storage (#1983)', () => {
  it('adds one documented, additive NOT NULL DEFAULT true column', () => {
    const schema = readFileSync(
      join(process.cwd(), 'prisma/schema.prisma'),
      'utf8',
    );
    const migration = readFileSync(
      join(
        process.cwd(),
        'prisma/migrations/20260912120000_track_listed_1983/migration.sql',
      ),
      'utf8',
    );

    const model = schema.match(/model Track \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(model).toMatch(
      /\/\/\/[^\n]*public track list visibility[\s\S]*?\n\s*listed\s+Boolean\s+@default\(true\)/,
    );
    const sql = migration
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
      .trim();
    expect(sql).toBe(
      'ALTER TABLE "Track" ADD COLUMN "listed" BOOLEAN NOT NULL DEFAULT true;',
    );
  });
});

describe('TRACKS trackList flag', () => {
  it('treats only the exact string hide as hide', () => {
    expect(parseTracksConfig({ trackList: 'hide' }).trackList).toBe('hide');
    for (const value of ['HIDE', ' hide', 'show', true, null, 0, undefined]) {
      expect(parseTracksConfig({ trackList: value }).trackList).toBe('show');
    }
  });

  it('hide keeps the section copy and omits the track list, with or without tracks', () => {
    const withTracks = markup([track()], { trackList: 'hide' });
    expect(withTracks).toContain(DEFAULTS.title);
    expect(withTracks).toContain(DEFAULTS.outroTitle);
    expect(withTracks).not.toContain('<ul');
    expect(withTracks).not.toContain('AI for operators');

    const withoutTracks = markup([], { trackList: 'hide' });
    expect(withoutTracks).toContain(DEFAULTS.title);
    expect(withoutTracks).not.toContain('<ul');
  });

  it('show still renders nothing when there are no tracks', () => {
    expect(markup([], {})).toBe('');
    expect(markup([], { trackList: 'show' })).toBe('');
  });
});
