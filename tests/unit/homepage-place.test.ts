/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  parsePlaceConfig,
  renderPlace,
  type PlaceFact,
  type PlaceOrganization,
  type PlaceSector,
} from '@/components/homepage/place';
import type { HomeRenderContext } from '@/components/homepage-renderers';

const SOURCE = {
  sourceLabel: 'Regional data report',
  sourceHref: 'https://data.example.com/reports/region',
};

function fact(index = 1): PlaceFact {
  return {
    value: `${index}00`,
    label: `Verified measure ${index}`,
    sourceLabel: `Fact source ${index}`,
    sourceHref: `https://facts.example.com/report/${index}`,
  };
}

function organization(index = 1): PlaceOrganization {
  return {
    name: `Organization ${index}`,
    sourceLabel: `Organization source ${index}`,
    sourceHref: `https://organizations.example.com/evidence/${index}`,
  };
}

function sector(index = 1): PlaceSector {
  return {
    label: `Sector ${index}`,
    organizations: [organization(index)],
  };
}

function markup(config: Record<string, unknown>): string {
  const node = renderPlace({} as HomeRenderContext, config);
  return node == null ? '' : renderToStaticMarkup(node);
}

describe('parsePlaceConfig (#1833)', () => {
  it('accepts only trimmed literal config and normalizes public source URLs', () => {
    expect(
      parsePlaceConfig({
        eyebrow: '  Regional context  ',
        title: '  Built in this place  ',
        intro: '  A sourced regional snapshot.  ',
        graphic: {
          src: ' https://media.example.com/maps/region.svg ',
          alt: '  A regional star map  ',
          caption: '  Map caption  ',
          ignored: 'not returned',
        },
        facts: [
          {
            value: ' 42 ',
            label: ' Verified measure ',
            sourceLabel: ' Source report ',
            sourceHref: 'https://data.example.com/reports/42',
            ignored: 'not returned',
          },
        ],
        sectors: [
          {
            label: ' Research ',
            organizations: [
              {
                name: ' Example Lab ',
                sourceLabel: ' Lab directory ',
                sourceHref: 'https://directory.example.com/labs/example',
                ignored: 'not returned',
              },
            ],
            ignored: 'not returned',
          },
        ],
        ignored: 'not returned',
      }),
    ).toEqual({
      eyebrow: 'Regional context',
      title: 'Built in this place',
      intro: 'A sourced regional snapshot.',
      graphic: {
        src: 'https://media.example.com/maps/region.svg',
        alt: 'A regional star map',
        caption: 'Map caption',
      },
      facts: [
        {
          value: '42',
          label: 'Verified measure',
          sourceLabel: 'Source report',
          sourceHref: 'https://data.example.com/reports/42',
        },
      ],
      sectors: [
        {
          label: 'Research',
          organizations: [
            {
              name: 'Example Lab',
              sourceLabel: 'Lab directory',
              sourceHref: 'https://directory.example.com/labs/example',
            },
          ],
        },
      ],
    });
  });

  it('omits every fact and organization that lacks its own complete source', () => {
    const parsed = parsePlaceConfig({
      title: 'Source-safe place',
      graphic: { src: '/maps/place.svg', alt: 'Map' },
      facts: [
        { value: '1', label: 'No source' },
        { value: '2', label: 'No source label', sourceHref: SOURCE.sourceHref },
        { value: '3', label: 'No source href', sourceLabel: SOURCE.sourceLabel },
        { value: '4', label: 'Sourced', ...SOURCE },
      ],
      sectors: [
        {
          label: 'Empty after filtering',
          organizations: [{ name: 'Unsourced company' }],
        },
        {
          label: 'Verified sector',
          organizations: [
            { name: 'Missing href', sourceLabel: SOURCE.sourceLabel },
            { name: 'Verified company', ...SOURCE },
          ],
        },
      ],
    });

    expect(parsed?.facts.map(({ value }) => value)).toEqual(['4']);
    expect(parsed?.sectors).toEqual([
      {
        label: 'Verified sector',
        organizations: [
          {
            name: 'Verified company',
            ...SOURCE,
          },
        ],
      },
    ]);
  });

  it.each([
    'http://data.example.com/report',
    '/local-source',
    '//data.example.com/report',
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'https://user:password@data.example.com/report',
    'https://data.example.com/report with spaces',
    'https://localhost/report',
    'https://service.internal/report',
    'https://127.0.0.1/report',
    'https://[::1]/report',
    `https://data.example.com/${'a'.repeat(2_048)}`,
  ])('rejects unsafe fact and organization source URL %j', (sourceHref) => {
    const parsed = parsePlaceConfig({
      title: 'Safe sources only',
      graphic: { src: '/maps/place.svg', alt: 'Map' },
      facts: [{ value: '42', label: 'Measure', sourceLabel: 'Source', sourceHref }],
      sectors: [
        {
          label: 'Technology',
          organizations: [{ name: 'Company', sourceLabel: 'Source', sourceHref }],
        },
      ],
    });

    expect(parsed?.facts).toEqual([]);
    expect(parsed?.sectors).toEqual([]);
  });

  it.each([
    ['//media.example.com/map.svg', 'Map'],
    ['data:image/svg+xml;base64,PHN2Zy8+', 'Map'],
    ['blob:https://media.example.com/id', 'Map'],
    ['javascript:alert(1)', 'Map'],
    ['http://media.example.com/map.svg', 'Map'],
    ['https://localhost/map.svg', 'Map'],
    ['/maps/unsafe\\host.svg', 'Map'],
    ['/maps/map.svg', '   '],
    [`/${'a'.repeat(2_048)}`, 'Map'],
  ])('omits an unsafe or incomplete graphic %j', (src, alt) => {
    const parsed = parsePlaceConfig({
      title: 'Facts keep the section usable',
      graphic: { src, alt },
      facts: [fact()],
    });
    expect(parsed?.graphic).toBeNull();
    expect(parsed?.facts).toHaveLength(1);
  });

  it('accepts a safe site-relative or public HTTPS graphic with required alt', () => {
    expect(
      parsePlaceConfig({
        title: 'Local graphic',
        graphic: { src: ' /maps/place.svg ', alt: ' Place map ' },
      })?.graphic,
    ).toEqual({ src: '/maps/place.svg', alt: 'Place map', caption: null });

    expect(
      parsePlaceConfig({
        title: 'Remote graphic',
        graphic: {
          src: 'https://media.example.com/place.svg',
          alt: 'Place map',
          caption: 7,
        },
      })?.graphic,
    ).toEqual({
      src: 'https://media.example.com/place.svg',
      alt: 'Place map',
      caption: null,
    });
  });

  it('preserves source order while dropping malformed nested siblings', () => {
    const parsed = parsePlaceConfig({
      title: 'Ordered evidence',
      facts: [fact(1), { value: 'bad' }, fact(3), null, fact(5)],
      sectors: [sector(1), { label: 'Empty', organizations: [] }, sector(3)],
    });

    expect(parsed?.facts.map(({ value }) => value)).toEqual(['100', '300', '500']);
    expect(parsed?.sectors.map(({ label }) => label)).toEqual(['Sector 1', 'Sector 3']);
  });

  it('accepts exactly eight facts and rejects the whole field above the cap', () => {
    const exact = parsePlaceConfig({
      title: 'Exact fact cap',
      facts: Array.from({ length: 8 }, (_, index) => fact(index + 1)),
    });
    expect(exact?.facts).toHaveLength(8);

    const over = parsePlaceConfig({
      title: 'Over fact cap',
      graphic: { src: '/maps/place.svg', alt: 'Map' },
      facts: Array.from({ length: 9 }, (_, index) => fact(index + 1)),
    });
    expect(over?.facts).toEqual([]);
  });

  it('accepts exactly eight sectors and rejects the whole field above the cap', () => {
    const exact = parsePlaceConfig({
      title: 'Exact sector cap',
      sectors: Array.from({ length: 8 }, (_, index) => sector(index + 1)),
    });
    expect(exact?.sectors).toHaveLength(8);

    const over = parsePlaceConfig({
      title: 'Over sector cap',
      graphic: { src: '/maps/place.svg', alt: 'Map' },
      sectors: Array.from({ length: 9 }, (_, index) => sector(index + 1)),
    });
    expect(over?.sectors).toEqual([]);
  });

  it('accepts twelve organizations and rejects only an over-cap group', () => {
    const exactOrganizations = Array.from({ length: 12 }, (_, index) =>
      organization(index + 1),
    );
    const exact = parsePlaceConfig({
      title: 'Exact organization cap',
      sectors: [{ label: 'Exact', organizations: exactOrganizations }],
    });
    expect(exact?.sectors[0]?.organizations).toHaveLength(12);

    const over = parsePlaceConfig({
      title: 'Over organization cap',
      sectors: [
        {
          label: 'Rejected group',
          organizations: [...exactOrganizations, organization(13)],
        },
        sector(2),
      ],
    });
    expect(over?.sectors.map(({ label }) => label)).toEqual(['Sector 2']);
  });

  it('reads only own data properties and never invokes top-level accessors', () => {
    const inherited = Object.create({
      title: 'Prototype claim',
      graphic: { src: '/maps/prototype.svg', alt: 'Prototype map' },
    });
    expect(parsePlaceConfig(inherited)).toBeNull();

    const titleGetter = Object.defineProperty({}, 'title', {
      enumerable: true,
      get() {
        throw new Error('private top-level getter detail');
      },
    });
    expect(() => parsePlaceConfig(titleGetter)).not.toThrow();
    expect(parsePlaceConfig(titleGetter)).toBeNull();

    const dataProxy = new Proxy(
      {
        title: 'Own descriptors survive a hostile read trap',
        facts: [fact()],
      },
      {
        get() {
          throw new Error('plain property reads are prohibited');
        },
      },
    );
    expect(parsePlaceConfig(dataProxy)?.title).toBe(
      'Own descriptors survive a hostile read trap',
    );

    const descriptorProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('hostile reflection detail');
        },
      },
    );
    expect(() => parsePlaceConfig(descriptorProxy)).not.toThrow();
    expect(parsePlaceConfig(descriptorProxy)).toBeNull();
  });

  it('drops hostile nested getters and proxies without suppressing valid siblings', () => {
    const hostileFact = Object.defineProperty(
      { value: 'Unsafe', label: 'Getter source', sourceLabel: 'Source' },
      'sourceHref',
      {
        enumerable: true,
        get() {
          throw new Error('private nested getter detail');
        },
      },
    );
    const factItems = new Proxy([hostileFact, fact(2)], {
      getOwnPropertyDescriptor(target, key) {
        if (key === '0') throw new Error('hostile array item detail');
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const hostileGraphic = Object.defineProperty(
      { src: '/maps/place.svg' },
      'alt',
      {
        enumerable: true,
        get() {
          throw new Error('private graphic getter detail');
        },
      },
    );

    const parsed = parsePlaceConfig({
      title: 'Valid siblings remain',
      graphic: hostileGraphic,
      facts: factItems,
      sectors: [
        new Proxy(sector(1), {
          getOwnPropertyDescriptor() {
            throw new Error('hostile sector reflection detail');
          },
        }),
        sector(2),
      ],
    });

    expect(parsed?.graphic).toBeNull();
    expect(parsed?.facts.map(({ value }) => value)).toEqual(['200']);
    expect(parsed?.sectors.map(({ label }) => label)).toEqual(['Sector 2']);
  });

  it('returns null for malformed, empty, heading-only, and partial-media config', () => {
    const candidates: unknown[] = [
      null,
      undefined,
      true,
      'place',
      [],
      {},
      { title: 'Heading only' },
      { title: 'Partial graphic', graphic: { src: '/maps/place.svg' } },
      { title: 'Wrong optional types', eyebrow: 1, intro: [], facts: {}, sectors: 'x' },
    ];

    for (const candidate of candidates) {
      expect(() => parsePlaceConfig(candidate)).not.toThrow();
      expect(parsePlaceConfig(candidate)).toBeNull();
    }
  });
});

describe('renderPlace (#1833)', () => {
  it('renders complete semantic SSR markup with visible adjacent sources', () => {
    const html = markup({
      eyebrow: 'Why this region',
      title: 'Evidence rooted in place',
      intro: 'Every claim below carries its own source.',
      graphic: {
        src: '/maps/region.svg',
        alt: 'Regional star map',
        caption: 'A map of the configured region',
      },
      facts: [fact(1)],
      sectors: [sector(1)],
    });

    expect(html).toContain('<section aria-labelledby=');
    expect(html).toContain('<h2 id=');
    expect(html).toContain('Evidence rooted in place');
    expect(html).toContain('<figure');
    expect(html).toContain('src="/maps/region.svg"');
    expect(html).toContain('alt="Regional star map"');
    expect(html).toContain('<figcaption');
    expect(html).toContain('A map of the configured region');
    expect(html.match(/<ul/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('Verified measure 1');
    expect(html).toContain('Organization 1');
    expect(html).toContain(
      '>Fact source 1<span class="sr-only"> (opens in a new tab)</span></a>',
    );
    expect(html).toContain(
      '>Organization source 1<span class="sr-only"> (opens in a new tab)</span></a>',
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('renders a useful no-map fallback from sourced config without tenant defaults', () => {
    const html = renderToStaticMarkup(
      renderPlace(
        {
          siteName: 'Context-only tenant name',
          org: { location: 'Context-only location' },
        } as HomeRenderContext,
        {
          title: 'Literal configured title',
          facts: [fact(2)],
          sectors: [sector(3)],
        },
      ),
    );

    expect(html).toContain('Literal configured title');
    expect(html).toContain('Verified measure 2');
    expect(html).toContain('Sector 3');
    expect(html).not.toContain('<figure');
    expect(html).not.toContain('Context-only tenant name');
    expect(html).not.toContain('Context-only location');
  });

  it('renders nothing for empty, heading-only, or wholly invalid evidence', () => {
    expect(markup({})).toBe('');
    expect(markup({ title: 'Heading only' })).toBe('');
    expect(
      markup({
        title: 'Unsourced only',
        facts: [{ value: '42', label: 'Claim without a source' }],
        sectors: [{ label: 'Empty', organizations: [] }],
      }),
    ).toBe('');
  });

  it('gives repeated PLACE rows distinct IDs tied to their own headings', () => {
    const html = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        renderPlace({} as HomeRenderContext, {
          title: 'First place',
          facts: [fact(1)],
        }),
        renderPlace({} as HomeRenderContext, {
          title: 'Second place',
          sectors: [sector(2)],
        }),
      ),
    );
    const headingIds = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(
      (match) => match[1],
    );
    const labelledBy = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map(
      (match) => match[1],
    );

    expect(headingIds).toHaveLength(2);
    expect(new Set(headingIds).size).toBe(2);
    expect(labelledBy).toEqual(headingIds);
  });

  it('stays config-only and loader-free, with the map as its one client island', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/place.tsx'),
      'utf8',
    );
    const mapSource = readFileSync(
      join(process.cwd(), 'src/components/homepage/place-triangle-map.tsx'),
      'utf8',
    );
    // The section shell stays a server component; only the map is a client island,
    // and neither fetches data of its own.
    expect(mapSource).toMatch(/^['"]use client['"];?/m);
    expect(mapSource).not.toContain('fetch(');
    expect(mapSource).not.toContain('dangerouslySetInnerHTML');
    expect(mapSource).not.toContain('font-bold');
    const loaderSource = readFileSync(
      join(process.cwd(), 'src/lib/homepage-section-data.ts'),
      'utf8',
    );

    expect(source).toContain('aria-labelledby={headingId}');
    expect(source).toMatch(/<h2\s+id=\{headingId\}/);
    expect(source).not.toMatch(/^['"]use client['"];?/m);
    expect(source).not.toContain('fetch(');
    expect(source).not.toContain('import(');
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(source).not.toContain('<svg');
    expect(source).not.toContain('motion.');
    expect(source).not.toContain('animate-');
    expect(source).not.toContain('font-semibold');
    expect(source).not.toContain('font-bold');
    expect(source).not.toContain('border-t');
    expect(source).not.toContain('<style');
    expect(source).not.toMatch(/\sstyle=/);
    expect(source).toContain('bg-space-900');
    expect(source).toContain('max-w-prose');
    expect(loaderSource).not.toMatch(/\bPLACE\s*:/);
  });
});
