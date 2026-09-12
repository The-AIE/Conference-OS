/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '../helpers/component-render';
import {
  LABEL_FONT_SIZE,
  LIGHT_HIT_RADIUS,
  MAP_HEIGHT,
  MAP_WIDTH,
  SPIRAL_SPACING,
  TRIANGLE_TOWNS,
  VENUE,
  lightOffset,
  mapViewBox,
  placeLights,
  placeTownKey,
  project,
  type MapLight,
} from '@/components/homepage/place-map';
import { parsePlaceConfig, renderPlace } from '@/components/homepage/place';
import {
  PlaceTriangleMap,
  type PlaceMapSector,
} from '@/components/homepage/place-triangle-map';
import type { HomeRenderContext } from '@/components/homepage-renderers';

function organization(name: string, town: string | undefined, extra: Record<string, unknown> = {}) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    name,
    sourceLabel: `${name} site`,
    sourceHref: `https://${slug}.example.com/`,
    ...(town === undefined ? {} : { town }),
    ...extra,
  };
}

const CONFIG = {
  title: 'The AI future is being built in North Carolina.',
  sectors: [
    {
      label: 'Finance',
      organizations: [
        organization('First Citizens', 'Raleigh', { description: 'A bank headquartered in Raleigh.' }),
        organization('Fidelity Investments', 'Research Triangle Park'),
      ],
    },
    {
      label: 'Health',
      organizations: [
        organization('IQVIA', 'durham', {
          description: 'Clinical research and health data, headquartered in Durham.',
          aiNote: 'Uses machine learning to find trial sites faster.',
          aiSourceHref: 'https://iqvia.example.com/ai',
        }),
        organization('Unplaced Co', 'Boston'),
      ],
    },
  ],
};

function mapSectors(): PlaceMapSector[] {
  const parsed = parsePlaceConfig(CONFIG)!;
  return parsed.sectors.map((sector, sectorIndex) => ({
    label: sector.label,
    organizations: sector.organizations.map((item, index) => ({
      id: `${sectorIndex}-${index}`,
      name: item.name,
      townKey: item.town ?? null,
      townLabel: TRIANGLE_TOWNS.find((town) => town.key === item.town)?.label ?? null,
      description: item.description ?? null,
      aiNote: item.aiNote ?? null,
      aiSourceHref: item.aiSourceHref ?? null,
      sourceLabel: item.sourceLabel,
      sourceHref: item.sourceHref,
    })),
  }));
}

/** The smallest distance between any two lights. */
function closestPair(points: ReadonlyArray<readonly [number, number]>): number {
  let closest = Infinity;
  for (let a = 0; a < points.length; a += 1) {
    for (let b = a + 1; b < points.length; b += 1) {
      closest = Math.min(closest, Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]));
    }
  }
  return closest;
}

