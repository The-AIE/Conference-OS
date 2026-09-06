/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';

export interface AudienceBandTile {
  value: string;
  label: string;
  source: string;
}

export interface AudienceBandConfig {
  anchor: string;
  tiles: AudienceBandTile[];
}

const MAX_TILES = 12;
const MISSING = Symbol('missing-own-property');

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

  const tileValue = readOwnNonEmptyString(value, 'value');
  const label = readOwnNonEmptyString(value, 'label');
  const source = readOwnNonEmptyString(value, 'source');
  if (!tileValue || !label || !source) return null;

  return { value: tileValue, label, source };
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

function AudienceBandSection({ config }: { config: AudienceBandConfig }) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="bg-space-900 py-20 sm:py-24"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <h2
          id={headingId}
          className="max-w-4xl text-balance text-3xl font-medium text-white sm:text-5xl"
        >
          {config.anchor}
        </h2>

        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {config.tiles.map((tile, index) => (
            <li
              key={`${index}:${tile.value}`}
              className="rounded-[18px] bg-white/[0.04] p-6"
            >
              <p className="font-mono-stat text-3xl font-semibold text-[#66AAFF]">
                {tile.value}
              </p>
              <p className="mt-2 text-base font-medium text-white">
                {tile.label}
              </p>
              <p className="mt-4 text-xs leading-relaxed text-white/55">
                <span className="font-semibold text-white/70">Source:</span>{' '}
                {tile.source}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function renderAudienceBand(
  _ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseAudienceBandConfig(config);
  return parsed ? <AudienceBandSection config={parsed} /> : null;
}
