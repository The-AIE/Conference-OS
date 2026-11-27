'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Pause, Play } from 'lucide-react';

/*
 * CompanyMarquee: auto-scrolling ticker of the people and organizations
 * represented at events run on ConferenceOS (real sponsor + speaker data —
 * not fabricated logos or stock faces).
 *
 * Two kinds of entry (2026-07-27, Mark): `company` renders the sponsor
 * logo at wordmark height; `person` renders the speaker portrait as a
 * round face chip. Companies without a real logo fall back to their name
 * as text (see src/lib/company-logos.ts for why Clearbit lookups are
 * gone); a person whose portrait fails to load drops out instead — a
 * text-only name floating in the strip reads as a rendering bug, and the
 * PastSpeakers grid below already names them.
 *
 * Logos render full-color, untinted (#1176, Mark's call): an earlier
 * `brightness-0`/`invert` monochrome tint only works on transparent
 * PNG/SVG artwork — against an opaque JPEG (most real sponsor logos in
 * practice) it turns the whole rectangle into a solid white or black
 * block. Full color loses the unified monochrome strip look but shows
 * every logo correctly regardless of source format. Company marks and
 * fallback names sit on equal-size white tiles at full opacity, so opaque
 * and transparent artwork share the same background in either variant.
 * Exception (Mark, 2026-10-11): the single-color /org-marks/*.svg set drops the white tile
 * and render as a grey silhouette — transparent vectors tint safely, and
 * black-on-white boxes read as harsh against the dark strip.
 *
 * CSS animation (.public-ticker-track) drives the scroll; a visible
 * pause/resume button satisfies WCAG 2.2.2 (Pause, Stop, Hide) for content
 * that auto-moves for more than 5 seconds — hover/focus alone would not
 * help a user who can't hover/focus reliably or who needs it paused
 * persistently. `prefers-reduced-motion` renders a static, fully reachable
 * wrapping list instead of the fixed-width scrolling track so nothing past
 * the first screenful is ever permanently clipped.
 */

export interface MarqueeEntry {
  name: string;
  imageUrl: string | null;
  kind: 'company' | 'person';
}

type MarqueeVariant = 'orbit' | 'broadside';

/**
 * #2280: opt-in grayscale for curated attendee-organization strips, so logos
 * from many sources read as one wall. `grayscale()` only desaturates — unlike
 * the retired brightness tint (#1176) it is safe on opaque JPEGs and keeps the
 * white tile. Hover restores color. Callers that omit `tone` stay full color.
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
}: {
  items: MarqueeEntry[];
  variant?: MarqueeVariant;
  /** #2280: 'grayscale' desaturates company logo tiles; default full color. */
  tone?: MarqueeTone;
  /** Compact is the install's vector-mark size. Standard stays the product tile. */
  tile?: MarqueeTile;
  /**
   * Full loop duration in seconds — lower is faster. Defaults to at least
   * 220s and grows with the roster so adding historical organizations does
   * not speed the logos past the reader. An explicit value overrides it.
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
  const duration = speedSeconds ?? Math.max(220, items.length * 10);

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
        id={labelId}
        className="overflow-hidden py-2"
        style={{
          maskImage:
            'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)',
        }}
      >
        <div
          className="public-ticker-track flex w-max items-center gap-10 sm:gap-16"
          data-paused={paused ? 'true' : undefined}
          style={{ '--marquee-duration': `${duration}s` } as CSSProperties}
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          <MarqueeItems items={items} variant={variant} tone={tone} tile={tile} />
          {/* Seamless-loop duplicate: identical content, visual only.
              aria-hidden keeps assistive tech from announcing each
              organization twice (Codex MEDIUM). */}
          <div
            aria-hidden="true"
            className="flex items-center gap-10 sm:gap-16"
          >
            <MarqueeItems items={items} variant={variant} tone={tone} tile={tile} ariaHidden />
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setExplicitlyPaused((prev) => !prev)}
        aria-label={explicitlyPaused ? 'Resume scrolling' : 'Pause scrolling'}
        aria-pressed={explicitlyPaused}
        aria-controls={labelId}
        className={`absolute right-1 top-1/2 z-10 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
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
  );
}