const coordinates = (lights: readonly MapLight[]) => lights.map((light) => [light.x, light.y] as const);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PLACE map geography (#1983)', () => {
  it('accepts a town key or label in any case and rejects towns off the map', () => {
    expect(placeTownKey('Chapel Hill')).toBe('chapel-hill');
    expect(placeTownKey('chapel-hill')).toBe('chapel-hill');
    expect(placeTownKey(' RTP ')).toBe('rtp');
    expect(placeTownKey('Research Triangle Park')).toBe('rtp');
    expect(placeTownKey('Boston')).toBeNull();
    expect(placeTownKey('')).toBeNull();
    expect(placeTownKey(42)).toBeNull();
  });

  it('never resolves a town through the prototype chain', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(placeTownKey(name), name).toBeNull();
    }
    const parsed = parsePlaceConfig({
      title: 'Place',
      sectors: [{ label: 'One', organizations: [organization('Hostile', 'constructor'), organization('Proto', '__proto__')] }],
    })!;
    expect(parsed.sectors[0].organizations.map((item) => item.town)).toEqual([undefined, undefined]);
  });

  it('projects every town and the venue inside the map, the right way round', () => {
    for (const town of [...TRIANGLE_TOWNS, VENUE]) {
      const point = project(town.lat, town.lng);
      expect(point.x).toBeGreaterThan(0);
      expect(point.x).toBeLessThan(MAP_WIDTH);
      expect(point.y).toBeGreaterThan(0);
      expect(point.y).toBeLessThan(MAP_HEIGHT);
    }
    const at = (key: string) => {
      const town = TRIANGLE_TOWNS.find((candidate) => candidate.key === key)!;
      return project(town.lat, town.lng);
    };
    expect(at('durham').y).toBeLessThan(at('raleigh').y);
    expect(at('chapel-hill').x).toBeLessThan(at('durham').x);
    expect(at('holly-springs').y).toBeGreaterThan(at('cary').y);
  });

  it('spreads a town’s lights without collisions, deterministically', () => {
    expect(lightOffset(0, 2)).not.toEqual(lightOffset(1, 2));
    const fourteen = Array.from({ length: 14 }, (_, index) => lightOffset(index, 14).join(','));
    expect(new Set(fourteen).size).toBe(14);
    expect(lightOffset(3, 5)).toEqual(lightOffset(3, 5));
  });

  it('gives every light its own click target at any accepted count', () => {
    // Eight sectors of twelve organizations is the parser's ceiling, all in one town.
    const most = Array.from({ length: 96 }, (_, index) => lightOffset(index, 96));
    expect(new Set(most.map((offset) => offset.join(','))).size).toBe(96);
    expect(closestPair(most)).toBeGreaterThanOrEqual(SPIRAL_SPACING);
  });

  it('keeps lights in neighboring towns from sharing a click target', () => {
    // Two in Morrisville and seven in Cary once put two lights 8.8 units apart.
    const neighbors = placeLights([
      ...Array.from({ length: 2 }, (_, index) => ({ id: `m${index}`, sectorIndex: 0, townKey: 'morrisville' })),
      ...Array.from({ length: 7 }, (_, index) => ({ id: `c${index}`, sectorIndex: 1, townKey: 'cary' })),
    ]);
    expect(neighbors.lights).toHaveLength(9);
    expect(closestPair(coordinates(neighbors.lights))).toBeGreaterThanOrEqual(SPIRAL_SPACING);

    const everywhere = placeLights(
      TRIANGLE_TOWNS.flatMap((town) =>
        Array.from({ length: 9 }, (_, index) => ({ id: `${town.key}-${index}`, sectorIndex: 0, townKey: town.key })),
      ),
    );
    expect(everywhere.lights).toHaveLength(TRIANGLE_TOWNS.length * 9);
    expect(closestPair(coordinates(everywhere.lights))).toBeGreaterThanOrEqual(SPIRAL_SPACING);
    expect(placeLights(everywhere.lights.map((light) => ({ ...light }))).lights).toEqual(everywhere.lights);
  });

  it('keeps the base frame for a normal map and grows it so crowded towns never clip', () => {
    const normal = placeLights([
      { id: 'a', sectorIndex: 0, townKey: 'raleigh' },
      { id: 'b', sectorIndex: 0, townKey: 'cary' },
      { id: 'c', sectorIndex: 0, townKey: 'durham' },
    ]);
    expect(mapViewBox(normal.lights, normal.towns)).toBe(`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);

    // Eight sectors of twelve, all in Durham near the top edge: the parser's ceiling.
    const crowded = placeLights(
      Array.from({ length: 96 }, (_, index) => ({ id: `d${index}`, sectorIndex: index % 8, townKey: 'durham' })),
    );
    const [minX, minY, width, height] = mapViewBox(crowded.lights, crowded.towns).split(' ').map(Number);
    for (const light of crowded.lights) {
      expect(light.x - LIGHT_HIT_RADIUS).toBeGreaterThanOrEqual(minX);
      expect(light.y - LIGHT_HIT_RADIUS).toBeGreaterThanOrEqual(minY);
      expect(light.x + LIGHT_HIT_RADIUS).toBeLessThanOrEqual(minX + width);
      expect(light.y + LIGHT_HIT_RADIUS).toBeLessThanOrEqual(minY + height);
    }
    const durham = crowded.towns.find((town) => town.key === 'durham')!;
    expect(durham.y - durham.ringRadius - 10 - LABEL_FONT_SIZE).toBeGreaterThanOrEqual(minY);

    // Clayton sits near the right and bottom edges, where only its lights can push the frame out.
    const edge = placeLights(
      Array.from({ length: 96 }, (_, index) => ({ id: `c${index}`, sectorIndex: 0, townKey: 'clayton' })),
    );
    const [edgeMinX, edgeMinY, edgeWidth, edgeHeight] = mapViewBox(edge.lights, edge.towns).split(' ').map(Number);
    expect(edgeMinX + edgeWidth).toBeGreaterThan(MAP_WIDTH);
    expect(edgeMinY + edgeHeight).toBeGreaterThan(MAP_HEIGHT);
    for (const light of edge.lights) {
      expect(light.x + LIGHT_HIT_RADIUS).toBeLessThanOrEqual(edgeMinX + edgeWidth);
      expect(light.y + LIGHT_HIT_RADIUS).toBeLessThanOrEqual(edgeMinY + edgeHeight);
    }
  });

  it('places only organizations with a known town and lifts a crowded town’s label', () => {
    const crowded = Array.from({ length: 9 }, (_, index) => ({ id: `r${index}`, sectorIndex: 0, townKey: 'raleigh' }));
    const { lights, towns } = placeLights([
      ...crowded,
      { id: 'd', sectorIndex: 1, townKey: 'durham' },
      { id: 'x', sectorIndex: 1, townKey: null },
      { id: 'y', sectorIndex: 1, townKey: 'boston' },
    ]);
    expect(lights.map((light) => light.id)).toEqual([...crowded.map((item) => item.id), 'd']);
    const raleigh = towns.find((town) => town.key === 'raleigh')!;
    const durham = towns.find((town) => town.key === 'durham')!;
    expect(durham.ringRadius).toBe(22);
    expect(raleigh.ringRadius).toBeGreaterThan(durham.ringRadius);
    for (const light of lights.filter((item) => item.townKey === 'raleigh')) {
      // Coordinates are rounded to 0.1, so compare at that precision.
      expect(light.y).toBeGreaterThanOrEqual(raleigh.y - raleigh.ringRadius - 0.05);
    }
  });
});

describe('PLACE organization fields for the map (#1983)', () => {
  it('normalizes the town, keeps sourced text, and leaves directory rows unchanged', () => {
    const parsed = parsePlaceConfig({
      title: 'Place',
      sectors: [
        {
          label: 'Mixed',
          organizations: [
            organization('Directory Only', undefined),
            organization('Mapped', 'Morrisville', { description: '  Builds PCs here.  ' }),
            organization('Too Long', 'Cary', { description: 'x'.repeat(321) }),
            organization('Unsourced AI', 'Apex', { aiNote: 'Claims an AI program.' }),
            organization('Insecure AI source', 'Apex', { aiNote: 'Claims an AI program.', aiSourceHref: 'http://example.com/ai' }),
            organization('Off the map', 'Boston'),
          ],
        },
      ],
    })!;
    const [directory, mapped, tooLong, unsourced, insecure, offMap] = parsed.sectors[0].organizations;
    expect(directory).toEqual({ name: 'Directory Only', sourceLabel: 'Directory Only site', sourceHref: 'https://directory-only.example.com/' });
    expect(mapped).toMatchObject({ town: 'morrisville', description: 'Builds PCs here.' });
    expect(tooLong.description).toBeUndefined();
    expect(unsourced.aiNote).toBeUndefined();
    expect(insecure.aiNote).toBeUndefined();
    expect(offMap.town).toBeUndefined();
    expect(offMap.name).toBe('Off the map');
  });
});

describe('PLACE map render (#1983)', () => {
  it('server-renders the lit map, the chips, and every organization with its sourced text', () => {
    const html = renderToStaticMarkup(renderPlace({} as HomeRenderContext, CONFIG) as never);
    expect(html).toContain('data-place-map');
    expect(html).toMatch(/<svg[^>]*role="img"/);
    expect(html).toContain('3 organizations in 3 towns');
    expect(html.match(/data-place-light=/g)).toHaveLength(3);
    expect(html.match(/data-place-path/g)).toHaveLength(3);
    for (const name of ['First Citizens', 'Fidelity Investments', 'IQVIA', 'Unplaced Co']) {
      expect(html).toContain(`>${name}</span>`);
    }
    expect(html).toContain('Clinical research and health data, headquartered in Durham.');
    expect(html).toContain('Uses machine learning to find trial sites faster.');
    expect(html).toContain('href="https://iqvia.example.com/ai"');
    expect(html).toMatch(/<details[^>]*data-place-organization="0-0"[^>]*open/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>All<\/button>/);
    expect(html).not.toContain('font-bold');
  });

  it('keeps the directory when fewer than three organizations have a town', () => {
    const html = renderToStaticMarkup(
      renderPlace({} as HomeRenderContext, {
        title: 'Sparse',
        sectors: [{ label: 'One', organizations: [organization('A', 'Raleigh'), organization('B', 'Durham'), organization('C', undefined)] }],
      }) as never,
    );
    expect(html).not.toContain('data-place-map');
    expect(html).toContain('>A site<span class="sr-only"> (opens in a new tab)</span></a>');
  });

  it('filters by sector and opens an organization from its light', () => {
    const { container, getByRole } = render(createElement(PlaceTriangleMap, { sectors: mapSectors() }));
    fireEvent.click(getByRole('button', { name: 'Health' }));
    expect(getByRole('button', { name: 'Health' }).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-place-organization="0-0"]')).toBeNull();
    expect((container.querySelector('[data-place-organization="1-0"]') as HTMLDetailsElement).open).toBe(true);

    fireEvent.click(getByRole('button', { name: 'All' }));
    fireEvent.click(container.querySelector('[data-place-light="0-1"]')!);
    expect((container.querySelector('[data-place-organization="0-1"]') as HTMLDetailsElement).open).toBe(true);
    expect((container.querySelector('[data-place-organization="1-0"]') as HTMLDetailsElement).open).toBe(false);
  });

  it('never lets the decorative selection ring take a click', () => {
    const { container } = render(createElement(PlaceTriangleMap, { sectors: mapSectors() }));
    const selected = container.querySelector('[data-place-light="0-0"]')!;
    const ring = selected.querySelector('circle[stroke="#66AAFF"]');
    expect(ring).not.toBeNull();
    expect(ring!.getAttribute('pointer-events')).toBe('none');
  });

  it('scrolls to each clicked light once, and never replays it for a later list toggle', () => {
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scroll, configurable: true, writable: true });
    try {
      const { container } = render(createElement(PlaceTriangleMap, { sectors: mapSectors() }));
      // "0-0" starts selected; clicking its light must still bring it into view.
      fireEvent.click(container.querySelector('[data-place-light="0-0"]')!);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.instances[0]).toBe(container.querySelector('[data-place-organization="0-0"]'));

      fireEvent.click(container.querySelector('[data-place-light="0-0"]')!);
      expect(scroll).toHaveBeenCalledTimes(2);

      // Opening another organization from the list is not a scroll request.
      const other = container.querySelector('[data-place-organization="0-1"]') as HTMLDetailsElement;
      act(() => {
        other.open = true;
        other.dispatchEvent(new Event('toggle'));
      });
      expect(other.open).toBe(true);
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  function stubMotion(reduced: boolean) {
    const animation = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn() };
    const animate = vi.fn(() => animation);
    Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true, writable: true });
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    let callback: IntersectionObserverCallback = () => undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      vi.fn(function (this: unknown, cb: IntersectionObserverCallback) {
        callback = cb;
        return { observe: vi.fn(), disconnect: vi.fn() };
      }),
    );
    return { animate, animation, enter: () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)) };
  }

  it('draws each path to the venue once, when the map is first seen', () => {
    const { animate, animation, enter } = stubMotion(false);
    render(createElement(PlaceTriangleMap, { sectors: mapSectors() }));
    expect(animate).toHaveBeenCalledTimes(4);
    expect(animation.play).not.toHaveBeenCalled();
    enter();
    expect(animation.play).toHaveBeenCalledTimes(4);
  });

  it('never animates under reduced motion', () => {
    const { animate } = stubMotion(true);
    render(createElement(PlaceTriangleMap, { sectors: mapSectors() }));
    expect(animate).not.toHaveBeenCalled();
  });
});
