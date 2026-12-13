/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publishedScheduleWhere } from '@/lib/schedule-visibility';
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import type { SectionDataLoaderArgs } from '@/lib/homepage-section-data';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

import {
  loadProgramDaysData,
  parseProgramDaysConfig,
  renderProgramDays,
} from '@/components/homepage/program-days';
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
} from '@/lib/homepage-section-data';

const previousProcessTimezone = process.env.TZ;

const loaderArgs: SectionDataLoaderArgs = {
  orgId: 'org-that-selected-the-featured-event',
  featuredEventId: 'featured-event',
};

const monthRow = {
  id: 'march-launchpad',
  key: 'march-launchpad',
  title: 'Launchpad',
  description: 'A head start before conference week.',
  location: 'Durham, NC',
  // 1 April in the opposing process timezone, but 31 March in New York.
  date: '2027-04-01T02:30:00.000Z',
  precision: 'MONTH' as const,
  orderIndex: 0,
};

const dayRow = {
  id: 'opening-sunday',
  key: 'opening-sunday',
  title: 'Day one',
  description: 'Move-in and the opening program.',
  location: 'Orbital Assembly Hall',
  // Monday in the opposing process timezone, but Sunday in New York.
  date: '2027-04-19T02:30:00.000Z',
  precision: 'DAY' as const,
  orderIndex: 1,
};

function context(programDays: unknown): HomeRenderContext {
  return {
    org: null,
    featured: null,
    campaignPhase: null,
    featuredEventCta: null,
    onFeaturedEventPage: false,
    featuredCaps: {
      registerCtaLabel: 'Register',
      showScheduleCta: false,
      scheduleCtaLabel: 'Schedule',
    },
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
    sectionData: Object.assign(Object.create(null) as Record<string, unknown>, {
      programDays,
    }) as unknown as HomeRenderContext['sectionData'],
    plannedSectionTypes: new Set(['PROGRAM_DAYS']),
    eventsColumnLinks: [],
    legalLinks: [],
  };
}

function markup(
  programDays: unknown,
  config: Record<string, unknown> = Object.create(null) as Record<string, unknown>,
): string {
  const node = renderProgramDays(context(programDays), config);
  if (node == null) return '';
  return renderToStaticMarkup(createElement('div', null, node));
}

