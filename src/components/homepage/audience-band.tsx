/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { prisma } from '@/lib/db';
import type { SectionDataLoader } from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';

const FEATURED_EVENT_TRACK_COUNT = 'FEATURED_EVENT_TRACK_COUNT' as const;

interface AudienceBandLiteralTile {
  value: string;
  metric?: never;
  label: string;
  source: string;
}

interface AudienceBandMetricTile {
  value?: never;
  metric: typeof FEATURED_EVENT_TRACK_COUNT;
  label: string;
  source: string;
}

export type AudienceBandTile =
  | AudienceBandLiteralTile
  | AudienceBandMetricTile;

export interface AudienceBandConfig {
  anchor: string;
  tiles: AudienceBandTile[];
}

export interface AudienceProofMetrics {
  FEATURED_EVENT_TRACK_COUNT: number;
}

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    audienceProofMetrics?: Readonly<AudienceProofMetrics>;
  }
}

interface ResolvedAudienceBandTile {
  value: string;
  label: string;
  source: string;
}

const MAX_TILES = 12;
const MISSING = Symbol('missing-own-property');
const log = createLogger('homepage-audience-band');

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  try {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

function readOwn(
  value: object,
  key: PropertyKey,
): unknown | typeof MISSING {
  try {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return MISSING;
    return Reflect.get(value, key);
  } catch {
    return MISSING;
  }
}

function hasOwn(value: object, key: PropertyKey): boolean | null {
  try {
    return Object.prototype.hasOwnProperty.call(value, key);
  } catch {
    return null;
  }
}

function readOwnNonEmptyString(
  value: object,
  key: PropertyKey,
): string | null {
  const candidate = readOwn(value, key);
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseTile(value: unknown): AudienceBandTile | null {
  if (!isRecord(value)) return null;

  const hasValue = hasOwn(value, 'value');
  const hasMetric = hasOwn(value, 'metric');
  if (hasValue === null || hasMetric === null || hasValue === hasMetric) {
    return null;
  }

  const label = readOwnNonEmptyString(value, 'label');
  const source = readOwnNonEmptyString(value, 'source');
  if (!label || !source) return null;

  if (hasValue) {
    const rawValue = readOwn(value, 'value');
    if (typeof rawValue !== 'string') return null;
    const tileValue = rawValue.trim();
    if (!tileValue) return null;
    return { value: tileValue, label, source };
  }

  const rawMetric = readOwn(value, 'metric');
  if (rawMetric !== FEATURED_EVENT_TRACK_COUNT) return null;
  return { metric: FEATURED_EVENT_TRACK_COUNT, label, source };
}

function parseTiles(value: unknown): AudienceBandTile[] {
  try {
    if (!Array.isArray(value)) return [];
    const length = readOwn(value, 'length');
    if (
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      return [];
    }

    const tiles: AudienceBandTile[] = [];
    for (let index = 0; index < length && tiles.length < MAX_TILES; index += 1) {
      const candidate = readOwn(value, index);
      if (candidate === MISSING) continue;
      const tile = parseTile(candidate);
      if (tile) tiles.push(tile);
    }
    return tiles;
  } catch {
    return [];
  }
}

export function parseAudienceBandConfig(
  config: unknown,
): AudienceBandConfig | null {
  if (!isRecord(config)) return null;

  const anchor = readOwnNonEmptyString(config, 'anchor');
  const tilesValue = readOwn(config, 'tiles');
  if (!anchor || tilesValue === MISSING) return null;

  const tiles = parseTiles(tilesValue);
  return tiles.length > 0 ? { anchor, tiles } : null;
}

function AudienceBandSection({
  anchor,
  tiles,
}: {
  anchor: string;
  tiles: readonly ResolvedAudienceBandTile[];
}) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="bg-space-900 py-24 sm:py-32"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <h2
          id={headingId}
          className="max-w-4xl text-balance text-4xl font-medium text-white sm:text-6xl"
        >
          {anchor}
        </h2>

        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((tile, index) => (
            <li
              key={`${index}:${tile.value}`}
              className="rounded-[18px] bg-white/[0.04] p-6"
            >
              <p className="font-mono-stat text-3xl font-medium text-[#66AAFF]">
                {tile.value}
              </p>
              <p className="mt-2 text-base font-medium text-white">
                {tile.label}
              </p>
              <p className="mt-4 text-xs leading-relaxed text-white/55">
                <span className="font-medium text-white/70">Source:</span>{' '}
                {tile.source}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function resolveFeaturedEventTrackCount(ctx: HomeRenderContext): string | null {
  if (!isRecord(ctx)) return null;
  const sectionData = readOwn(ctx, 'sectionData');
  if (sectionData === MISSING || !isRecord(sectionData)) return null;
  const metrics = readOwn(sectionData, 'audienceProofMetrics');
  if (metrics === MISSING || !isRecord(metrics)) return null;
  const count = readOwn(metrics, FEATURED_EVENT_TRACK_COUNT);
  if (
    typeof count !== 'number' ||
    !Number.isFinite(count) ||
    !Number.isSafeInteger(count) ||
    count < 0
  ) {
    return null;
  }
  return String(count);
}

function resolveTiles(
  ctx: HomeRenderContext,
  tiles: readonly AudienceBandTile[],
): ResolvedAudienceBandTile[] {
  return tiles.flatMap((tile) => {
    if (tile.value !== undefined) return [tile];
    const value = resolveFeaturedEventTrackCount(ctx);
    return value === null
      ? []
      : [{ value, label: tile.label, source: tile.source }];
  });
}

export function renderAudienceBand(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseAudienceBandConfig(config);
  if (!parsed) return null;
  const tiles = resolveTiles(ctx, parsed.tiles);
  return tiles.length > 0 ? (
    <AudienceBandSection anchor={parsed.anchor} tiles={tiles} />
  ) : null;
}

function databaseErrorCode(error: unknown): string | null {
  if (!isRecord(error)) return null;
  const code = readOwn(error, 'code');
  return typeof code === 'string' ? code : null;
}

export const loadAudienceBandData: SectionDataLoader = async ({
  featuredEventId,
}) => {
  if (!featuredEventId) return {};

  try {
    const count = await prisma.track.count({
      where: { eventId: featuredEventId },
    });
    return {
      audienceProofMetrics: { FEATURED_EVENT_TRACK_COUNT: count },
    };
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === 'P2021' || code === 'P2022') {
      log.warn('audience proof storage unavailable', { code });
      return {};
    }
    throw error;
  }
};
