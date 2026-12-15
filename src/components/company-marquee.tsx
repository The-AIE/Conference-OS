'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  memo, useMemo, useSyncExternalStore, useEffect, useRef, useCallback,
  useId, useState, type CSSProperties,
} from 'react';
import { Pause, Play } from 'lucide-react';
import { useReducedMotion } from '@/lib/hooks/use-reduced-motion';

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

const COMPANY_TILE_CLASS =
  'h-20 w-52 shrink-0 rounded-lg bg-white p-4 sm:h-24 sm:w-60';
// Transparent single-color vector marks (public/org-marks/*.svg) skip the
// white tile and render as a flat grey silhouette that contrasts with the
// strip background: light grey on the dark orbit variant, mid grey on the
// light broadside variant.
const MARK_CLASS = 'h-16 w-44 shrink-0 object-contain sm:h-20 sm:w-52';
const COMPACT_MARK_CLASS = 'h-9 w-28 shrink-0 object-contain sm:h-11 sm:w-32';
export type MarqueeTile = 'standard' | 'compact';
const MARK_TONE: Record<MarqueeVariant, string> = {
  orbit: '[filter:brightness(0)_invert(1)] opacity-60 hover:opacity-90',
  broadside: '[filter:brightness(0)] opacity-50 hover:opacity-80',
};

// Only the vetted single-color set under /org-marks/ — an arbitrary .svg
// (e.g. a multicolor sponsor logo) would be flattened by the filter.
function isVectorMark(url: string): boolean {
  return /\/org-marks\/[^/?#]+\.svg(?:[?#].*)?$/i.test(url);
}

// Each URL notifies only its copies. Empty-roster subscribers update only at the last failure.
export function imageFailures(items: MarqueeEntry[]) {
  const failed = new Set<string>();
  const remaining = new Set(items.map((entry) => entry.imageUrl));
  const companies = items.some((entry) => entry.kind === 'company');
  const emptyListeners = new Set<() => void>();
  const listeners = new Map<string | null, Set<() => void>>();
  const subscribe = (url: string | null, callback: () => void) => {
    if (!listeners.has(url)) listeners.set(url, new Set());
    listeners.get(url)!.add(callback);
    return () => { listeners.get(url)?.delete(callback); };
  };
  return {
    has: (url: string | null) => !!url && failed.has(url),
    subscribe,
    subscribeEmpty: (callback: () => void) => { emptyListeners.add(callback); return () => { emptyListeners.delete(callback); }; },
    empty: () => !companies && remaining.size === 0,
    fail: (url: string) => {
      if (failed.has(url)) return;
      failed.add(url);
      remaining.delete(url);
      listeners.get(url)?.forEach((callback) => callback());
      if (!companies && !remaining.size) emptyListeners.forEach((callback) => callback());
    },
  };
}
const notFailed = () => false;
type ImageFailures = ReturnType<typeof imageFailures>;

function MarqueeItem({
  entry,
  variant,
  tone,
  tile = 'standard',
  failures,
}: {
  failures: ImageFailures;
  entry: MarqueeEntry;
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
}) {
  const subscribe = useCallback((callback: () => void) => failures.subscribe(entry.imageUrl, callback), [entry.imageUrl, failures]);
  const errored = useSyncExternalStore(subscribe, () => failures.has(entry.imageUrl), notFailed);
  const onFailure = failures.fail;
  const checkAlreadyFailed = useCallback(
    (image: HTMLImageElement | null) => {
      if (image && image.complete && image.naturalWidth === 0 && entry.imageUrl) {
        void image.decode?.().catch(() => onFailure(entry.imageUrl!));
      }
    },
    [entry.imageUrl, onFailure],
  );
  const toneClass = tone === 'grayscale' ? ` ${GRAYSCALE_CLASS}` : '';
  const isBroadside = variant === 'broadside';

  if (entry.kind === 'person') {
    // Render nothing at all — the wrapper div lives in here so a failed
    // portrait doesn't leave an empty flex item eating a gap in the strip.
    if (!entry.imageUrl || errored) return null;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={checkAlreadyFailed}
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
        onError={() => onFailure(entry.imageUrl!)}
      />
    );
  }

  if (entry.imageUrl && !errored && isVectorMark(entry.imageUrl)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={checkAlreadyFailed}
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={240}
        height={96}
        loading="lazy"
        decoding="async"
        className={`${tile === 'compact' ? COMPACT_MARK_CLASS : MARK_CLASS} ${MARK_TONE[variant]} transition-opacity duration-150`}
        onError={() => onFailure(entry.imageUrl!)}
      />
    );
  }

  if (entry.imageUrl && !errored) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={checkAlreadyFailed}
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={240}
        height={96}
        loading="lazy"
        decoding="async"
        className={`${COMPANY_TILE_CLASS} object-contain${toneClass}`}
        onError={() => onFailure(entry.imageUrl!)}
      />
    );
  }

  return (
    <span
      className={`${entry.imageUrl && isVectorMark(entry.imageUrl) ? `${tile === 'compact' ? 'min-h-9 w-28 sm:min-h-11 sm:w-32' : 'min-h-16 w-44 sm:min-h-20 sm:w-52'} shrink-0 rounded-lg bg-white p-2` : COMPANY_TILE_CLASS} flex items-center justify-center [overflow-wrap:anywhere] text-center text-base font-semibold leading-tight text-stone-900`}
    >
      {entry.name}
    </span>
  );
}