describe('PROGRAM_DAYS config and SSR renderer', () => {
  beforeAll(() => {
    process.env.TZ = 'Pacific/Kiritimati';
  });

  afterAll(() => {
    if (previousProcessTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousProcessTimezone;
  });

  it('renders the approved headings and every row in semantic no-JS markup', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Pacific/Kiritimati');

    const html = markup({
      timezone: 'America/New_York',
      rows: [monthRow, dayRow],
    });

    const headingId = html.match(/<section aria-labelledby="([^"]+)"/)?.[1];
    expect(headingId).toBeTruthy();
    expect(html).toContain(`<h2 id="${headingId}"`);
    expect(html).toContain('<ol');
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain('What the event looks like');
    expect(html).toContain('Four days in Raleigh, and a head start in March.');
    expect(html).toContain('March 2027');
    expect(html).toContain('Launchpad');
    expect(html).toContain('A head start before conference week.');
    expect(html).toContain('Durham, NC');
    expect(html).toContain('Sun 18 Apr');
    expect(html).toContain('Day one');
    expect(html).toContain('Move-in and the opening program.');
    expect(html).toContain('Orbital Assembly Hall');
  });

  it('uses distinct heading labels when the registry renders the type more than once', () => {
    const programDays = {
      timezone: 'America/New_York',
      rows: [dayRow],
    };
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        renderProgramDays(context(programDays), {}),
        renderProgramDays(context(programDays), {}),
      ),
    );
    const headingIds = [
      ...html.matchAll(/<section aria-labelledby="([^"]+)"/g),
    ].map((match) => match[1]);

    expect(headingIds).toHaveLength(2);
    expect(new Set(headingIds).size).toBe(2);
    for (const headingId of headingIds) {
      expect(html).toContain(`<h2 id="${headingId}"`);
    }
  });

  it('uses row titles rather than inferring day names from array position', () => {
    const firstRow = {
      ...dayRow,
      id: 'closing-keynote',
      key: 'closing-keynote',
      title: 'Closing keynote',
      description: null,
      location: null,
      orderIndex: 0,
    };

    const html = markup({ timezone: 'America/New_York', rows: [firstRow] });

    expect(html).toContain('Closing keynote');
    expect(html).not.toContain('Day one');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('null');
  });

  it('formats DAY and MONTH in the event zone, never the opposing host zone', () => {
    const html = markup({
      timezone: 'America/New_York',
      rows: [monthRow, dayRow],
    });

    expect(new Date(dayRow.date).getDate()).toBe(19);
    expect(new Date(monthRow.date).getMonth()).toBe(3);
    expect(html).toContain('Sun 18 Apr');
    expect(html).toContain('March 2027');
    expect(html).toContain('<time dateTime="2027-04-18">Sun 18 Apr</time>');
    expect(html).toContain('<time dateTime="2027-03">March 2027</time>');
    expect(html).not.toContain(`dateTime="${dayRow.date}"`);
    expect(html).not.toContain(`dateTime="${monthRow.date}"`);
    expect(html).not.toContain('Mon 19 Apr');
    expect(html).not.toContain('April 2027');
  });

  it('emits machine dates at EventDay precision across extreme event timezones', () => {
    const boundaryInstant = '2027-01-01T10:30:00.000Z';
    const rows = [
      { ...monthRow, id: 'month-boundary', date: boundaryInstant },
      { ...dayRow, id: 'day-boundary', date: boundaryInstant },
    ];

    const kiritimati = markup({ timezone: 'Pacific/Kiritimati', rows });
    expect(kiritimati).toContain(
      '<time dateTime="2027-01">January 2027</time>',
    );
    expect(kiritimati).toContain(
      '<time dateTime="2027-01-02">Sat 2 Jan</time>',
    );

    const pagoPago = markup({ timezone: 'Pacific/Pago_Pago', rows });
    expect(pagoPago).toContain(
      '<time dateTime="2026-12">December 2026</time>',
    );
    expect(pagoPago).toContain(
      '<time dateTime="2026-12-31">Thu 31 Dec</time>',
    );

    expect(kiritimati).not.toContain(`dateTime="${boundaryInstant}"`);
    expect(pagoPago).not.toContain(`dateTime="${boundaryInstant}"`);
  });

  it('keeps an accessible pause between the formatted date and row title', () => {
    const html = markup({
      timezone: 'America/New_York',
      rows: [dayRow],
    });
    const listItem = html.match(/<li[^>]*>[\s\S]*?<\/li>/)?.[0];
    expect(listItem).toBeTruthy();

    const accessibleText = String(listItem)
      .replace(/<span aria-hidden="true">[\s\S]*?<\/span>/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    expect(accessibleText).toContain('Sun 18 Apr: Day one');
    expect(html).toContain('<span aria-hidden="true"> · </span>');
    expect(html).toContain('<span class="sr-only">: </span>');
  });

  it.each([undefined, null, '', 'Not/A_Real_Zone'])(
    'uses the repository event-timezone default for invalid or missing zone %s',
    (timezone) => {
      const html = markup({ timezone, rows: [monthRow, dayRow] });

      expect(html).toContain('Sun 18 Apr');
      expect(html).toContain('March 2027');
    },
  );

  it('accepts only own, non-empty string heading overrides', () => {
    const inherited = Object.assign(
      Object.create({ eyebrow: 'Inherited eyebrow' }) as Record<string, unknown>,
      {
        title: '  A configured program  ',
        eyebrow: '  Program at a glance  ',
        ignored: 'not part of the contract',
      },
    );

    expect(parseProgramDaysConfig(inherited)).toEqual({
      eyebrow: 'Program at a glance',
      title: 'A configured program',
    });

    const html = markup(
      { timezone: 'America/New_York', rows: [dayRow] },
      inherited,
    );
    expect(html).toContain('Program at a glance');
    expect(html).toContain('A configured program');
    expect(html).not.toContain('What the event looks like');
    expect(html).not.toContain('Four days in Raleigh');
  });

  it('ignores malformed config values, unknown keys, and throwing getters', () => {
    const hostile = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(hostile, 'eyebrow', {
      enumerable: true,
      get() {
        throw new Error('must not escape');
      },
    });
    hostile.title = ['wrong type'];
    hostile.unknown = 'ignored';

    expect(() => parseProgramDaysConfig(hostile)).not.toThrow();
    expect(parseProgramDaysConfig(hostile)).toEqual({
      eyebrow: 'What the event looks like',
      title: 'Four days in Raleigh, and a head start in March.',
    });
    expect(
      parseProgramDaysConfig(null as unknown as Record<string, unknown>),
    ).toEqual({
      eyebrow: 'What the event looks like',
      title: 'Four days in Raleigh, and a head start in March.',
    });
  });

  it('returns null for zero rows or zero usable rows', () => {
    expect(renderProgramDays(context({ timezone: 'UTC', rows: [] }), {})).toBeNull();
    expect(
      renderProgramDays(
        context({
          timezone: 'UTC',
          rows: [
            null,
            {},
            { ...dayRow, title: '   ' },
            { ...dayRow, date: 'not-a-date' },
            { ...dayRow, precision: 'YEAR' },
          ],
        }),
        {},
      ),
    ).toBeNull();
    expect(renderProgramDays(context(undefined), {})).toBeNull();
  });
});

