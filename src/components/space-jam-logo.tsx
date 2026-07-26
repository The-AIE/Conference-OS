/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * SpaceJamLogo: orbital monogram + Montserrat lockup + constellation wordmark
 * for the Space Jam brand treatment.
 *
 * - Primary lockup: monogram + Montserrat set-type "SPACE JAM" (+ optional tagline)
 * - Display/hero: constellation wordmark (star-chart alphabet, 3×5 grid glyphs)
 * - Mark: small flat high-contrast planet with a centred four-pointed AI star,
 *   inside a tilted #66aaff
 *   orbit + #ec7723 satellite. No letterforms — the wordmark carries the name.
 * - Pure CSS / SMIL animation; no JS timers; respects prefers-reduced-motion
 * - Server-renderable (no 'use client') — animations run in the browser
 *   without hydration
 *
 * Mark geometry is client-approved and interlocking: star tips reach 14 <
 * planet r25 < orbit ry38. Change one number and re-check the other two.
 */

import type { CSSProperties, ReactNode } from "react";

// ---------------------------------------------------------------------------
// Approved constellation alphabet
//
// Each glyph is defined on a 3-wide × 5-tall grid:
//   nodes: [x, y] where x ∈ [0, 2], y ∈ [0, 4] (y increases downward, SVG)
//   edges: pairs of indices into that glyph's node list
//
// To add a letter later: define nodes + edges the same way, then include the
// character in WORDMARK_TEXT / layout consumers. Scale is applied at layout
// time (grid x × charWidth/2, grid y × height/4) — keep nodes unitless.
// ---------------------------------------------------------------------------

/** Unit grid coordinate pair [x, y] for a star node. */
export type GlyphNode = readonly [number, number];

/** Edge as indices into the glyph's node list. */
export type GlyphEdge = readonly [number, number];

export interface GlyphDef {
  nodes: readonly GlyphNode[];
  edges: readonly GlyphEdge[];
}

/**
 * Approved glyph table — use verbatim. Keys are uppercase Latin letters.
 * Unknown characters are skipped by the layout engine.
 */
