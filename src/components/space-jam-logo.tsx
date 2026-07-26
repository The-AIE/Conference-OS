/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * SpaceJamLogo: constellation wordmark + orbital monogram for the Space Jam
 * brand treatment. Geometry is the approved star-chart alphabet (3×5 grid
 * glyphs) and orbital monogram — do not redesign.
 *
 * - Primary mark: "SPACE JAM" as nodes (white stars) + #66aaff edges
 * - Secondary mark: S/J monogram with #66aaff orbit and #ec7723 satellite
 * - Pure CSS / SMIL animation; no JS timers; respects prefers-reduced-motion
 * - Server-renderable (no 'use client') — animations run in the browser
 *   without hydration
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
export const SPACE_JAM_WORDMARK_TEXT = "SPACE JAM";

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

/**
 * Orbital monogram for small sizes where the wordmark cannot survive.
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
      <g aria-hidden="true" fill="none">
        {/* S stroke */}
        <path
          d="M74 30 H50 a10 10 0 0 0 0 20 h14 a10 10 0 0 1 0 20 H40"
          stroke="#ffffff"
          strokeWidth={7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* J stroke */}
        <path
          d="M84 26 V64 a14 14 0 0 1 -14 14"
          stroke="#ffffff"
          strokeWidth={7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Orbit */}
        <ellipse
          className="sj-mg-orbit"
          cx={60}
          cy={68}
          rx={44}
          ry={20}
          stroke={ORBIT_COLOR}
          strokeWidth={2}
          opacity={0.5}
          transform="rotate(-18 60 68)"
        />
        {/* Satellite — animated (SMIL) */}
        <circle
          className="sj-mg-sat-animated sj-mg-satellite"
          r={4.4}
          fill={SATELLITE_COLOR}
        >
          {animate ? (
            <animateMotion
              dur="5.5s"
              repeatCount="indefinite"
              rotate="auto"
              path="M60,48 a44,20 0 1,1 0,40 a44,20 0 1,1 0,-40"
            />
          ) : null}
        </circle>
        {/* Satellite — static fallback (reduced motion / animate=false) */}
        <circle
          className="sj-mg-sat-static sj-mg-satellite"
          cx={60}
          cy={48}
          r={4.4}
          fill={SATELLITE_COLOR}
        />
      </g>
    </svg>
  );
}

export interface SpaceJamLockupProps {
  className?: string;
  /**
   * When true, render the orbital monogram instead of the wordmark.
   * Use for tight nav / favicon-adjacent slots.
   */
  compact?: boolean;
  /** Wordmark height (ignored when compact). Default 92. */
  height?: number;
  /** Monogram size when compact. Default 48. */
  monogramSize?: number;
  /** Optional tagline rendered under the mark. */
  tagline?: string;
  /** Forwarded to mark animations. Default true. */
  animate?: boolean;
  /** Accessible name for the mark SVG. Default "Space Jam". */
  title?: string;
  /** Extra content after the tagline (e.g. event year). */
  children?: ReactNode;
}

/**
 * Brand lockup: wordmark (or monogram when `compact`) plus optional tagline.
 * Server component.
 */
export function SpaceJamLockup({
  className,
  compact = false,
  height = WORDMARK_DEFAULTS.height,
  monogramSize = 48,
  tagline,
  animate = true,
  title = ACCESSIBLE_NAME,
  children,
}: SpaceJamLockupProps) {
  return (
    <div className={className}>
      {compact ? (
        <SpaceJamMonogram size={monogramSize} animate={animate} title={title} />
      ) : (
        <SpaceJamWordmark height={height} animate={animate} title={title} />
      )}
      {tagline ? (
        <p className="sj-lockup-tagline mt-2 text-sm tracking-wide text-white/80">
          {tagline}
        </p>
      ) : null}
      {children}
    </div>
  );
}
