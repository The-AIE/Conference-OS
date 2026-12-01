/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { useId, type ReactNode } from 'react';
import {
  FEATURED_EVENT_TRACK_COUNT,
  parseAudienceBandConfig,
  type AudienceBandTile,
} from '@/components/homepage/audience-band-config';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { prisma } from '@/lib/db';
import type { SectionDataLoader } from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';

export {
  parseAudienceBandConfig,
  type AudienceBandConfig,
  type AudienceBandTile,
} from '@/components/homepage/audience-band-config';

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

/**
 * The source two or more tiles share (the most common one), printed once
 * under the grid instead of repeating on every tile. A tile with its own
 * source keeps it; with no shared source every tile shows its own, as before.
 */
function sharedTileSource(
  tiles: readonly ResolvedAudienceBandTile[],
): string | null {
  const counts = new Map<string, number>();
  for (const tile of tiles) {
    counts.set(tile.source, (counts.get(tile.source) ?? 0) + 1);
  }
  let shared: string | null = null;
  let sharedCount = 1;
  for (const [source, count] of counts) {
    if (count > sharedCount) {
      shared = source;
      sharedCount = count;
    }
  }
  return shared;
}

function AudienceBandSection({
  anchor,
  tiles,
}: {
  anchor: string;
  tiles: readonly ResolvedAudienceBandTile[];
}) {
  const headingId = useId();
  const sharedSource = sharedTileSource(tiles);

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
              {tile.source !== sharedSource ? (
                <p className="mt-4 text-xs leading-relaxed text-white/55">
                  <span className="font-medium text-white/70">Source:</span>{' '}
                  {tile.source}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
        {sharedSource !== null ? (
          <p className="mt-6 text-xs leading-relaxed text-white/55">
            <span className="font-medium text-white/70">Source:</span>{' '}
            {sharedSource}
          </p>
        ) : null}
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
      where: { eventId: featuredEventId, event: publicEventListingWhere() },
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
