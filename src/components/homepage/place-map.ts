/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Geography for the PLACE map (#1983, #2098): the towns an organization can be
 * placed in, projected from real coordinates into the map's SVG space. One
 * light per town. Pure at render time, so the server and every browser put
 * each light at exactly the same point.
 */

export interface TriangleTown {
  readonly key: string;
  readonly label: string;
  /** Short label drawn on the map. */
  readonly mapLabel: string;
  readonly lat: number;
  readonly lng: number;
}

export const TRIANGLE_TOWNS = [
  { key: 'raleigh', label: 'Raleigh', mapLabel: 'Raleigh', lat: 35.7796, lng: -78.6382 },
  { key: 'durham', label: 'Durham', mapLabel: 'Durham', lat: 35.994, lng: -78.8986 },
  { key: 'chapel-hill', label: 'Chapel Hill', mapLabel: 'Chapel Hill', lat: 35.9132, lng: -79.0558 },
  { key: 'rtp', label: 'Research Triangle Park', mapLabel: 'RTP', lat: 35.8992, lng: -78.8636 },
  { key: 'morrisville', label: 'Morrisville', mapLabel: 'Morrisville', lat: 35.8235, lng: -78.8256 },
  { key: 'cary', label: 'Cary', mapLabel: 'Cary', lat: 35.7915, lng: -78.7811 },
  { key: 'apex', label: 'Apex', mapLabel: 'Apex', lat: 35.7327, lng: -78.8503 },
  { key: 'holly-springs', label: 'Holly Springs', mapLabel: 'Holly Springs', lat: 35.6513, lng: -78.8336 },
  { key: 'wake-forest', label: 'Wake Forest', mapLabel: 'Wake Forest', lat: 35.9799, lng: -78.5097 },
  { key: 'garner', label: 'Garner', mapLabel: 'Garner', lat: 35.7113, lng: -78.6142 },
  { key: 'clayton', label: 'Clayton', mapLabel: 'Clayton', lat: 35.6507, lng: -78.4564 },
] as const satisfies readonly TriangleTown[];

export type TriangleTownKey = (typeof TRIANGLE_TOWNS)[number]['key'];

/** The Raleigh Convention Center, where every light's path ends. */
export const VENUE = { label: 'Raleigh Convention Center', lat: 35.7727, lng: -78.6392 } as const;

const BOUNDS = { minLat: 35.61, maxLat: 36.04, minLng: -79.12, maxLng: -78.4 } as const;
const PADDING = 36;
/** Longitude degrees shrink by cos(latitude); fixed at the region's middle. */
const LONGITUDE_SCALE = 0.8107;

export const MAP_WIDTH = 640;
const INNER_WIDTH = MAP_WIDTH - PADDING * 2;
const SPAN_X = (BOUNDS.maxLng - BOUNDS.minLng) * LONGITUDE_SCALE;
const SPAN_Y = BOUNDS.maxLat - BOUNDS.minLat;
const INNER_HEIGHT = Math.round((INNER_WIDTH * SPAN_Y) / SPAN_X);
export const MAP_HEIGHT = INNER_HEIGHT + PADDING * 2;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function project(lat: number, lng: number): { x: number; y: number } {
  return {
    x: round1(PADDING + (((lng - BOUNDS.minLng) * LONGITUDE_SCALE) / SPAN_X) * INNER_WIDTH),
    y: round1(PADDING + ((BOUNDS.maxLat - lat) / SPAN_Y) * INNER_HEIGHT),
  };
}

// A Map, not an object literal: organizer text like "constructor" or
// "__proto__" must never resolve through the prototype chain.
const TOWN_ALIASES: ReadonlyMap<string, TriangleTownKey> = new Map([
  ['research triangle park', 'rtp'],
  ['research triangle', 'rtp'],
  ['rtp', 'rtp'],
]);

/** Accepts a town key or label in any case ("Chapel Hill", "chapel-hill", "RTP"). */
export function placeTownKey(value: unknown): TriangleTownKey | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/\s+/gu, ' ');
  if (!normalized) return null;
  const alias = TOWN_ALIASES.get(normalized);
  if (alias) return alias;
  const town = TRIANGLE_TOWNS.find(
    (candidate) =>
      candidate.key === normalized.replace(/ /gu, '-') ||
      candidate.label.toLowerCase() === normalized,
  );
  return town ? town.key : null;
}

export function triangleTown(
  key: string | null | undefined,
): (typeof TRIANGLE_TOWNS)[number] | null {
  return TRIANGLE_TOWNS.find((town) => town.key === key) ?? null;
}

/**
 * Transparent pointer target on a town light. The 44px targets are the town
 * summaries beside the map: Raleigh and the venue are only a few units apart,
 * so a CSS-sized hit circle on the light would cover the venue.
 */
export const LIGHT_HIT_RADIUS = 9;

/** Organizations with no Triangle town, listed last and drawn with no light. */
export const ACROSS_THE_TRIANGLE = 'Across the Triangle';
export const ACROSS_TOWN_KEY = 'across';

