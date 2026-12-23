/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({
  prisma: {
    track: {
      count: vi.fn(),
    },
  },
}));

import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  loadAudienceBandData,
  parseAudienceBandConfig,
  renderAudienceBand,
} from '@/components/homepage/audience-band';
import { prisma } from '@/lib/db';
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
} from '@/lib/homepage-section-data';

const unusedContext = {} as HomeRenderContext;
const TRACK_COUNT = vi.mocked(prisma.track.count);

function tile(value: string, label: string, source: string) {
  return { value, label, source };
}

function context(audienceProofMetrics: unknown): HomeRenderContext {
  return {
    sectionData: { audienceProofMetrics },
  } as unknown as HomeRenderContext;
}

function markup(
  config: Record<string, unknown>,
  renderContext: HomeRenderContext = unusedContext,
): string {
  const node = renderAudienceBand(renderContext, config);
  if (node == null) return '';
  return renderToStaticMarkup(node);
}

describe('AUDIENCE_BAND literal config parser', () => {
  it('accepts trimmed literal copy and drops unknown keys at both levels', () => {
    expect(
      parseAudienceBandConfig({
        anchor: '  Test audience heading  ',
        ignored: 'not part of the output contract',
        tiles: [
          {
            value: '  Test value  ',
            label: '  Test label  ',
            source: '  Test source  ',
            href: 'https://example.test/not-a-source-link',
          },
        ],
      }),
    ).toEqual({
      anchor: 'Test audience heading',
      tiles: [
        {
          value: 'Test value',
          label: 'Test label',
          source: 'Test source',
        },
      ],
    });
  });

  it('accepts only the featured-event track-count metric alongside unchanged literals', () => {
    expect(
      parseAudienceBandConfig({
        anchor: 'Audience',
        tiles: [
          tile('12', 'Literal', 'Published report'),
          {
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: '  event tracks  ',
            source: '  Current featured-event program  ',
            ignored: 'not part of the config contract',
          },
        ],
      }),
    ).toEqual({
      anchor: 'Audience',
      tiles: [
        tile('12', 'Literal', 'Published report'),
        {
          metric: 'FEATURED_EVENT_TRACK_COUNT',
          label: 'event tracks',
          source: 'Current featured-event program',
        },
      ],
    });
  });

  it('enforces literal-or-metric exclusivity and rejects unknown or unsourced metrics', () => {
    expect(
      parseAudienceBandConfig({
        anchor: 'Audience',
        tiles: [
          {
            value: '12',
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Both forms',
            source: 'Invalid',
          },
          { label: 'Neither form', source: 'Invalid' },
          {
            metric: 'ATTENDEE_COUNT',
            label: 'Unknown metric',
            source: 'Invalid',
          },
          {
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Missing source',
          },
          {
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Blank source',
            source: '   ',
          },
          tile('1', 'Literal survivor', 'Visible source'),
        ],
      }),
    ).toEqual({
      anchor: 'Audience',
      tiles: [tile('1', 'Literal survivor', 'Visible source')],
    });

    expect(
      parseAudienceBandConfig({
        anchor: 'Audience',
        tiles: [
          {
            value: undefined,
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Still has both own keys',
            source: 'Invalid',
          },
        ],
      }),
    ).toBeNull();

    const hostileBoth: Record<string, unknown> = {
      metric: 'FEATURED_EVENT_TRACK_COUNT',
      label: 'Both forms with a hostile literal',
      source: 'Invalid',
    };
    Object.defineProperty(hostileBoth, 'value', {
      enumerable: true,
      get() {
        throw new Error('private literal getter detail');
      },
    });
    expect(
      parseAudienceBandConfig({ anchor: 'Audience', tiles: [hostileBoth] }),
    ).toBeNull();
  });

  it('drops invalid tiles independently and keeps valid tiles in source order', () => {
    expect(
      parseAudienceBandConfig({
        anchor: 'Audience',
        tiles: [
          tile('A', 'First', 'Source A'),
          { value: 'B', label: 'Missing source' },
          null,
          tile('C', 'Third', 'Source C'),
          { value: 4, label: 'Wrong value type', source: 'Source D' },
          { value: 'E', label: '   ', source: 'Source E' },
          { value: 'F', label: 'Wrong source type', source: false },
        ],
      }),
    ).toEqual({
      anchor: 'Audience',
      tiles: [tile('A', 'First', 'Source A'), tile('C', 'Third', 'Source C')],
    });
  });

  it('caps the accepted result at twelve after filtering invalid entries', () => {
    const accepted = Array.from({ length: 13 }, (_, index) =>
      tile(`Value ${index}`, `Label ${index}`, `Source ${index}`),
    );
    const parsed = parseAudienceBandConfig({
      anchor: 'Audience',
      tiles: [{ value: '', label: 'Invalid', source: 'Invalid' }, ...accepted],
    });

    expect(parsed?.tiles).toHaveLength(12);
    expect(parsed?.tiles.map((entry) => entry.value)).toEqual(
      Array.from({ length: 12 }, (_, index) => `Value ${index}`),
    );
    expect(parsed?.tiles.some((entry) => entry.value === 'Value 12')).toBe(
      false,
    );
  });

  it('requires own anchor, tiles, and tile fields', () => {
    const inheritedConfig = Object.create({
      anchor: 'Inherited heading',
      tiles: [tile('1', 'Inherited tile', 'Inherited source')],
    }) as Record<string, unknown>;
    expect(parseAudienceBandConfig(inheritedConfig)).toBeNull();

    const inheritedTile = Object.create(
      tile('2', 'Prototype label', 'Prototype source'),
    ) as Record<string, unknown>;
    const sourceInherited = Object.assign(
      Object.create({ source: 'Prototype source' }) as Record<string, unknown>,
      { value: '3', label: 'Own label' },
    );

    expect(
      parseAudienceBandConfig({
        anchor: 'Own heading',
        tiles: [
          inheritedTile,
          sourceInherited,
          tile('4', 'Own tile', 'Own source'),
        ],
      }),
    ).toEqual({
      anchor: 'Own heading',
      tiles: [tile('4', 'Own tile', 'Own source')],
    });
  });

  it('never throws on hostile getters, proxies, revoked proxies, or sparse arrays', () => {
    const throwingGetter: Record<string, unknown> = {
      label: 'Getter tile',
      source: 'Getter source',
    };
    Object.defineProperty(throwingGetter, 'value', {
      enumerable: true,
      get() {
        throw new Error('hostile value getter');
      },
    });

    const descriptorHostile = new Proxy(tile('5', 'Proxy', 'Proxy source'), {
      getOwnPropertyDescriptor() {
        throw new Error('hostile descriptor trap');
      },
    });

    const hostileTiles = new Proxy(
      [tile('6', 'Hidden by array trap', 'Array source')],
      {
        getOwnPropertyDescriptor() {
          throw new Error('hostile array descriptor trap');
        },
      },
    );

    const throwingConfig: Record<string, unknown> = { anchor: 'Getter config' };
    Object.defineProperty(throwingConfig, 'tiles', {
      enumerable: true,
      get() {
        throw new Error('hostile tiles getter');
      },
    });

    const revoked = Proxy.revocable<Record<string, unknown>>({}, {});
    revoked.revoke();

    const candidates: unknown[] = [
      throwingConfig,
      { anchor: 'Hostile tiles', tiles: hostileTiles },
      revoked.proxy,
      new Proxy(
        { anchor: 'Proxy config', tiles: [tile('7', 'Proxy', 'Source')] },
        {
          getOwnPropertyDescriptor() {
            throw new Error('hostile config descriptor trap');
          },
        },
      ),
    ];

    for (const candidate of candidates) {
      expect(() => parseAudienceBandConfig(candidate)).not.toThrow();
      expect(parseAudienceBandConfig(candidate)).toBeNull();
    }

    expect(() =>
      parseAudienceBandConfig({
        anchor: 'Mixed hostile input',
        tiles: [
          throwingGetter,
          descriptorHostile,
          ,
          tile('8', 'Survivor', 'Visible source'),
        ],
      }),
    ).not.toThrow();
    expect(
      parseAudienceBandConfig({
        anchor: 'Mixed hostile input',
        tiles: [
          throwingGetter,
          descriptorHostile,
          ,
          tile('8', 'Survivor', 'Visible source'),
        ],
      }),
    ).toEqual({
      anchor: 'Mixed hostile input',
      tiles: [tile('8', 'Survivor', 'Visible source')],
    });
  });

  it.each([
    undefined,
    null,
    false,
    0,
    'audience',
    [[]],
    {},
    { anchor: '' },
    { anchor: 'Heading only' },
    { anchor: 'Wrong tiles', tiles: {} },
    { anchor: 'Empty grid', tiles: [] },
    {
      anchor: 'No sourced tile',
      tiles: [{ value: '100', label: 'people', source: '   ' }],
    },
  ])('fails closed for unusable input %#', (candidate) => {
    expect(() => parseAudienceBandConfig(candidate)).not.toThrow();
    expect(parseAudienceBandConfig(candidate)).toBeNull();
  });
});