const MarqueeItems = memo(function MarqueeItems({
  items,
  variant,
  tone,
  tile = 'standard',
  failures,
}: {
  items: MarqueeEntry[];
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
  failures: ImageFailures;
}) {
  return (
    <>
      {items.map((entry, i) => (
        // The flex gap applies per child, so MarqueeItem returning null
        // must mean no child at all — hence no intermediate wrapper here.
        <MarqueeItem
          key={`${entry.name}-${i}`}
          failures={failures}
          entry={entry}
          variant={variant}
          tone={tone}
          tile={tile}
        />
      ))}
    </>
  );
});

export function CompanyMarquee({
  items,
  variant = 'orbit',
  tone = 'color',
  tile = 'standard',
  speedSeconds,
}: {
  items: MarqueeEntry[];
  variant?: MarqueeVariant;
  /** Choose grayscale to desaturate company tiles; the default preserves full color. */
  tone?: MarqueeTone;
  /** Compact is the install's vector-mark size. Standard stays the product tile. */
  tile?: MarqueeTile;
  /**
   * Override the full loop duration for each row. By default measured copies
   * travel at 8px/s, including viewport-clamped and people-heavy rows.
   */
  speedSeconds?: number;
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
  // Decide the rows before loading images. Failures never move an entry to
  // another row or change the duration or the distance of a running loop.
  const usable = useMemo(() => items.filter(
    (entry) => entry.kind === 'company' || entry.imageUrl,
  ), [items]);
  const rowCount = usable.length >= 16 ? 2 : 1;
  const rows = useMemo(() => Array.from({ length: rowCount }, (_, row) =>
    usable.filter((_, index) => index % rowCount === row),
  ), [usable, rowCount]);
  const duration = speedSeconds ?? 220;
  const failures = useMemo(() => imageFailures(usable), [usable]);
  const empty = useSyncExternalStore(failures.subscribeEmpty, failures.empty, notFailed);
  // Both copies and both rows have the same fixed loop distance. The minimum
  // covers any viewport; flex distributes spare space without empty item slots.
  const widths = useMemo(() => rows.map((row) => {
    const people = row.filter((entry) => entry.kind === 'person').length;
    const marks = row.filter(
      (entry) =>
        entry.kind === 'company' &&
        entry.imageUrl &&
        isVectorMark(entry.imageUrl),
    ).length;
    const companies = row.length - people - marks;
    return `calc(${people} * 2.5rem + ${marks} * var(--marquee-mark) + ${companies} * var(--marquee-company) + ${row.length} * var(--marquee-gap))`;
  }), [rows]);
  const copyStyle = { width: `max(${widths.join(", ")})` };
  const copyClass = `flex min-w-[100vw] shrink-0 items-center justify-around gap-10 pr-10 sm:gap-16 sm:pr-16 [--marquee-gap:2.5rem] sm:[--marquee-gap:4rem] [--marquee-company:13rem] sm:[--marquee-company:15rem] ${tile === 'compact' ? "[--marquee-mark:7rem] sm:[--marquee-mark:8rem]" : "[--marquee-mark:11rem] sm:[--marquee-mark:13rem]"}`;

  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = strip.current;
    const copy = element?.firstElementChild?.firstElementChild;
    if (!element || !copy) return;
    let previousDistance = copy.getBoundingClientRect().width;
    const measure = () => {
      const distance = copy.getBoundingClientRect().width;
      if (distance <= 0) return;
      const seconds = speedSeconds ?? distance / 8;
      // Retain physical translation, including reverse rows, when CSS timing or width changes.
      const clocks = [...element.children].map((row) => {
        const animation = row.getAnimations?.()[0];
        const duration = Number(animation?.effect?.getTiming().duration);
        const phase = duration ? Number(animation?.currentTime) % duration / duration : 0;
        const reverse = (row as HTMLElement).dataset.direction === 'reverse';
        return { animation, phase: reverse ? 1 - (1 - phase) * previousDistance / distance : phase * previousDistance / distance };
      });
      element.style.setProperty('--marquee-duration', `${seconds}s`);
      for (const { animation, phase } of clocks) if (animation) animation.currentTime = ((phase % 1 + 1) % 1) * seconds * 1000;
      previousDistance = distance;
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(copy);
    if (!observer) window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); if (!observer) window.removeEventListener('resize', measure); };
  }, [rows, speedSeconds, reducedMotion, empty]);
  if (usable.length === 0 || empty) return null;

  const isBroadside = variant === 'broadside';

  // Static, fully-reachable layout when motion is reduced: no scrolling
  // track (nothing to clip), no duplicated loop copy, no pause control
  // needed because nothing moves.
  if (reducedMotion) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 px-4 py-2 sm:gap-x-16">
        <MarqueeItems items={usable} variant={variant} tone={tone} tile={tile} failures={failures} />
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={strip}
        id={labelId}
        dir="ltr"
        data-marquee-strip
        style={{ maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)', WebkitMaskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)', '--marquee-duration': `${duration}s` } as CSSProperties}
        className="space-y-4 overflow-hidden py-2 sm:space-y-6"
        onPointerEnter={(event) => { setHovering(event.pointerType === "mouse"); }}
        onPointerLeave={() => setHovering(false)}
      >
        {rows.map((row, index) => (
          <div
            key={index}
            className="public-ticker-track flex w-max items-center"
            data-paused={paused ? "true" : undefined}
            data-direction={index === 1 ? "reverse" : undefined}
          >
            {[false, true].map((duplicate) => (
              <div
                key={String(duplicate)}
                aria-hidden={duplicate || undefined}
                className={copyClass}
                style={copyStyle}
              >
                <MarqueeItems items={row} variant={variant} tone={tone} tile={tile} failures={failures} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div
        data-marquee-controls
        className="absolute inset-y-0 end-1 flex items-center"
      >
        <button
          type="button"
          onClick={() => setExplicitlyPaused((prev) => !prev)}
          aria-label={explicitlyPaused ? 'Resume scrolling' : 'Pause scrolling'}
          aria-pressed={explicitlyPaused}
          aria-controls={labelId}
          className={`inline-flex h-11 w-11 min-h-[45px] min-w-[45px] shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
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
    </div>
  );
}
