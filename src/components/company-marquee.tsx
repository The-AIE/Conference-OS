'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Pause, Play } from 'lucide-react';

/*
 * Render real sponsor and speaker entries: companies without logos show names, failed portraits
 * disappear, opaque logos keep full-color white tiles, and safe single-color /org-marks/*.svg
 * vectors use grey silhouettes. Provide a persistent pause control for the .public-ticker-track
 * animation under WCAG 2.2.2, and a wrapping static list for reduced motion so every entry remains
 * reachable.
 */

export interface MarqueeEntry {
  name: string;
  imageUrl: string | null;
  kind: 'company' | 'person';
}

type MarqueeVariant = 'orbit' | 'broadside';

/**
 * Optionally desaturate company tiles with grayscale(), preserving opaque artwork and its white
 * background. Hover restores color, while callers without a tone remain full color.
 */
export type MarqueeTone = 'color' | 'grayscale';
// contrast-150 pulls mid-tone marks (Google, Cisco, Oracle) back to near
// black after desaturation; the white tile stays white.
const GRAYSCALE_CLASS =
  'grayscale contrast-150 transition-[filter] duration-200 hover:grayscale-0 hover:contrast-100';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const COMPANY_TILE_CLASS =
  'h-20 w-52 shrink-0 rounded-lg bg-white p-4 sm:h-24 sm:w-60';
// Transparent single-color vector marks (public/org-marks/*.svg) skip the
// white tile and render as a flat grey silhouette that contrasts with the
// strip background: light grey on the dark orbit variant, mid grey on the
// light broadside variant.
const MARK_CLASS = 'h-16 w-44 shrink-0 object-contain sm:h-20 sm:w-52';
const COMPACT_MARK_CLASS = 'h-9 w-28 shrink-0 object-contain sm:h-11 sm:w-32';
export type MarqueeTile = 'standard' | 'compact';

/**
 * A long roster in one strip takes minutes to come around. From this many
 * entries up, the default is two rows moving in opposite directions, which
 * keeps both rows moving at the same speed.
 */
export const MARQUEE_TWO_ROW_THRESHOLD = 16;

/** Deal entries alternately so each row keeps the roster's ordering and mix. */
export function splitMarqueeRows(
  items: readonly MarqueeEntry[],
  rows: 1 | 2,
): MarqueeEntry[][] {
  if (rows === 1) return [[...items]];
  const first: MarqueeEntry[] = [];
  const second: MarqueeEntry[] = [];
  items.forEach((entry, index) => (index % 2 === 0 ? first : second).push(entry));
  return second.length > 0 ? [first, second] : [first];
}
const MARK_TONE: Record<MarqueeVariant, string> = {
  orbit: '[filter:brightness(0)_invert(1)] opacity-60 hover:opacity-90',
  broadside: '[filter:brightness(0)] opacity-50 hover:opacity-80',
};

// Only the vetted single-color set under /org-marks/ — an arbitrary .svg
// (e.g. a multicolor sponsor logo) would be flattened by the filter.
function isVectorMark(url: string): boolean {
  return /\/org-marks\/[^/?#]+\.svg(?:[?#].*)?$/i.test(url);
}

function subscribeToReducedMotionChange(callback: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function getReducedMotionServerSnapshot(): boolean {
  return false;
}

/**
 * `useSyncExternalStore` (not a manual useEffect + setState) so the initial
 * SSR/hydration snapshot is always `false` (matching the server-rendered
 * markup) and React itself reconciles the real client value right after
 * hydration — no synchronous setState-in-effect, no hydration mismatch.
 */
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToReducedMotionChange,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot
  );
}

function MarqueeItem({
  entry,
  variant,
  tone,
  tile = 'standard',
}: {
  entry: MarqueeEntry;
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
}) {
  const [errored, setErrored] = useState(false);
  const toneClass = tone === 'grayscale' ? ` ${GRAYSCALE_CLASS}` : '';
  const isBroadside = variant === 'broadside';

  if (entry.kind === 'person') {
    // Render nothing at all — the wrapper div lives in here so a failed
    // portrait doesn't leave an empty flex item eating a gap in the strip.
    if (!entry.imageUrl || errored) return null;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        className={`h-10 w-10 shrink-0 rounded-full border object-cover opacity-80 transition-opacity duration-150 hover:opacity-100 ${
          isBroadside ? 'border-stone-300' : 'border-white/15'
        }`}
        onError={() => setErrored(true)}
      />
    );
  }

  if (entry.imageUrl && !errored && isVectorMark(entry.imageUrl)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={240}
        height={96}
        loading="lazy"
        decoding="async"
        className={`${tile === 'compact' ? COMPACT_MARK_CLASS : MARK_CLASS} ${MARK_TONE[variant]} transition-opacity duration-150`}
        onError={() => setErrored(true)}
      />
    );
  }

  if (entry.imageUrl && !errored) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={240}
        height={96}
        loading="lazy"
        decoding="async"
        className={`${COMPANY_TILE_CLASS} object-contain${toneClass}`}
        onError={() => setErrored(true)}
      />
    );
  }

  return (
    <span
      className={`${COMPANY_TILE_CLASS} flex items-center justify-center break-words text-center text-base font-semibold leading-tight text-stone-900`}
    >
      {entry.name}
    </span>
  );
}