describe('AUDIENCE_BAND semantic SSR renderer', () => {
  it('renders the configured heading and every sourced claim in static markup', () => {
    const html = markup({
      anchor: 'Test audience heading',
      tiles: [
        tile('Value A', 'Label A', 'Source A'),
        tile('Value B', 'Label B', 'Source B'),
      ],
    });

    const headingId = html.match(/<section aria-labelledby="([^"]+)"/)?.[1];
    expect(headingId).toBeTruthy();
    expect(html).toContain(`<h2 id="${headingId}"`);
    expect(html).toContain('Test audience heading');
    expect(html).toContain('<ul');
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html.indexOf('Value A')).toBeLessThan(html.indexOf('Value B'));
    expect(html).toContain('Label A');
    expect(html).toContain('Source A');
    expect(html).toContain('Label B');
    expect(html).toContain('Source B');
    expect(html.match(/Source:/g)).toHaveLength(2);
    expect(html).not.toContain('<script');
  });

  it('prints a source shared by several tiles once, below the grid', () => {
    const html = markup({
      anchor: 'Shared source heading',
      tiles: [
        tile('1', 'Label one', 'Shared registration data'),
        tile('2', 'Label two', 'Shared registration data'),
        tile('3', 'Label three', 'Program page'),
      ],
    });

    const listEnd = html.indexOf('</ul>');
    expect(listEnd).toBeGreaterThan(0);
    expect(html.match(/Source:/g)).toHaveLength(2);
    expect(html.match(/Shared registration data/g)).toHaveLength(1);
    expect(html.indexOf('Shared registration data')).toBeGreaterThan(listEnd);
    // indexOf returns -1 when absent, which would also satisfy the ordering check.
    expect(html.match(/Program page/g)).toHaveLength(1);
    expect(html.indexOf('Program page')).toBeGreaterThan(-1);
    expect(html.indexOf('Program page')).toBeLessThan(listEnd);
  });

  it('renders source as escaped visible text, never markup or a link', () => {
    const source = '<em>Survey</em> https://example.test bg-red-500 import("x")';
    const html = markup({
      anchor: 'Literal source boundary',
      tiles: [tile('1', 'claim', source)],
    });

    expect(html).toContain(
      '&lt;em&gt;Survey&lt;/em&gt; https://example.test bg-red-500 import(&quot;x&quot;)',
    );
    expect(html).not.toContain('<em>Survey</em>');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('data-source=');
  });

  it('renders zero and safe nonnegative integer track counts without changing literal order', () => {
    const config = {
      anchor: 'Audience proof',
      tiles: [
        tile('Published value', 'Literal first', 'Published report'),
        {
          metric: 'FEATURED_EVENT_TRACK_COUNT',
          label: 'Event tracks',
          source: 'Current featured-event program',
        },
      ],
    };

    const zeroHtml = markup(
      config,
      context({ FEATURED_EVENT_TRACK_COUNT: 0 }),
    );
    expect(zeroHtml).toContain('Published value');
    expect(zeroHtml).toContain('>0</p>');
    expect(zeroHtml.indexOf('Published value')).toBeLessThan(
      zeroHtml.indexOf('>0</p>'),
    );
    expect(zeroHtml).toContain('Event tracks');
    expect(zeroHtml).toContain('Current featured-event program');

    const maximumHtml = markup(
      {
        anchor: 'Audience proof',
        tiles: [config.tiles[1]],
      },
      context({ FEATURED_EVENT_TRACK_COUNT: Number.MAX_SAFE_INTEGER }),
    );
    expect(maximumHtml).toContain(String(Number.MAX_SAFE_INTEGER));
  });

  it.each([
    ['missing packet', undefined],
    ['missing metric', {}],
    ['negative', { FEATURED_EVENT_TRACK_COUNT: -1 }],
    ['fractional', { FEATURED_EVENT_TRACK_COUNT: 1.5 }],
    [
      'unsafe integer',
      { FEATURED_EVENT_TRACK_COUNT: Number.MAX_SAFE_INTEGER + 1 },
    ],
    ['NaN', { FEATURED_EVENT_TRACK_COUNT: Number.NaN }],
    ['infinity', { FEATURED_EVENT_TRACK_COUNT: Number.POSITIVE_INFINITY }],
    ['numeric string', { FEATURED_EVENT_TRACK_COUNT: '12' }],
  ])('omits an unresolved derived-only band for %s', (_name, metrics) => {
    const html = markup(
      {
        anchor: 'Audience proof',
        tiles: [
          {
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Event tracks',
            source: 'Current featured-event program',
          },
        ],
      },
      context(metrics),
    );

    expect(html).toBe('');
  });

  it('does not invent a derived value when section data is absent', () => {
    expect(
      markup({
        anchor: 'Audience proof',
        tiles: [
          {
            metric: 'FEATURED_EVENT_TRACK_COUNT',
            label: 'Event tracks',
            source: 'Current featured-event program',
          },
        ],
      }),
    ).toBe('');
  });

  it('contains hostile metric packets and omits only unresolved derived tiles', () => {
    const throwingMetrics: Record<string, unknown> = {};
    Object.defineProperty(throwingMetrics, 'FEATURED_EVENT_TRACK_COUNT', {
      enumerable: true,
      get() {
        throw new Error('private metric getter detail');
      },
    });
    const trappedMetrics = new Proxy(
      { FEATURED_EVENT_TRACK_COUNT: 3 },
      {
        getOwnPropertyDescriptor() {
          throw new Error('private metric proxy detail');
        },
      },
    );
    const config = {
      anchor: 'Audience proof',
      tiles: [
        tile('Visible literal', 'Literal', 'Published report'),
        {
          metric: 'FEATURED_EVENT_TRACK_COUNT',
          label: 'Event tracks',
          source: 'Current featured-event program',
        },
      ],
    };

    for (const hostile of [throwingMetrics, trappedMetrics]) {
      expect(() => markup(config, context(hostile))).not.toThrow();
      const html = markup(config, context(hostile));
      expect(html).toContain('Visible literal');
      expect(html).not.toContain('Event tracks');
    }
  });

  it('uses distinct heading IDs for repeated registry rows', () => {
    const config = {
      anchor: 'Repeated audience band',
      tiles: [tile('1', 'claim', 'source')],
    };
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        renderAudienceBand(unusedContext, config),
        renderAudienceBand(unusedContext, config),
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

  it('returns null rather than a heading, empty grid, tile, or placeholder', () => {
    const candidates: Record<string, unknown>[] = [
      {},
      { anchor: 'Heading only', tiles: [] },
      {
        anchor: 'Invalid tiles',
        tiles: [{ value: '1', label: 'claim' }],
      },
    ];

    for (const candidate of candidates) {
      expect(renderAudienceBand(unusedContext, candidate)).toBeNull();
      expect(markup(candidate)).toBe('');
    }
  });

  it('contains no tenant-brand defaults, client boundary, motion, HTML injection, URL, or import seam', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/audience-band.tsx'),
      'utf8',
    );

    expect(source).not.toMatch(/['"]use client['"]/);
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(source).not.toMatch(/<a\b|\bhref\s*=|\bURL\s*\(/);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/animate-|transition|hover:|group-hover:|motion/);
    expect(source).not.toMatch(/font-(?:semibold|bold)/);
    expect(source).toContain('bg-space-900 py-24 sm:py-32');
    expect(source).toContain('text-balance text-4xl font-medium text-white sm:text-6xl');
    expect(source).not.toMatch(/All Things AI|\bATA\b|500\+|1,000\+/i);
    expect(source).toContain('{tile.source}');
    expect(source).toContain('FEATURED_EVENT_TRACK_COUNT');
  });
});