describe('PROGRAM_DAYS loader and registry integration', () => {
  beforeEach(() => {
    mocks.eventFindUnique.mockReset();
    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('queries only the featured event, orders its days deterministically, and emits ISO data', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      timezone: 'America/New_York',
      eventDays: [
        { ...monthRow, date: new Date(monthRow.date) },
        { ...dayRow, date: new Date(dayRow.date) },
      ],
    });

    const result = await loadProgramDaysData(loaderArgs);

    expect(mocks.eventFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: 'featured-event', AND: [publicEventListingWhere(), publishedScheduleWhere] },
      select: {
        timezone: true,
        eventDays: {
          take: undefined,
          orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
          select: {
            id: true,
            key: true,
            title: true,
            description: true,
            location: true,
            date: true,
            precision: true,
            orderIndex: true,
          },
        },
      },
    });
    expect(result).toEqual({
      programDays: {
        timezone: 'America/New_York',
        rows: [monthRow, dayRow],
      },
    });
    const packet = result.programDays as { rows: Array<{ date: unknown }> };
    expect(packet.rows.every((row) => typeof row.date === 'string')).toBe(true);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('does not query without a featured event and contributes nothing for a missing event', async () => {
    await expect(
      loadProgramDaysData({ orgId: 'org-1', featuredEventId: null }),
    ).resolves.toEqual({});
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();

    mocks.eventFindUnique.mockResolvedValue(null);
    await expect(loadProgramDaysData(loaderArgs)).resolves.toEqual({});
  });

  it.each(['P2021', 'P2022'])(
    'degrades missing storage %s to one sanitised warning and an empty packet',
    async (code) => {
      mocks.eventFindUnique.mockRejectedValue({
        code,
        message: 'private database detail must not be logged',
      });

      await expect(loadProgramDaysData(loaderArgs)).resolves.toEqual({});

      expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
      const line = String(vi.mocked(console.warn).mock.calls[0]?.[0]);
      expect(line).toContain(code);
      expect(line).not.toContain('private database detail');
    },
  );

  it('lets the section-data aggregator isolate an unexpected loader rejection', async () => {
    mocks.eventFindUnique.mockRejectedValue(
      new Error('private unexpected database detail'),
    );
    const healthy = vi.fn(async () => ({ healthy: true }));

    const result = await loadHomepageSectionData(
      [{ type: 'PROGRAM_DAYS' }, { type: 'HERO' }],
      loaderArgs,
      { PROGRAM_DAYS: loadProgramDaysData, HERO: healthy },
    );

    expect(result).toEqual({ healthy: true });
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
    const line = String(vi.mocked(console.warn).mock.calls[0]?.[0]);
    expect(line).toContain('PROGRAM_DAYS');
    expect(line).not.toContain('private unexpected database detail');
  });

  it('registers the exact PROGRAM_DAYS loader in the server-only aggregation map', () => {
    expect(SECTION_DATA_LOADERS.PROGRAM_DAYS).toBe(loadProgramDaysData);
  });
});

describe('PROGRAM_DAYS source contract', () => {
  it('keeps the approved static design and no-JS accessibility rules', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/program-days.tsx'),
      'utf8',
    );

    expect(source).not.toMatch(/['"]use client['"]/);
    expect(source).not.toMatch(/\bfont-(?:bold|semibold)\b/);
    expect(source).not.toContain('style=');
    expect(source).not.toContain('<style');
    expect(source).toContain('aria-labelledby={headingId}');
    expect(source).toContain('<ol');
    expect(source).toMatch(/EventDay\.date.*Event\.timezone/);
    expect(source).not.toContain('Day one');
  });
});
