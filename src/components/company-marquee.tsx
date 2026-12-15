"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  useCallback,
  useId,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Pause, Play } from "lucide-react";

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
  kind: "company" | "person";
}

type MarqueeVariant = "orbit" | "broadside";

/**
 * Optionally desaturate company tiles with grayscale(), preserving opaque artwork and its white
 * background. Hover restores color, while callers without a tone remain full color.
 */
export type MarqueeTone = "color" | "grayscale";
// contrast-150 pulls mid-tone marks (Google, Cisco, Oracle) back to near
// black after desaturation; the white tile stays white.
const GRAYSCALE_CLASS =
  "grayscale contrast-150 transition-[filter] duration-200 hover:grayscale-0 hover:contrast-100";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const COMPANY_TILE_CLASS =
  "h-20 w-52 shrink-0 rounded-lg bg-white p-4 sm:h-24 sm:w-60";
// Transparent single-color vector marks (public/org-marks/*.svg) skip the
// white tile and render as a flat grey silhouette that contrasts with the
// strip background: light grey on the dark orbit variant, mid grey on the
// light broadside variant.
const MARK_CLASS = "h-16 w-44 shrink-0 object-contain sm:h-20 sm:w-52";
const COMPACT_MARK_CLASS = "h-9 w-28 shrink-0 object-contain sm:h-11 sm:w-32";
export type MarqueeTile = "standard" | "compact";
const MARK_TONE: Record<MarqueeVariant, string> = {
  orbit: "[filter:brightness(0)_invert(1)] opacity-60 hover:opacity-90",
  broadside: "[filter:brightness(0)] opacity-50 hover:opacity-80",
};

// Only the vetted single-color set under /org-marks/ — an arbitrary .svg
// (e.g. a multicolor sponsor logo) would be flattened by the filter.
function isVectorMark(url: string): boolean {
  return /\/org-marks\/[^/?#]+\.svg(?:[?#].*)?$/i.test(url);
}

function subscribeToReducedMotionChange(callback: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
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
    getReducedMotionServerSnapshot,
  );
}

function MarqueeItem({
  entry,
  variant,
  tone,
  tile = "standard",
  errored,
  onFailure,
}: {
  errored: boolean;
  onFailure: (url: string) => void;
  entry: MarqueeEntry;
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
}) {
  const checkAlreadyFailed = useCallback(
    (image: HTMLImageElement | null) => {
      if (
        image &&
        image.complete &&
        image.naturalWidth === 0 &&
        entry.imageUrl
      ) {
        onFailure(entry.imageUrl);
      }
    },
    [entry.imageUrl, onFailure],
  );
  const toneClass = tone === "grayscale" ? ` ${GRAYSCALE_CLASS}` : "";
  const isBroadside = variant === "broadside";

  if (entry.kind === "person") {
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
          isBroadside ? "border-stone-300" : "border-white/15"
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
        className={`${tile === "compact" ? COMPACT_MARK_CLASS : MARK_CLASS} ${MARK_TONE[variant]} transition-opacity duration-150`}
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
      className={`${entry.imageUrl && isVectorMark(entry.imageUrl) ? `${tile === "compact" ? COMPACT_MARK_CLASS : MARK_CLASS} rounded-lg bg-white p-2` : COMPANY_TILE_CLASS} flex items-center justify-center break-words text-center text-base font-semibold leading-tight text-stone-900`}
    >
      {entry.name}
    </span>
  );
}