describe('AUDIENCE_BAND featured-event track-count loader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns only the typed metric packet from exactly one event-scoped count query', async () => {
    TRACK_COUNT.mockResolvedValue(7);

    await expect(
      loadAudienceBandData({
        orgId: 'must-not-scope-or-widen-the-query',
        featuredEventId: 'featured-event',
      }),
    ).resolves.toEqual({
      audienceProofMetrics: { FEATURED_EVENT_TRACK_COUNT: 7 },
    });
    expect(TRACK_COUNT).toHaveBeenCalledTimes(1);
    expect(TRACK_COUNT).toHaveBeenCalledWith({
      where: { eventId: 'featured-event', event: publicEventListingWhere() },
    });
  });

  it.each([null, ''])(
    'returns an empty packet and does not query without a featured event (%s)',
    async (featuredEventId) => {
      await expect(
        loadAudienceBandData({ orgId: 'org-1', featuredEventId }),
      ).resolves.toEqual({});
      expect(TRACK_COUNT).not.toHaveBeenCalled();
    },
  );

  it.each(['P2021', 'P2022'])(
    'sanitizes and degrades unavailable storage code %s',
    async (code) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      TRACK_COUNT.mockRejectedValue({
        code,
        message: 'private database detail must not be logged',
      });

      await expect(
        loadAudienceBandData({
          orgId: 'org-1',
          featuredEventId: 'featured-event',
        }),
      ).resolves.toEqual({});
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toContain(code);
      expect(line).not.toContain('private database detail');
      warn.mockRestore();
    },
  );

  it('is registered and lets the aggregator isolate an unexpected rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    TRACK_COUNT.mockRejectedValue(new Error('private unexpected detail'));

    expect(SECTION_DATA_LOADERS.AUDIENCE_BAND).toBe(loadAudienceBandData);
    const result = await loadHomepageSectionData(
      [{ type: 'AUDIENCE_BAND' }, { type: 'HERO' }],
      { orgId: 'org-1', featuredEventId: 'featured-event' },
      {
        AUDIENCE_BAND: loadAudienceBandData,
        HERO: async () => ({ healthy: true }),
      },
    );

    expect(result).toEqual({ healthy: true });
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain('AUDIENCE_BAND');
    expect(line).not.toContain('private unexpected detail');
    warn.mockRestore();
  });
});
