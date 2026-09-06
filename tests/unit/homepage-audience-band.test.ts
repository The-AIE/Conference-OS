/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  parseAudienceBandConfig,
  renderAudienceBand,
} from '@/components/homepage/audience-band';

const unusedContext = {} as HomeRenderContext;

function tile(value: string, label: string, source: string) {
  return { value, label, source };
}

function markup(config: Record<string, unknown>): string {
  const node = renderAudienceBand(unusedContext, config);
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

  it('contains no ATA defaults, client boundary, motion, HTML injection, URL, or import seam', () => {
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
  });
});
