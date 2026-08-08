'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
 * every logo correctly regardless of source format.
 *
 * `variant` (#322 round-1 fix, Codex HIGH): the Broadside hero variant sits
 * on an off-white ground (`#faf9f7`), and forcing the fallback-name text to
 * white there was a genuine WCAG contrast failure (white text on
 * off-white — not just borderline). Orbit's dark `#0B1426` ground keeps the
 * original white text treatment; this is now the only remaining use of
 * `isBroadside` for the company branch.
 *
 * CSS animation (.ata-ticker-track) drives the scroll; a visible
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

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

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
}: {
  entry: MarqueeEntry;
  variant: MarqueeVariant;
}) {
  const [errored, setErrored] = useState(false);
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

  if (entry.imageUrl && !errored) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={200}
        height={44}
        loading="lazy"
        decoding="async"
        className="h-10 w-auto max-w-[200px] shrink-0 object-contain opacity-70 transition-opacity duration-150 hover:opacity-100 sm:h-12 sm:max-w-[240px]"
        onError={() => setErrored(true)}
      />
    );
  }

  return (
    <span
      className={`shrink-0 whitespace-nowrap text-lg font-bold sm:text-xl ${
        isBroadside ? 'text-stone-700' : 'text-white/55'
      }`}
    >
      {entry.name}
    </span>
  );
}

function MarqueeItems({
  items,
  variant,
  ariaHidden = false,
}: {
  items: MarqueeEntry[];
  variant: MarqueeVariant;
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
        />
      ))}
    </>
  );
}

export function CompanyMarquee({
  items,
  variant = 'orbit',
  speedSeconds = 220,
}: {
  items: MarqueeEntry[];
  variant?: MarqueeVariant;
  /**
   * Full loop duration in seconds — lower is faster. Default 220s (slower
   * than the original 150s, per Mark's follow-up ask after #1176 shipped
   * full-color logos: bigger art reads better at a slower pace). Threaded
   * through as a CSS custom property so a caller can tune per-instance
   * without touching globals.css.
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

  if (items.length === 0) return null;

  const isBroadside = variant === 'broadside';

  // Static, fully-reachable layout when motion is reduced: no scrolling
  // track (nothing to clip), no duplicated loop copy, no pause control
  // needed because nothing moves.
  if (reducedMotion) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 px-4 py-2 sm:gap-x-16">
        <MarqueeItems items={items} variant={variant} />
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
          className="ata-ticker-track flex w-max items-center gap-10 sm:gap-16"
          data-paused={paused ? 'true' : undefined}
          style={{ '--marquee-duration': `${speedSeconds}s` } as CSSProperties}
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          <MarqueeItems items={items} variant={variant} />
          {/* Seamless-loop duplicate: identical content, visual only.
              aria-hidden keeps assistive tech from announcing each
              organization twice (Codex MEDIUM). */}
          <div
            aria-hidden="true"
            className="flex items-center gap-10 sm:gap-16"
          >
            <MarqueeItems items={items} variant={variant} ariaHidden />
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