/** `'all'` or a sector index. */
export type PlaceTownFilter = number | 'all';

export interface TownGroup<T> {
  readonly townKey: TriangleTownKey;
  readonly label: string;
  readonly count: number;
  readonly organizations: readonly T[];
}

/**
 * One group per town that has at least one placed organization under `filter`,
 * in `TRIANGLE_TOWNS` order. Unplaced organizations are not included.
 */
export function townGroups<T extends { townKey: string | null }>(
  sectors: readonly { organizations: readonly T[] }[],
  filter: PlaceTownFilter,
): TownGroup<T>[] {
  const buckets = new Map<TriangleTownKey, T[]>();
  sectors.forEach((sector, sectorIndex) => {
    if (filter !== 'all' && filter !== sectorIndex) return;
    for (const organization of sector.organizations) {
      const town = triangleTown(organization.townKey);
      if (!town) continue;
      const list = buckets.get(town.key) ?? [];
      list.push(organization);
      buckets.set(town.key, list);
    }
  });

  const groups: TownGroup<T>[] = [];
  for (const town of TRIANGLE_TOWNS) {
    const organizations = buckets.get(town.key);
    if (!organizations || organizations.length === 0) continue;
    groups.push({
      townKey: town.key,
      label: town.label,
      count: organizations.length,
      organizations,
    });
  }
  return groups;
}

/** Organizations whose town is missing or not on the Triangle, in source order. */
export function unplacedOrganizations<T extends { townKey: string | null }>(
  sectors: readonly { organizations: readonly T[] }[],
  filter: PlaceTownFilter,
): T[] {
  const unplaced: T[] = [];
  sectors.forEach((sector, sectorIndex) => {
    if (filter !== 'all' && filter !== sectorIndex) return;
    for (const organization of sector.organizations) {
      if (!triangleTown(organization.townKey)) unplaced.push(organization);
    }
  });
  return unplaced;
}

/**
 * The town to open first: the largest count, ties broken by `TRIANGLE_TOWNS`
 * order (earlier wins), independent of the input order.
 */
export function defaultTown(
  groups: readonly { townKey: string; count: number }[],
): string | null {
  let best: { townKey: string; count: number } | null = null;
  let bestOrder = Number.POSITIVE_INFINITY;
  for (const group of groups) {
    const order = TRIANGLE_TOWNS.findIndex((town) => town.key === group.townKey);
    const rank = order === -1 ? Number.POSITIVE_INFINITY : order;
    if (
      best === null ||
      group.count > best.count ||
      (group.count === best.count && rank < bestOrder)
    ) {
      best = group;
      bestOrder = rank;
    }
  }
  return best ? best.townKey : null;
}

/** Visual radius of a town light. Monotonic in `count`; equal counts share `r`. */
export function townLightRadius(count: number): number {
  return 5 + 3 * Math.sqrt(Math.max(0, count));
}

export interface TownMark {
  readonly key: TriangleTownKey;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** One mark per group, at the town's projected center, sized by its count. */
export function townMarks(
  groups: readonly { townKey: string; count: number }[],
): TownMark[] {
  const marks: TownMark[] = [];
  for (const group of groups) {
    const town = triangleTown(group.townKey);
    if (!town) continue;
    const point = project(town.lat, town.lng);
    marks.push({
      key: town.key,
      label: town.mapLabel,
      x: point.x,
      y: point.y,
      r: townLightRadius(group.count),
    });
  }
  return marks;
}

/** Town labels are drawn at this size, in SVG units. */
export const LABEL_FONT_SIZE = 14;

/**
 * The drawing's viewBox: the base map, grown only when a light, its hit
 * target, or its label would clip an edge. A typical config stays exactly
 * `0 0 MAP_WIDTH MAP_HEIGHT`.
 */
export function mapViewBox(marks: readonly TownMark[]): string {
  let minX = 0;
  let minY = 0;
  let maxX = MAP_WIDTH;
  let maxY = MAP_HEIGHT;
  for (const mark of marks) {
    const reach = Math.max(mark.r, LIGHT_HIT_RADIUS) + 4;
    // Uppercase, letter-spaced labels run about 11 units a character.
    const halfWidth = (mark.label.length * 11) / 2 + 4;
    const labelTop = mark.y - mark.r - 10 - LABEL_FONT_SIZE;
    minX = Math.min(minX, mark.x - Math.max(reach, halfWidth));
    maxX = Math.max(maxX, mark.x + Math.max(reach, halfWidth));
    minY = Math.min(minY, labelTop - 4);
    maxY = Math.max(maxY, mark.y + reach);
  }
  return [minX, minY, maxX - minX, maxY - minY].map(round1).join(' ');
}

/** Raleigh, Durham, Chapel Hill: the triangle the region is named for. */
export function triangleOutline(): string {
  return (['raleigh', 'durham', 'chapel-hill'] as const)
    .map((key) => {
      const town = triangleTown(key)!;
      const point = project(town.lat, town.lng);
      return `${point.x},${point.y}`;
    })
    .join(' ');
}