function MarqueeItems({
  items,
  variant,
  tone,
  tile = 'standard',
  ariaHidden = false,
}: {
  items: MarqueeEntry[];
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
  ariaHidden?: boolean;
}) {
  return (
    <>
      {items.map((entry, i) => (
        // The flex gap applies per child, so MarqueeItem returning null
        // must mean no child at all — hence no intermediate wrapper here.
        <MarqueeItem
          key={`${ariaHidden ? 'dup' : 'live'}-${entry.name}-${i}`}
          entry={entry}
          variant={variant}
          tone={tone}
          tile={tile}
        />
      ))}
    </>
  );
}

export function CompanyMarquee({
  items,
  variant = 'orbit',
  tone = 'color',
  tile = 'standard',
  speedSeconds,
  rows,
}: {
  items: MarqueeEntry[];
  variant?: MarqueeVariant;
  /** Choose grayscale to desaturate company tiles; the default preserves full color. */
  tone?: MarqueeTone;
  /** Compact is the install's vector-mark size. Standard stays the product tile. */
  tile?: MarqueeTile;
  /**
   * Full loop duration in seconds — lower is faster. Defaults to at least
   * 220s for one row, divided by the number of rows. Larger rosters get
   * 10s per entry before division. An explicit value overrides each row
   * unchanged. Equal-width copies keep both rows at the same visual speed.
   */
  speedSeconds?: number;
  /**
   * Strips to draw. Omitted picks two once the roster reaches
   * MARQUEE_TWO_ROW_THRESHOLD; pass 1 to force a single strip.
   */
  rows?: 1 | 2;
}) {
  // Two independent sources of "paused" so a hover-out never silently
  // resumes a scroll the user explicitly paused via the button — the
  // button is the robust, persistent control (WCAG 2.2.2); hover is only
  // a convenience supplement on top of it.
  const [explicitlyPaused, setExplicitlyPaused] = useState(false);
  const [hovering, setHovering] = useState(false);
  const paused = explicitlyPaused || hovering;
  const reducedMotion = useReducedMotion();
  const labelId = useId();
  const rowCount: 1 | 2 =
    rows ?? (items.length >= MARQUEE_TWO_ROW_THRESHOLD ? 2 : 1);
  const tracks = splitMarqueeRows(items, rowCount);
  const duration = speedSeconds ?? Math.max(220, items.length * 10) / tracks.length;
  const columns = Math.ceil(items.length / tracks.length);
  // Equal slots make both row distances identical, including mixed and odd rosters.
  // Each copy fills at least the viewport; its trailing gap is part of the loop distance.
  const compactMarks = tile === 'compact' && items.every((entry) =>
    entry.kind === 'company' && entry.imageUrl && isVectorMark(entry.imageUrl));
  const copyClass = `grid w-max min-w-[100vw] shrink-0 items-center justify-items-center gap-10 pr-10 sm:gap-16 sm:pr-16 ${compactMarks ? '[--marquee-slot:7rem] sm:[--marquee-slot:8rem]' : '[--marquee-slot:15rem]'}`;
  const copyStyle = { gridTemplateColumns: `repeat(${columns}, minmax(var(--marquee-slot), 1fr))` };

  if (items.length === 0) return null;

  const isBroadside = variant === 'broadside';

  // Static, fully-reachable layout when motion is reduced: no scrolling
  // track (nothing to clip), no duplicated loop copy, no pause control
  // needed because nothing moves.
  if (reducedMotion) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 px-4 py-2 sm:gap-x-16">
        <MarqueeItems items={items} variant={variant} tone={tone} tile={tile} />
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        className="flex min-h-7 items-center justify-end px-1 pb-1 sm:pb-2"
        data-marquee-controls
      >
        <button
          type="button"
          onClick={() => setExplicitlyPaused((prev) => !prev)}
          aria-label={explicitlyPaused ? 'Resume scrolling' : 'Pause scrolling'}
          aria-pressed={explicitlyPaused}
          aria-controls={labelId}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
            isBroadside
              ? 'border-stone-300 bg-[#faf9f7]/90 text-stone-600 hover:text-stone-900 focus-visible:outline-stone-600'
              : 'border-white/15 bg-space-900/80 text-white/70 hover:text-white focus-visible:outline-white'
          }`}
        >
          {explicitlyPaused ? (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
      <div
        id={labelId}
        data-marquee-strip
        className="space-y-4 overflow-hidden py-2 sm:space-y-6"
        style={{
          maskImage:
            'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)',
        }}
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        {tracks.map((trackItems, trackIndex) => (
          <div
            key={trackIndex}
            className="public-ticker-track flex w-max items-center"
            data-paused={paused ? 'true' : undefined}
            data-direction={trackIndex % 2 === 1 ? 'reverse' : undefined}
            style={{ '--marquee-duration': `${duration}s` } as CSSProperties}
          >
            {[false, true].map((duplicate) => (
              <div key={String(duplicate)} aria-hidden={duplicate || undefined} className={copyClass} style={copyStyle}>
                <MarqueeItems items={trackItems} variant={variant} tone={tone} tile={tile} />
                {trackItems.length < columns ? (
                  <span aria-hidden="true" className="contents">
                    <MarqueeItems items={[trackItems[Math.min(1, trackItems.length - 1)]]} variant={variant} tone={tone} tile={tile} ariaHidden />
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
