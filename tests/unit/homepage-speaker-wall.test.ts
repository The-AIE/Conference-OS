/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
  sessionFindMany: vi.fn(),
  organizationFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
    session: { findMany: mocks.sessionFindMany },
    organization: { findUnique: mocks.organizationFindUnique },
  },
}));

import type { HomeRenderContext } from '@/components/homepage-renderers';
import { isUsableSpeakerPhoto } from '@/components/past-speakers';
import { SpeakerWall } from '@/components/homepage/speaker-wall';
import { loadSpeakersData, renderSpeakers } from '@/components/homepage/speakers';
import {
  buildSpeakerWallTiles,
  parseSpeakersConfig,
  speakerWallLoadLimit,
  speakerWallTilesFor,
  type SpeakerWallSourceRow,
} from '@/lib/homepage-speakers';
import { loadSpeakerWallSessions } from '@/lib/public-preview-queries';

type SessionArgs = {
  take: number;
  where: { eventId: { in: string[] }; speakerName: { in?: string[] } };
};

function row(
  name: string,
  overrides: Partial<SpeakerWallSourceRow> = {},
): SpeakerWallSourceRow {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    id: `s-${slug}`,
    title: `${name} talk`,
    speakerName: name,
    speakerCompany: `${name} Co`,
    speakerPhoto: `https://images.example.test/${slug}.jpg`,
    event: { slug: 'example-conf-2026', scheduleStatus: 'PUBLISHED' },
    ...overrides,
  };
}

const CURATED = ['Zoe Zed', 'Carol Draft'];
const YEARS = [
  {
    year: 2026,
    rows: [
      row('Alpha One'),
      row('Bravo Two'),
      row('Zoe Zed'),
      row(' alpha  one', { id: 's-dup' }),
      row('No Photo', { speakerPhoto: null }),
      row('Plain Http', { speakerPhoto: 'http://images.example.test/p.jpg' }),
    ],
  },
  {
    year: 2025,
    rows: [
      row('Carol Draft', { event: { slug: 'example-conf-2025', scheduleStatus: 'DRAFT' } }),
      row('Zoe Zed', { id: 's-zoe-2025', event: { slug: 'example-conf-2025' } }),
    ],
  },
];

const tiles = (limit = 24) =>
  buildSpeakerWallTiles(YEARS, CURATED, limit, isUsableSpeakerPhoto);
const labels = (list: { year: number; name: string }[]) =>
  list.map((tile) => `${tile.year}:${tile.name}`);
const wallContext = (speakerWall: unknown) =>
  ({ pastSpeakers: [], sectionData: { speakerWall } }) as unknown as HomeRenderContext;