export const SPACE_JAM_GLYPHS: Readonly<Record<string, GlyphDef>> = {
  // S — classic zigzag (top bar L←R, spine, mid bar R←L, spine, bottom L←R)
  S: {
    nodes: [
      [2, 0],
      [0, 0],
      [0, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ],
  },
  // P — left stem + top bowl
  P: {
    nodes: [
      [0, 4],
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ],
  },
  // A — two legs + crossbar (crossbar uses fractional grid points)
  A: {
    nodes: [
      [0, 4],
      [1, 0],
      [2, 4],
      [0.42, 2.4],
      [1.58, 2.4],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [3, 4],
    ],
  },
  // C — open right side
  C: {
    nodes: [
      [2, 0],
      [0, 0],
      [0, 4],
      [2, 4],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  },
  // E — left stem + three bars (mid bar shorter)
  E: {
    nodes: [
      [2, 0],
      [0, 0],
      [0, 4],
      [2, 4],
      [0, 2],
      [1.5, 2],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [4, 5],
    ],
  },
  // I — serifed: top bar, stem, bottom bar. Three strokes rather than one,
  // so a lone vertical does not read as a stray connector line.
  I: {
    nodes: [
      [0, 0],
      [2, 0],
      [1, 0],
      [1, 4],
      [0, 4],
      [2, 4],
    ],
    edges: [
      [0, 1],
      [2, 3],
      [4, 5],
    ],
  },
  // J — top stem into curved hook
  J: {
    nodes: [
      [2, 0],
      [2, 3.1],
      [1, 4],
      [0, 3.1],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  },
  // M — left stem, peak, right stem
  M: {
    nodes: [
      [0, 4],
      [0, 0],
      [1, 2.2],
      [2, 0],
      [2, 4],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ],
  },
} as const;

/** Default wordmark text. */
export const SPACE_JAM_WORDMARK_TEXT = "AI SPACE JAM";

// ---------------------------------------------------------------------------
// Layout defaults (full-size proportions)
// ---------------------------------------------------------------------------

export const WORDMARK_DEFAULTS = {
  charWidth: 46,
  gap: 20,
  space: 26,
  height: 92,
  starRadius: 3.1,
  strokeWidth: 1.6,
  /** Horizontal/vertical padding so star disks are not clipped. */
  padding: 6,
} as const;

const EDGE_COLOR = "#66aaff";
const STAR_COLOR = "#ffffff";
const ORBIT_COLOR = "#66aaff";
const SATELLITE_COLOR = "#ec7723";
const ACCESSIBLE_NAME = "Space Jam";

// ---------------------------------------------------------------------------
// Geometry builder — programmatic layout from glyph tables
// ---------------------------------------------------------------------------

export interface LaidOutStar {
  id: string;
  x: number;
  y: number;
  /** Global draw order index (for staggered animation). */
  index: number;
  letter: string;
  letterIndex: number;
}

export interface LaidOutEdge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Global draw order index (for sequential edge animation). */
  index: number;
  letter: string;
  letterIndex: number;
}

export interface WordmarkGeometry {
  stars: LaidOutStar[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
  /** Per-letter node/edge counts (for tests / debugging). */
  letterStats: Array<{ letter: string; nodes: number; edges: number }>;
}

export interface WordmarkLayoutOptions {
  charWidth?: number;
  gap?: number;
  space?: number;
  height?: number;
  padding?: number;
}

/**
 * Lay out `text` as constellation geometry from SPACE_JAM_GLYPHS.
 * Grid x scales by charWidth/2; grid y by height/4. Space advances by
 * `space` without drawing. Unknown non-space characters are skipped.
 */
export function buildWordmarkGeometry(
  text: string = SPACE_JAM_WORDMARK_TEXT,
  options: WordmarkLayoutOptions = {}
): WordmarkGeometry {
  const charWidth = options.charWidth ?? WORDMARK_DEFAULTS.charWidth;
  const gap = options.gap ?? WORDMARK_DEFAULTS.gap;
  const spaceWidth = options.space ?? WORDMARK_DEFAULTS.space;
  const height = options.height ?? WORDMARK_DEFAULTS.height;
  const padding = options.padding ?? WORDMARK_DEFAULTS.padding;

  const scaleX = charWidth / 2;
  const scaleY = height / 4;

  const stars: LaidOutStar[] = [];
  const edges: LaidOutEdge[] = [];
  const letterStats: WordmarkGeometry["letterStats"] = [];

  let cursorX = padding;
  let starIndex = 0;
  let edgeIndex = 0;
  let letterIndex = 0;

  const chars = Array.from(text.toUpperCase());

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];

    if (ch === " ") {
      cursorX += spaceWidth;
      continue;
    }

    const glyph = SPACE_JAM_GLYPHS[ch];
    if (!glyph) continue;

    const originX = cursorX;
    const originY = padding;

    const nodePoints = glyph.nodes.map(([gx, gy]) => ({
      x: originX + gx * scaleX,
      y: originY + gy * scaleY,
    }));

    for (let n = 0; n < nodePoints.length; n++) {
      stars.push({
        id: `star-${letterIndex}-${n}`,
        x: nodePoints[n].x,
        y: nodePoints[n].y,
        index: starIndex++,
        letter: ch,
        letterIndex,
      });
    }

    for (let e = 0; e < glyph.edges.length; e++) {
      const [a, b] = glyph.edges[e];
      edges.push({
        id: `edge-${letterIndex}-${e}`,
        x1: nodePoints[a].x,
        y1: nodePoints[a].y,
        x2: nodePoints[b].x,
        y2: nodePoints[b].y,
        index: edgeIndex++,
        letter: ch,
        letterIndex,
      });
    }

    letterStats.push({
      letter: ch,
      nodes: glyph.nodes.length,
      edges: glyph.edges.length,
    });

    cursorX += charWidth;
    // Gap after letter unless this is the last non-trailing content
    const rest = chars.slice(i + 1);
    const hasMoreLetter = rest.some((c) => c !== " " && SPACE_JAM_GLYPHS[c]);
    const nextIsSpace = chars[i + 1] === " ";
    if (hasMoreLetter && !nextIsSpace) {
      cursorX += gap;
    } else if (nextIsSpace) {
      // space width applied on the space char; no extra gap
    }

    letterIndex++;
  }

  const width = cursorX + padding;
  const totalHeight = height + padding * 2;

  return { stars, edges, width, height: totalHeight, letterStats };
}

// ---------------------------------------------------------------------------
// Shared animation CSS (scoped; respects prefers-reduced-motion)
// ---------------------------------------------------------------------------

const WORDMARK_STYLE = `
.sj-wm-edge {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  animation: sj-wm-draw 0.28s ease-out forwards;
}
.sj-wm-star {
  opacity: 0;
  animation: sj-wm-star-in 0.35s ease-out forwards, sj-wm-twinkle 3.2s ease-in-out infinite;
}
.sj-wm-static .sj-wm-edge {
  stroke-dashoffset: 0;
  animation: none;
}
.sj-wm-static .sj-wm-star {
  opacity: 1;
  animation: none;
}
@keyframes sj-wm-draw {
  to { stroke-dashoffset: 0; }
}
@keyframes sj-wm-star-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes sj-wm-twinkle {
  0%, 100% { opacity: 0.75; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .sj-wm-edge {
    stroke-dashoffset: 0;
    animation: none !important;
  }
  .sj-wm-star {
    opacity: 1;
    animation: none !important;
  }
}
`;

const MONOGRAM_STYLE = `
.sj-mg-sat-static { display: none; }
.sj-mg-static .sj-mg-sat-animated { display: none; }
.sj-mg-static .sj-mg-sat-static { display: inline; }
@media (prefers-reduced-motion: reduce) {
  .sj-mg-sat-animated { display: none !important; }
  .sj-mg-sat-static { display: inline !important; }
}
`;

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

export interface SpaceJamWordmarkProps {
  className?: string;
  /** Rendered height in user units (scales the default 92 viewBox height). Default 92. */
  height?: number;
  /** Draw-on + twinkle when true. Default true. Reduced-motion always static. */
  animate?: boolean;
  /** Accessible name. Default "Space Jam". */
  title?: string;
  /** Override wordmark text (defaults to SPACE JAM). Must use known glyphs. */
  text?: string;
}

/**
 * Constellation wordmark: letters of "SPACE JAM" as a star chart.
 * Server component — CSS animations need no hydration.
 */
export function SpaceJamWordmark({
  className,
  height = WORDMARK_DEFAULTS.height,
  animate = true,
  title = ACCESSIBLE_NAME,
  text = SPACE_JAM_WORDMARK_TEXT,
}: SpaceJamWordmarkProps) {
  // Scale layout to the requested height while preserving proportions.
  const base = WORDMARK_DEFAULTS.height;
  const scale = height / base;
  const geom = buildWordmarkGeometry(text, {
    charWidth: WORDMARK_DEFAULTS.charWidth * scale,
    gap: WORDMARK_DEFAULTS.gap * scale,
    space: WORDMARK_DEFAULTS.space * scale,
    height: WORDMARK_DEFAULTS.height * scale,
    padding: WORDMARK_DEFAULTS.padding * scale,
  });

  const starR = WORDMARK_DEFAULTS.starRadius * scale;
  const strokeW = WORDMARK_DEFAULTS.strokeWidth * scale;

  // Stars begin fading in after edges for their letter roughly finish.
  // Edge draw: 0.28s each, staggered by 0.12s.
  const edgeStagger = 0.12;
  const edgeDur = 0.28;
  const totalEdgeTime =
    geom.edges.length > 0
      ? (geom.edges.length - 1) * edgeStagger + edgeDur
      : 0;

  return (
    <svg
      className={[animate ? undefined : "sj-wm-static", className]
        .filter(Boolean)
        .join(" ")}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${geom.width} ${geom.height}`}
      width={geom.width}
      height={geom.height}
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <style>{WORDMARK_STYLE}</style>
      <g aria-hidden="true">
        {geom.edges.map((edge) => {
          const delay = edge.index * edgeStagger;
          const style: CSSProperties | undefined = animate
            ? { animationDelay: `${delay}s` }
            : undefined;
          return (
            <line
              key={edge.id}
              className="sj-wm-edge"
              x1={edge.x1}
              y1={edge.y1}
              x2={edge.x2}
              y2={edge.y2}
              stroke={EDGE_COLOR}
              strokeWidth={strokeW}
              strokeLinecap="round"
              pathLength={1}
              style={style}
            />
          );
        })}
        {geom.stars.map((star) => {
          // Fade-in after the bulk of edges draw; stagger twinkle per star.
          const fadeDelay = animate
            ? totalEdgeTime * 0.55 + star.index * 0.04
            : 0;
          const twinkleDelay = star.index * 0.22;
          const style: CSSProperties | undefined = animate
            ? {
                animationDelay: `${fadeDelay}s, ${fadeDelay + 0.35 + twinkleDelay}s`,
              }
            : undefined;
          return (
            <circle
              key={star.id}
              className="sj-wm-star"
              cx={star.x}
              cy={star.y}
              r={starR}
              fill={STAR_COLOR}
              style={style}
            />
          );
        })}
      </g>
    </svg>
  );
}

export interface SpaceJamMonogramProps {
  className?: string;
  /** Width/height in px (square). Default 120. */
  size?: number;
  /** Orbiting satellite when true. Default true. Reduced-motion = static. */
  animate?: boolean;
  /** Accessible name. Default "Space Jam". */
  title?: string;
}

/*
 * Approved monogram geometry.
 *
 * Composition, outside-in: a tilted orbit carrying a satellite; inside it an
 * AI planet; on the planet a sparse node-and-line network in the same
 * constellation language as the hero — that network is what makes it an *AI*
 * planet rather than a generic globe; and on the planet face a squat SJ badge,
 * white on dark, which is the only pairing that still reads at 16px.
 *
 * These three numbers are load-bearing and interlock:
 *   - planet r30 clears the orbit's narrow axis (ry38) at every point
 *   - the SJ bounding box plus its 9-unit stroke stays inside r30 at all four
 *     corners (worst corner is ~20.8 from centre, +4.5 stroke = 25.3 < 30)
 *   - network nodes sit above y50 and below y72, i.e. clear of the letter box,
 *     so nothing ever renders behind the letters
 * Changing any one of them means re-checking the other two.
 */
/** Satellite animateMotion path (orbit ellipse centre 60,60; rx56 ry38). */
export const MONOGRAM_ORBIT_MOTION_PATH =
  "M60,22 a56,38 0 1,1 0,76 a56,38 0 1,1 0,-76";
/**
 * The AI star: a four-pointed sparkle centred on the planet. This is the one
 * glyph that reads as "AI" instantly at any size, with nothing to decode.
 * Tips reach 14 units from centre, so it sits well inside the planet face.
 */
export const MONOGRAM_AI_STAR_PATH =
  "M60 46 Q62.2 57.8 74 60 Q62.2 62.2 60 74 Q57.8 62.2 46 60 Q57.8 57.8 60 46 Z";

/**
 * Orbital monogram: fat upright S/J inside a tilted orbit.
 * Server component — SMIL animateMotion needs no hydration; a static twin
 * is shown under prefers-reduced-motion / animate={false}.
 */
export function SpaceJamMonogram({
  className,
  size = 120,
  animate = true,
  title = ACCESSIBLE_NAME,
}: SpaceJamMonogramProps) {
  const staticClass = animate ? undefined : "sj-mg-static";

  return (
    <svg
      className={[staticClass, className].filter(Boolean).join(" ")}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 120"
      width={size}
      height={size}
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <style>{MONOGRAM_STYLE}</style>
      {/* AI planet. Flat fills rather than a radial gradient on purpose:
          a gradient needs a document-unique id, and two monograms on one
          page would collide. Two stacked circles read identically here. */}
      {/* Planet: one flat disc and one star, nothing else. Every attempt at
          modelling became a second shape at mark size — an inner overlay read
          as a circle inside a circle, a limb arc read as a stray line. Flat
          and bright is what holds, and the white star needs no dark seat
          against mid-blue. */}
      <g aria-hidden="true">
        <circle cx={60} cy={60} r={25} fill="#2e5fa8" />
        <path d={MONOGRAM_AI_STAR_PATH} fill="#ffffff" />
      </g>
      {/* Orbit + satellite tilt; letters stay upright outside this group */}
      <g aria-hidden="true" transform="rotate(-14 60 60)">
        <ellipse
          className="sj-mg-orbit"
          cx={60}
          cy={60}
          rx={56}
          ry={38}
          fill="none"
          stroke={ORBIT_COLOR}
          strokeWidth={2.6}
          opacity={0.6}
        />
        {/* Satellite — animated (SMIL) */}
        <circle
          className="sj-mg-sat-animated sj-mg-satellite"
          r={5.2}
          fill={SATELLITE_COLOR}
        >
          {animate ? (
            <animateMotion
              dur="5.5s"
              repeatCount="indefinite"
              rotate="auto"
              path={MONOGRAM_ORBIT_MOTION_PATH}
            />
          ) : null}
        </circle>
        {/* Satellite — static fallback (reduced motion / animate=false) */}
        <circle
          className="sj-mg-sat-static sj-mg-satellite"
          cx={60}
          cy={22}
          r={5.2}
          fill={SATELLITE_COLOR}
        />
      </g>
    </svg>
  );
}

export interface SpaceJamLockupProps {
  className?: string;
  /**
   * When true, render monogram only (no set-type wordmark).
   * Use for tight nav / favicon-adjacent slots.
   */
  compact?: boolean;
  /** Monogram size in px. Default 48 (compact) / 64 (full lockup). */
  monogramSize?: number;
  /** Optional tagline rendered under the lockup. */
  tagline?: string;
  /** Forwarded to monogram animation. Default true. */
  animate?: boolean;
  /** Accessible name for the monogram SVG. Default "Space Jam". */
  title?: string;
  /** Set-type wordmark text. Default "SPACE JAM". */
  wordmarkText?: string;
  /** Extra content after the tagline (e.g. event year). */
  children?: ReactNode;
}

/**
 * Primary brand lockup: orbital monogram + Montserrat set-type wordmark
 * (+ optional tagline). Not the constellation lettering — that is
 * SpaceJamWordmark (display/hero only). No glitch/RGB-split effects.
 * Server component.
 */
export function SpaceJamLockup({
  className,
  compact = false,
  monogramSize,
  tagline,
  animate = true,
  title = ACCESSIBLE_NAME,
  wordmarkText = SPACE_JAM_WORDMARK_TEXT,
  children,
}: SpaceJamLockupProps) {
  const size = monogramSize ?? (compact ? 48 : 64);

  return (
    <div
      className={["sj-lockup", className].filter(Boolean).join(" ")}
      style={{
        display: "inline-flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: "0.5rem",
      }}
    >
      <div
        className="sj-lockup-row"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "0.75rem",
        }}
      >
        <SpaceJamMonogram size={size} animate={animate} title={title} />
        {!compact ? (
          <span
            className="sj-lockup-wordmark"
            style={{
              fontFamily:
                "var(--font-ata-sans), Montserrat, system-ui, sans-serif",
              // Matches public/brand/space-jam-lockup.svg and the event logo
              // (#665): Montserrat 800 with wide positive tracking. Keep the
              // three in step — 5.5px at 35px is 0.157em, so the ratio holds
              // at any size.
              fontWeight: 800,
              textTransform: "uppercase",
              letterSpacing: "0.157em",
              color: "#ffffff",
              lineHeight: 1,
              fontSize: Math.max(18, Math.round(size * 0.42)),
            }}
          >
            {wordmarkText}
          </span>
        ) : null}
      </div>
      {tagline ? (
        <p
          className="sj-lockup-tagline"
          style={{
            margin: 0,
            fontFamily:
              "var(--font-ata-sans), Montserrat, system-ui, sans-serif",
            fontSize: "0.875rem",
            letterSpacing: "0.04em",
            color: "rgba(255, 255, 255, 0.8)",
          }}
        >
          {tagline}
        </p>
      ) : null}
      {children}
    </div>
  );
}