function MarqueeItems({
  items,
  variant,
  tone,
  tile = "standard",
  failedImages,
  onFailure,
}: {
  items: MarqueeEntry[];
  variant: MarqueeVariant;
  tone: MarqueeTone;
  tile?: MarqueeTile;
  failedImages: ReadonlySet<string>;
  onFailure: (url: string) => void;
}) {
  return (
    <>
      {items.map((entry, i) => (
        // The flex gap applies per child, so MarqueeItem returning null
        // must mean no child at all — hence no intermediate wrapper here.
        <MarqueeItem
          key={`${entry.name}-${i}`}
          errored={Boolean(entry.imageUrl && failedImages.has(entry.imageUrl))}
          onFailure={onFailure}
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
  variant = "orbit",
  tone = "color",
  tile = "standard",
  speedSeconds,
}: {
  items: MarqueeEntry[];
  variant?: MarqueeVariant;
  /** Choose grayscale to desaturate company tiles; the default preserves full color. */
  tone?: MarqueeTone;
  /** Compact is the install's vector-mark size. Standard stays the product tile. */
  tile?: MarqueeTile;
  /**
   * Full loop duration in seconds — lower is faster. Defaults to at least
   * 220s and grows with the usable roster, divided between two rows at 16
   * entries. An explicit value is the full loop duration for each row.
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
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const onFailure = useCallback(
    (url: string) =>
      setFailedImages((previous) =>
        previous.has(url) ? previous : new Set([...previous, url]),
      ),
    [],
  );
  // Decide the rows before loading images. Failures never move an entry to
  // another row or change the duration or the distance of a running loop.
  const usable = items.filter(
    (entry) => entry.kind === "company" || entry.imageUrl,
  );
  const rowCount = usable.length >= 16 ? 2 : 1;
  const rows = Array.from({ length: rowCount }, (_, row) =>
    usable.filter((_, index) => index % rowCount === row),
  );
  const duration = speedSeconds ?? Math.max(220, usable.length * 10) / rowCount;
  const visible = usable.filter(
    (entry) => entry.kind === "company" || !failedImages.has(entry.imageUrl!),
  );
  // Both copies and both rows have the same fixed loop distance. The minimum
  // covers any viewport; flex distributes spare space without empty item slots.
  const widths = rows.map((row) => {
    const people = row.filter((entry) => entry.kind === "person").length;
    const marks = row.filter(
      (entry) =>
        entry.kind === "company" &&
        entry.imageUrl &&
        isVectorMark(entry.imageUrl),
    ).length;
    const companies = row.length - people - marks;
    return `calc(${people} * 2.5rem + ${marks} * var(--marquee-mark) + ${companies} * var(--marquee-company) + ${row.length} * var(--marquee-gap))`;
  });
  const copyStyle = { width: `max(${widths.join(", ")})` };
  const copyClass = `flex min-w-[100vw] shrink-0 items-center justify-around gap-10 pr-10 sm:gap-16 sm:pr-16 [--marquee-gap:2.5rem] sm:[--marquee-gap:4rem] [--marquee-company:13rem] sm:[--marquee-company:15rem] ${tile === "compact" ? "[--marquee-mark:7rem] sm:[--marquee-mark:8rem]" : "[--marquee-mark:11rem] sm:[--marquee-mark:13rem]"}`;

  if (visible.length === 0) return null;

  const isBroadside = variant === "broadside";

  // Static, fully-reachable layout when motion is reduced: no scrolling
  // track (nothing to clip), no duplicated loop copy, no pause control
  // needed because nothing moves.
  if (reducedMotion) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 px-4 py-2 sm:gap-x-16">
        <MarqueeItems
          items={usable}
          variant={variant}
          tone={tone}
          tile={tile}
          failedImages={failedImages}
          onFailure={onFailure}
        />
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        id={labelId}
        dir="ltr"
        data-marquee-strip
        className="space-y-4 overflow-hidden py-2 sm:space-y-6"
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        {rows.map((row, index) => (
          <div
            key={index}
            className="public-ticker-track flex w-max items-center"
            data-paused={paused ? "true" : undefined}
            data-direction={index === 1 ? "reverse" : undefined}
            style={{ "--marquee-duration": `${duration}s` } as CSSProperties}
          >
            {[false, true].map((duplicate) => (
              <div
                key={String(duplicate)}
                aria-hidden={duplicate || undefined}
                className={copyClass}
                style={copyStyle}
              >
                <MarqueeItems
                  items={row}
                  variant={variant}
                  tone={tone}
                  tile={tile}
                  failedImages={failedImages}
                  onFailure={onFailure}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div
        data-marquee-controls
        className="flex h-14 items-center justify-end px-1"
      >
        <button
          type="button"
          onClick={() => setExplicitlyPaused((prev) => !prev)}
          aria-label={explicitlyPaused ? "Resume scrolling" : "Pause scrolling"}
          aria-pressed={explicitlyPaused}
          aria-controls={labelId}
          className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
            isBroadside
              ? "border-stone-300 bg-[#faf9f7]/90 text-stone-600 hover:text-stone-900 focus-visible:outline-stone-600"
              : "border-white/15 bg-space-900/80 text-white/70 hover:text-white focus-visible:outline-white"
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