beforeEach(() => {
  mocks.eventFindMany.mockReset();
  mocks.sessionFindMany.mockReset();
  mocks.organizationFindUnique.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('SPEAKERS wall config (#1983)', () => {
  it('parses wall defaults and bounds while grid and flip stay exactly { style }', () => {
    expect(parseSpeakersConfig({ style: 'wall' })).toEqual({
      style: 'wall',
      limit: 24,
      yearFilter: true,
    });
    expect(parseSpeakersConfig({ style: 'wall', limit: 1, yearFilter: false })).toEqual(
      { style: 'wall', limit: 1, yearFilter: false },
    );
    expect(parseSpeakersConfig({ style: 'wall', limit: 24 })).toMatchObject({ limit: 24 });
    for (const limit of [0, 25, 2.5, '12', null, -3]) {
      expect(parseSpeakersConfig({ style: 'wall', limit, yearFilter: 'no' })).toEqual({
        style: 'wall',
        limit: 24,
        yearFilter: true,
      });
    }
    for (const style of ['grid', 'flip'] as const) {
      expect(parseSpeakersConfig({ style, limit: 3, yearFilter: false })).toStrictEqual({
        style,
      });
    }
    expect(parseSpeakersConfig({ style: 'WALL', limit: 3 })).toStrictEqual({ style: 'grid' });
  });

  it('loads at the largest wall limit, and only when a row is a wall', () => {
    expect(speakerWallLoadLimit([{ style: 'grid' }, { style: 'flip' }])).toBeNull();
    expect(
      speakerWallLoadLimit([{ style: 'wall', limit: 6 }, {}, { style: 'wall', limit: 12 }]),
    ).toBe(12);
  });
});

describe('SPEAKERS wall data selection', () => {
  it('puts curated names first in each year, then alphabetical, across both years', () => {
    expect(labels(tiles())).toEqual([
      '2026:Zoe Zed',
      '2026:Alpha One',
      '2026:Bravo Two',
      '2025:Zoe Zed',
      '2025:Carol Draft',
    ]);
    expect(labels(tiles(2))).toEqual([
      '2026:Zoe Zed',
      '2026:Alpha One',
      '2025:Zoe Zed',
      '2025:Carol Draft',
    ]);
  });

  it('requires a usable photo and dedupes names within a year only', () => {
    const names = tiles().map((tile) => tile.name);
    expect(names).not.toContain('No Photo');
    expect(names).not.toContain('Plain Http');
    expect(names.filter((name) => /alpha/i.test(name))).toEqual(['Alpha One']);
    expect(names.filter((name) => name === 'Zoe Zed')).toHaveLength(2);
  });

  it('withholds the talk title and link while the schedule is a draft', () => {
    expect(tiles().find((tile) => tile.name === 'Carol Draft')).toMatchObject({
      talkTitle: null,
      talkHref: null,
      year: 2025,
      curatedRank: 1,
    });
    expect(tiles()[0]).toMatchObject({
      talkTitle: 'Zoe Zed talk',
      talkHref: '/events/example-conf-2026/schedule#session-s-zoe-zed',
      company: 'Zoe Zed Co',
    });
  });

  it('shows one tile per name under "All", curated first, up to the limit', () => {
    expect(labels(speakerWallTilesFor(tiles(), 'all', 24))).toEqual([
      '2026:Zoe Zed',
      '2025:Carol Draft',
      '2026:Alpha One',
      '2026:Bravo Two',
    ]);
    expect(labels(speakerWallTilesFor(tiles(), 'all', 2))).toEqual([
      '2026:Zoe Zed',
      '2025:Carol Draft',
    ]);
    expect(labels(speakerWallTilesFor(tiles(), 2025, 1))).toEqual(['2025:Zoe Zed']);
  });

  it('sorts names with a fixed locale so server and browser agree on the order', () => {
    const compare = vi.spyOn(String.prototype, 'localeCompare');
    try {
      speakerWallTilesFor(tiles(), 'all', 24);
      expect(compare).toHaveBeenCalled();
      for (const call of compare.mock.calls) {
        expect(call[1]).toBe('en');
      }
    } finally {
      compare.mockRestore();
    }
  });

  it('queries each completed-event year newest first: curated names, then a bounded fill', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e26', startDate: new Date('2026-03-23T13:00:00Z') },
      { id: 'e25b', startDate: new Date('2025-10-20T13:00:00Z') },
      { id: 'e25a', startDate: new Date('2025-04-01T13:00:00Z') },
    ]);
    mocks.sessionFindMany.mockImplementation(async (args: SessionArgs) =>
      args.where.speakerName.in ? [row('Zoe Zed')] : [row('Alpha One')],
    );

    const years = await loadSpeakerWallSessions(['Zoe Zed', 'Zoe Zed', '  '], 6);

    expect(years.map((y) => [y.year, y.rows.map((r) => r.speakerName)])).toEqual([
      [2026, ['Zoe Zed', 'Alpha One']],
      [2025, ['Zoe Zed', 'Alpha One']],
    ]);
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] } }),
    );
    const calls = mocks.sessionFindMany.mock.calls.map(([args]) => args);
    expect(calls).toHaveLength(4);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          take: 1,
          where: expect.objectContaining({
            eventId: { in: ['e26'] },
            speakerName: { in: ['Zoe Zed'] },
            speakerPhoto: { not: null },
            event: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
          }),
        }),
        expect.objectContaining({
          take: 5,
          where: expect.objectContaining({
            eventId: { in: ['e25b', 'e25a'] },
            speakerName: { not: null, notIn: ['Zoe Zed'] },
          }),
        }),
      ]),
    );
  });

  it('loader skips the database without a wall row and degrades on missing storage', async () => {
    const args = { orgId: 'org-1', featuredEventId: null };
    await expect(loadSpeakersData(args, [{ style: 'flip' }])).resolves.toEqual({});
    expect(mocks.organizationFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();

    mocks.organizationFindUnique.mockResolvedValue({ featuredSpeakerNames: ['Zoe Zed'] });
    mocks.eventFindMany.mockRejectedValue(Object.assign(new Error('gone'), { code: 'P2021' }));
    await expect(loadSpeakersData(args, [{ style: 'wall' }])).resolves.toEqual({});
  });

  it('loader returns curated-first tiles for the organization', async () => {
    mocks.organizationFindUnique.mockResolvedValue({ featuredSpeakerNames: ['Zoe Zed'] });
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e26', startDate: new Date('2026-03-23T13:00:00Z') },
    ]);
    mocks.sessionFindMany.mockImplementation(async (args: SessionArgs) =>
      args.where.speakerName.in ? [row('Zoe Zed')] : [row('Alpha One'), row('Bravo Two')],
    );

    const result = await loadSpeakersData(
      { orgId: 'org-1', featuredEventId: null },
      [{ style: 'wall', limit: 2 }],
    );

    expect(mocks.organizationFindUnique).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      select: { featuredSpeakerNames: true },
    });
    expect(result.speakerWall?.map((tile) => tile.name)).toEqual(['Zoe Zed', 'Alpha One']);
  });
});

