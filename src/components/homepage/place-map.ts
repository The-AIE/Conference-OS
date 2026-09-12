/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Geography for the PLACE map, "The Triangle, lit" (#1983): the towns an
 * organization can be placed in, projected from real coordinates into the
 * map's SVG space. Pure and trig-free at render time, so the server and every
 * browser put each light at exactly the same point.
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

export function triangleTown(key: string | null | undefined): TriangleTown | null {
  return TRIANGLE_TOWNS.find((town) => town.key === key) ?? null;
}

/**
 * Fixed offsets around a town for its lights: seven on an inner ring, seven on
 * an outer ring turned half a step. A table, not trigonometry, so the SVG
 * attributes are identical wherever they are computed.
 */
const LIGHT_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -22], [17.2, -13.7], [21.4, 4.9], [9.5, 19.8], [-9.5, 19.8], [-21.4, 4.9], [-17.2, -13.7],
  [16.5, -34.2], [37, -8.5], [29.7, 23.7], [0, 38], [-29.7, 23.7], [-37, -8.5], [-16.5, -34.2],
];
const INNER_RING = 7;
/**
 * The closest two lights may sit, anywhere on the map: twice the light's
 * click-target radius, so no light's target covers another's.
 */
export const SPIRAL_SPACING = 18;
export const LIGHT_HIT_RADIUS = SPIRAL_SPACING / 2;

/**
 * Beyond the two fixed rings, an integer square spiral around the town: ring
 * `r` walks its 8r cells top, right, bottom, left. Distinct for any count and
 * still trig-free.
 */
function spiralOffset(step: number): readonly [number, number] {
  let remaining = step;
  for (let ring = 1; ; ring += 1) {
    const side = 2 * ring;
    if (remaining < 4 * side) {
      const [x, y] =
        remaining < side
          ? [-ring + remaining, -ring]
          : remaining < 2 * side
            ? [ring, -ring + (remaining - side)]
            : remaining < 3 * side
              ? [ring - (remaining - 2 * side), ring]
              : [-ring, ring - (remaining - 3 * side)];
      return [x * SPIRAL_SPACING, y * SPIRAL_SPACING];
    }
    remaining -= 4 * side;
  }
}

/** Spread `count` lights evenly: a town with two lights uses opposite slots, not neighbors. */
export function lightOffset(index: number, count: number): readonly [number, number] {
  if (count <= INNER_RING) {
    return LIGHT_OFFSETS[Math.floor((index * INNER_RING) / count)];
  }
  if (count <= LIGHT_OFFSETS.length) return LIGHT_OFFSETS[index];
  return spiralOffset(index);
}

/** A light's preferred slot first, then every ring slot, then the spiral outward. */
function* candidateOffsets(index: number, count: number): Generator<readonly [number, number]> {
  yield lightOffset(index, count);
  yield* LIGHT_OFFSETS;
  for (let step = 0; ; step += 1) yield spiralOffset(step);
}

export interface MapLight {
  readonly id: string;
  readonly sectorIndex: number;
  readonly townKey: TriangleTownKey;
  readonly x: number;
  readonly y: number;
}

export interface MapTown {
  readonly key: TriangleTownKey;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  /** How far above the town its highest light sits, so the label clears it. */
  readonly ringRadius: number;
}

/**
 * Lights for every organization with a known town, grouped around that town.
 * Each light takes the first candidate slot that keeps it `SPIRAL_SPACING`
 * from every light already placed, in any town, so neighboring towns such as
 * Cary and Morrisville never share a click target.
 */
export function placeLights(
  organizations: ReadonlyArray<{ id: string; sectorIndex: number; townKey: string | null }>,
): { lights: MapLight[]; towns: MapTown[] } {
  const byTown = new Map<TriangleTownKey, Array<{ id: string; sectorIndex: number }>>();
  for (const organization of organizations) {
    const town = triangleTown(organization.townKey);
    if (!town) continue;
    const key = town.key as TriangleTownKey;
    const list = byTown.get(key) ?? [];
    list.push({ id: organization.id, sectorIndex: organization.sectorIndex });
    byTown.set(key, list);
  }

  const minimumSquared = SPIRAL_SPACING * SPIRAL_SPACING;
  const lights: MapLight[] = [];
  const towns: MapTown[] = [];
  for (const town of TRIANGLE_TOWNS) {
    const members = byTown.get(town.key);
    if (!members) continue;
    const center = project(town.lat, town.lng);
    let highest = center.y;
    members.forEach((member, index) => {
      for (const [dx, dy] of candidateOffsets(index, members.length)) {
        const x = round1(center.x + dx);
        const y = round1(center.y + dy);
        const clear = lights.every(
          (placed) => (placed.x - x) * (placed.x - x) + (placed.y - y) * (placed.y - y) >= minimumSquared,
        );
        if (!clear) continue;
        lights.push({ id: member.id, sectorIndex: member.sectorIndex, townKey: town.key, x, y });
        highest = Math.min(highest, y);
        break;
      }
    });
    towns.push({
      key: town.key,
      label: town.mapLabel,
      x: center.x,
      y: center.y,
      ringRadius: round1(Math.max(0, center.y - highest) + LIGHT_HIT_RADIUS - 9),
    });
  }
  return { lights, towns };
}

/** Town labels are drawn at this size, in SVG units. */
export const LABEL_FONT_SIZE = 14;

/**
 * The drawing's viewBox: the base map, grown only when a crowded town pushes a
 * light, its click target, or its label past an edge, so nothing is clipped.
 * A typical config stays exactly `0 0 MAP_WIDTH MAP_HEIGHT`.
 */
export function mapViewBox(lights: readonly MapLight[], towns: readonly MapTown[]): string {
  const margin = LIGHT_HIT_RADIUS + 4;
  let minX = 0;
  let minY = 0;
  let maxX = MAP_WIDTH;
  let maxY = MAP_HEIGHT;
  for (const light of lights) {
    minX = Math.min(minX, light.x - margin);
    minY = Math.min(minY, light.y - margin);
    maxX = Math.max(maxX, light.x + margin);
    maxY = Math.max(maxY, light.y + margin);
  }
  for (const town of towns) {
    // Uppercase, letter-spaced labels run about 11 units a character; anchored at the middle.
    const halfWidth = (town.label.length * 11) / 2 + 4;
    const baseline = town.y - town.ringRadius - 10;
    minX = Math.min(minX, town.x - halfWidth);
    maxX = Math.max(maxX, town.x + halfWidth);
    minY = Math.min(minY, baseline - LABEL_FONT_SIZE - 4);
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
