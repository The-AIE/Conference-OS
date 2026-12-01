/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '../helpers/component-render';
import {
  ACROSS_THE_TRIANGLE,
  LABEL_FONT_SIZE,
  LIGHT_HIT_RADIUS,
  MAP_HEIGHT,
  MAP_WIDTH,
  TRIANGLE_TOWNS,
  REGIONAL_HUB,
  defaultTown,
  mapViewBox,
  placeTownKey,
  project,
  townGroups,
  townLightRadius,
  townMarks,
  unplacedOrganizations,
} from '@/components/homepage/place-map';
import { parsePlaceConfig, renderPlace } from '@/components/homepage/place';
import {
  PlaceTriangleMap,
  type PlaceMapOrganization,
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

function mapOrg(
  id: string,
  name: string,
  townKey: string | null,
  extra: Partial<PlaceMapOrganization> = {},
): PlaceMapOrganization {
  return {
    id,
    name,
    townKey,
    townLabel: TRIANGLE_TOWNS.find((town) => town.key === townKey)?.label ?? null,
    description: null,
    aiNote: null,
    aiSourceHref: null,
    sourceLabel: `${name} site`,
    sourceHref: `https://${id}.example.com/`,
    ...extra,
  };
}

const SECTORS: PlaceMapSector[] = [
  {
    label: 'Finance',
    organizations: [
      mapOrg('0-0', 'First Citizens', 'raleigh', { description: 'A bank headquartered in Raleigh.' }),
      mapOrg('0-1', 'Fidelity Investments', 'rtp'),
      mapOrg('0-2', 'Pendo', 'raleigh'),
      mapOrg('0-3', 'SAS', 'cary'),
    ],
  },
  {
    label: 'Health',
    organizations: [
      mapOrg('1-0', 'IQVIA', 'durham', {
        description: 'Clinical research and health data, headquartered in Durham.',
        aiNote: 'Uses machine learning to find trial sites faster.',
        aiSourceHref: 'https://iqvia.example.com/ai',
      }),
      mapOrg('1-1', 'Labcorp', 'durham'),
      mapOrg('1-2', 'Unplaced Co', null),
    ],
  },
];

const CONFIG = {
  title: 'The AI future is being built in North Carolina.',
  sectors: [
    {
      label: 'Finance',
      organizations: [
        organization('First Citizens', 'Raleigh', { description: 'A bank headquartered in Raleigh.' }),
        organization('Fidelity Investments', 'Research Triangle Park'),
        organization('Pendo', 'Raleigh'),
        organization('SAS', 'Cary'),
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
        organization('Labcorp', 'Durham'),
        organization('Unplaced Co', 'Boston'),
      ],
    },
  ],
};

function hostFrom(html: string): HTMLDivElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

function lightRadius(host: ParentNode, townKey: string): number {
  const light = host.querySelector(`[data-place-light="${townKey}"]`);
  const visual = light?.querySelector('circle[fill="#66AAFF"]');
  return Number(visual?.getAttribute('r'));
}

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

  it('projects every town and the hub inside the map, the right way round', () => {
    for (const town of [...TRIANGLE_TOWNS, REGIONAL_HUB]) {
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
});

describe('PLACE town aggregation (#2098)', () => {
  const counted = [
    {
      organizations: [
        { townKey: 'durham' },
        { townKey: 'raleigh' },
        { townKey: 'raleigh' },
      ],
    },
    {
      organizations: [{ townKey: 'raleigh' }, { townKey: null }, { townKey: 'boston' }],
    },
  ];

  it('counts placed organizations per town for all and for each sector', () => {
    expect(townGroups(counted, 'all').map((group) => [group.townKey, group.count])).toEqual([
      ['raleigh', 3],
      ['durham', 1],
    ]);
    expect(townGroups(counted, 0).map((group) => [group.townKey, group.count])).toEqual([
      ['raleigh', 2],
      ['durham', 1],
    ]);
    expect(townGroups(counted, 1).map((group) => [group.townKey, group.count])).toEqual([['raleigh', 1]]);
    expect(unplacedOrganizations(counted, 'all')).toEqual([{ townKey: null }, { townKey: 'boston' }]);
    expect(unplacedOrganizations(counted, 0)).toEqual([]);
  });

  it('picks the largest town and breaks ties by TRIANGLE_TOWNS order', () => {
    const groups = townGroups(counted, 'all');
    expect(defaultTown(groups)).toBe('raleigh');
    // Durham is listed first and tied; Raleigh still wins because it is earlier on the map.
    expect(
      defaultTown([
        { townKey: 'durham', count: 4 },
        { townKey: 'chapel-hill', count: 4 },
        { townKey: 'raleigh', count: 4 },
      ]),
    ).toBe('raleigh');
    expect(defaultTown([])).toBeNull();
  });

  it('grows the light radius strictly with count and keeps equal counts equal', () => {
    expect(townLightRadius(1)).toBe(8);
    expect(townLightRadius(4)).toBe(11);
    expect(townLightRadius(4)).toBe(townLightRadius(4));
    expect(townLightRadius(9)).toBeGreaterThan(townLightRadius(4));
    expect(townLightRadius(4)).toBeGreaterThan(townLightRadius(3));
    expect(townLightRadius(0)).toBe(5);
  });

  it('keeps a normal map in the base frame and grows the frame so a huge light is not clipped', () => {
    const normal = townMarks(townGroups(SECTORS, 'all'));
    expect(mapViewBox(normal)).toBe(`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);

    const crowded = townMarks([{ townKey: 'durham', count: 96 }]);
    const [minX, minY, width, height] = mapViewBox(crowded).split(' ').map(Number);
    const mark = crowded[0];
    expect(mark.y - mark.r - 10 - LABEL_FONT_SIZE).toBeGreaterThanOrEqual(minY);
    expect(mark.x - Math.max(mark.r, LIGHT_HIT_RADIUS)).toBeGreaterThanOrEqual(minX);
    expect(mark.x + Math.max(mark.r, LIGHT_HIT_RADIUS)).toBeLessThanOrEqual(minX + width);
    expect(mark.y + Math.max(mark.r, LIGHT_HIT_RADIUS)).toBeLessThanOrEqual(minY + height);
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

describe('PLACE map render (#2098)', () => {
  it('server-renders one light and one path per town, with the default town open', () => {
    const html = renderToStaticMarkup(renderPlace({} as HomeRenderContext, CONFIG) as never);
    const host = hostFrom(html);
    const placed = townGroups(SECTORS, 'all');
    expect(html).toContain('data-place-map');
    expect(host.querySelectorAll('[data-place-light]')).toHaveLength(placed.length);
    expect(host.querySelectorAll('[data-place-path]')).toHaveLength(placed.length);
    expect(host.querySelector('[data-place-hub]')).not.toBeNull();
    expect(host.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(lightRadius(host, 'raleigh')).toBe(townLightRadius(2));
    expect(lightRadius(host, 'durham')).toBe(townLightRadius(2));
    expect(lightRadius(host, 'raleigh')).toBeGreaterThan(lightRadius(host, 'rtp'));
    expect(lightRadius(host, 'rtp')).toBe(lightRadius(host, 'cary'));

    const openTowns = [...host.querySelectorAll<HTMLDetailsElement>('details[data-place-town]')].filter((details) =>
      details.hasAttribute('open'),
    );
    expect(openTowns).toHaveLength(1);
    expect(openTowns[0].getAttribute('data-place-town')).toBe(defaultTown(placed));
    expect(openTowns[0].textContent).toContain('Raleigh');
    expect(openTowns[0].textContent).toContain('2 employers');

    const iqvia = host.querySelector('[data-place-organization="1-0"]');
    expect(iqvia?.closest('[data-place-town]')?.getAttribute('data-place-town')).toBe('durham');
    expect(iqvia?.textContent).toContain('Clinical research and health data, headquartered in Durham.');
    expect(iqvia?.textContent).toContain('Uses machine learning to find trial sites faster.');
    expect(iqvia?.querySelector('a[href="https://iqvia.example.com/ai"]')).not.toBeNull();
    expect(iqvia?.querySelector('a[href="https://iqvia.example.com/"]')).not.toBeNull();
    expect(host.querySelector('[data-place-organization="0-0"]')?.textContent).toContain(
      'A bank headquartered in Raleigh.',
    );

    expect(host.querySelector('h3')).toBeNull();
    for (const name of ['First Citizens', 'Fidelity Investments', 'IQVIA', 'Unplaced Co']) {
      const summary = [...host.querySelectorAll('summary')].find((node) => node.textContent?.includes(name));
      expect(summary, name).toBeDefined();
      expect(summary?.closest('[data-place-town]'), name).not.toBeNull();
    }
    expect(host.textContent).toContain(ACROSS_THE_TRIANGLE);
    expect(host.querySelector('[data-place-light="across"]')).toBeNull();
    expect(host.querySelector('[data-place-town="across"]')?.textContent).toContain('Unplaced Co');

    expect(html).toMatch(/aria-pressed="true"[^>]*>All<\/button>/);
    expect(html).not.toContain('stroke-dashoffset="1"');
    expect(html).not.toContain('scale(1.8)');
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

  it('filters by sector, dims excluded towns, and opens the filtered default', () => {
    const { container, getByRole } = render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
    fireEvent.click(getByRole('button', { name: 'Health' }));
    expect(getByRole('button', { name: 'Health' }).getAttribute('aria-pressed')).toBe('true');

    expect(container.querySelector('[data-place-town="raleigh"]')).toBeNull();
    expect(container.querySelector('[data-place-town="rtp"]')).toBeNull();
    expect(container.querySelector('[data-place-town="cary"]')).toBeNull();
    const durham = container.querySelector('[data-place-town="durham"]') as HTMLDetailsElement;
    expect(durham.open).toBe(true);
    expect(durham.textContent).toContain('2 employers');
    expect(container.querySelector('[data-place-town="across"]')?.textContent).toContain('Unplaced Co');

    for (const key of ['raleigh', 'rtp', 'cary']) {
      const light = container.querySelector(`[data-place-light="${key}"]`)!;
      expect(Number(light.getAttribute('opacity'))).toBeLessThanOrEqual(0.25);
      expect(light.getAttribute('pointer-events')).toBe('none');
    }
    expect(lightRadius(container, 'durham')).toBe(townLightRadius(2));
    expect(lightRadius(container, 'raleigh')).toBe(townLightRadius(0));
    expect(container.querySelector('[data-place-light="durham"]')?.getAttribute('data-selected')).toBe('true');
  });

  it('opens a town from its light and marks the light selected from the list', () => {
    const { container } = render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
    fireEvent.click(container.querySelector('[data-place-light="cary"]')!);
    expect((container.querySelector('[data-place-town="cary"]') as HTMLDetailsElement).open).toBe(true);
    expect((container.querySelector('[data-place-town="raleigh"]') as HTMLDetailsElement).open).toBe(false);
    expect(container.querySelector('[data-place-light="cary"]')?.getAttribute('data-selected')).toBe('true');

    const rtp = container.querySelector('[data-place-town="rtp"]') as HTMLDetailsElement;
    act(() => {
      rtp.open = true;
      rtp.dispatchEvent(new Event('toggle', { bubbles: true }));
    });
    expect(rtp.open).toBe(true);
    expect(container.querySelector('[data-place-light="rtp"]')?.getAttribute('data-selected')).toBe('true');
    expect((container.querySelector('[data-place-town="cary"]') as HTMLDetailsElement).open).toBe(false);
  });

  it('never lets the decorative selection ring take a click', () => {
    const { container } = render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
    const selected = container.querySelector('[data-place-light="raleigh"]')!;
    const ring = selected.querySelector('circle[stroke="#66AAFF"]');
    expect(ring).not.toBeNull();
    expect(ring!.getAttribute('pointer-events')).toBe('none');
    expect(selected.querySelector('circle[fill="transparent"]')?.getAttribute('r')).toBe(String(LIGHT_HIT_RADIUS));
  });

  it('scrolls to each clicked light once, and never replays it for a later list toggle', () => {
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scroll, configurable: true, writable: true });
    try {
      const { container } = render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
      fireEvent.click(container.querySelector('[data-place-light="raleigh"]')!);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.instances[0]).toBe(container.querySelector('[data-place-town="raleigh"]'));

      fireEvent.click(container.querySelector('[data-place-light="raleigh"]')!);
      expect(scroll).toHaveBeenCalledTimes(2);

      const other = container.querySelector('[data-place-town="rtp"]') as HTMLDetailsElement;
      act(() => {
        other.open = true;
        other.dispatchEvent(new Event('toggle', { bubbles: true }));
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
    return {
      animate,
      animation,
      enter: () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)),
    };
  }

  it('draws each town path to the hub once, when the map is first seen', () => {
    const { animate, animation, enter } = stubMotion(false);
    render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
    const motions = townGroups(SECTORS, 'all').length + 1;
    expect(animate).toHaveBeenCalledTimes(motions);
    expect(animation.play).not.toHaveBeenCalled();
    enter();
    expect(animation.play).toHaveBeenCalledTimes(motions);
  });

  it('never animates under reduced motion', () => {
    const { animate } = stubMotion(true);
    render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('place map marks', () => {
  const sectors: PlaceMapSector[] = [
    {
      label: 'Employers',
      organizations: [
        mapOrg('word', 'Fidelity', 'rtp', { sourceHref: 'https://www.fidelity.com/jobs' }),
        mapOrg('sym', 'Red Hat', 'raleigh', { sourceHref: 'https://redhat.com/about' }),
        mapOrg('plain', 'Plain Co', 'cary', { sourceHref: 'https://plain.example/about' }),
      ],
    },
  ];
  const marks = { 'fidelity.com': 'wordmark' as const, 'redhat.com': 'symbol' as const };

  function html(catalog: typeof marks | Record<string, never> = marks) {
    return renderToStaticMarkup(createElement(PlaceTriangleMap, { sectors, marks: catalog }));
  }

  it('shows the organization name when its wordmark fails to load', () => {
    const view = render(createElement(PlaceTriangleMap, { sectors, marks }));
    const nameSpan = (name: string) =>
      [...view.container.querySelectorAll('span')].find((node) => node.childElementCount === 0 && node.textContent === name);
    const image = view.container.querySelector('img[src="/org-marks/fidelity.com.svg"]');
    expect(image).not.toBeNull();
    expect(nameSpan('Fidelity')?.className).toContain('sr-only');
    fireEvent.error(image!);
    const shown = nameSpan('Fidelity');
    expect(shown?.className ?? '').not.toContain('sr-only');
    expect(shown?.className).toContain('text-white');
    expect(view.container.querySelector('img[src="/org-marks/fidelity.com.svg"]')).toBeNull();
    expect(nameSpan('Red Hat')?.className).not.toContain('sr-only');
  });

  it('shows a wordmark without a visible name and a symbol beside the name', () => {
    const rendered = html();
    expect(rendered).toContain('src="/org-marks/fidelity.com.svg"');
    expect(rendered).toContain('class="sr-only">Fidelity');
    expect(rendered).not.toContain('text-base font-medium text-white">Fidelity');
    expect(rendered).toContain('src="/org-marks/redhat.com.svg"');
    expect(rendered).toContain('text-base font-medium text-white">Red Hat');
    expect(rendered).not.toContain('sr-only">Red Hat');
    expect(rendered).toContain('text-base font-medium text-white">Plain Co');
    expect(rendered).not.toContain('/org-marks/plain.example.svg');
  });

  it('stays text when the catalog is empty', () => {
    const rendered = html({});
    expect(rendered).not.toContain('/org-marks/');
    expect(rendered).toContain('text-base font-medium text-white">Fidelity');
    expect(rendered).toContain('text-base font-medium text-white">Red Hat');
  });
});

it('marks a neutral regional hub instead of claiming a fictional venue at a real building', () => {
  expect(REGIONAL_HUB).toEqual({ label: 'Regional hub', lat: 35.95, lng: -78.76 });
  const html = renderToStaticMarkup(renderPlace({} as HomeRenderContext, CONFIG) as never);
  expect(hostFrom(html).textContent).toContain('Regional hub');
});

it('keeps the hub clear of every town hit target and lets RTP receive pointer clicks', () => {
  const hub = project(REGIONAL_HUB.lat, REGIONAL_HUB.lng);
  for (const town of TRIANGLE_TOWNS) {
    const point = project(town.lat, town.lng);
    expect(Math.hypot(hub.x - point.x, hub.y - point.y)).toBeGreaterThan(7 * Math.SQRT2 + LIGHT_HIT_RADIUS + 4);
  }
  const { container } = render(createElement(PlaceTriangleMap, { sectors: SECTORS }));
  expect(container.querySelector('[data-place-hub]')?.getAttribute('pointer-events')).toBe('none');
  expect(container.querySelector('[data-place-hub] + text')?.getAttribute('pointer-events')).toBe('none');
  fireEvent.click(container.querySelector('[data-place-light="rtp"] circle[fill="transparent"]')!);
  expect((container.querySelector('[data-place-town="rtp"]') as HTMLDetailsElement).open).toBe(true);
  expect(container.querySelector('[data-place-light="rtp"]')?.getAttribute('data-selected')).toBe('true');
});