describe('SPEAKERS wall render', () => {
  it('server-renders a dense wall with a pressed "All" chip and talk links', () => {
    const html = renderToStaticMarkup(
      renderSpeakers(wallContext(tiles()), { style: 'wall' }) as ReactElement,
    );
    expect(html).toContain('data-speaker-style="wall"');
    // Three columns on phones so a long company name never runs into the next tile.
    expect(html).toMatch(/class="grid grid-cols-3 [^"]*sm:grid-cols-4 lg:grid-cols-8"/);
    expect(html.match(/\[overflow-wrap:anywhere\]/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html).toMatch(/aria-pressed="true"[^>]*>All<\/button>/);
    expect(html.indexOf('>2026</button>')).toBeLessThan(html.indexOf('>2025</button>'));
    expect(html).toContain('href="/events/example-conf-2026/schedule#session-s-zoe-zed"');
    expect(html).not.toContain('Carol Draft talk');
    expect(html.match(/<li/g)).toHaveLength(4);
  });

  it('renders nothing without tiles, and no chips when the filter is off', () => {
    expect(renderSpeakers(wallContext([]), { style: 'wall' })).toBeNull();
    expect(
      renderSpeakers({ pastSpeakers: [] } as unknown as HomeRenderContext, { style: 'wall' }),
    ).toBeNull();
    const html = renderToStaticMarkup(
      renderSpeakers(wallContext(tiles()), { style: 'wall', yearFilter: false }) as ReactElement,
    );
    expect(html).not.toContain('<button');
  });

  it('filters by year on the client with aria-pressed chips', () => {
    render(createElement(SpeakerWall, { speakers: tiles(), limit: 24, yearFilter: true }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);

    fireEvent.click(screen.getByRole('button', { name: '2025' }));

    expect(screen.getByRole('button', { name: '2025' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false');
    const years = screen
      .getAllByRole('listitem')
      .map((item) => item.querySelector('[data-speaker-year]')?.textContent);
    expect(years).toEqual(['2025', '2025']);
    expect(screen.queryByText('Alpha One')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });
});
