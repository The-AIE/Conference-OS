/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Generates the 14 Space Jam demo sponsor logos as full icon+wordmark
 * lockups — replacing the DiceBear "shapes" placeholder (see
 * sponsorLogoUrl() in seed-ai-space-jam.ts).
 *
 * v3: real lockups (icon + baked-in company name), deliberately varied
 * canvas dimensions per logo (a wide wordmark logo and a compact circular
 * badge logo should NOT be forced into the same box) and varied light/dark
 * treatments — mirroring how real sponsors submit wildly different logo
 * files. The public sponsors page already renders these with
 * `h-16 w-auto object-contain`, so intrinsic aspect ratio drives layout.
 *
 * Run: node scripts/generate-space-jam-sponsor-logos.mjs
 *
 * Then ALWAYS run the edge check — these lockups use a font stack, so a canvas
 * that fits on your machine can clip on someone else's:
 *   node scripts/check-space-jam-logos.mjs
 *
 * Adding a sponsor: docs/runbooks/space-jam-demo-assets.md
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "public",
  "sponsors",
  "space-jam"
);

const FONT =
  "ui-sans-serif, 'Helvetica Neue', Arial, sans-serif";

// ── shared motif helpers ────────────────────────────────────

/** Detailed rocket silhouette (nose, shoulders, twin fins, window, flame). */
function rocket(cx, cy, scale, bodyColor, flameColor) {
  const pts = [
    [0, -32], [8, -4], [20, 26], [8, 14], [8, 24],
    [-8, 24], [-8, 14], [-20, 26], [-8, -4],
  ]
    .map(([x, y]) => `${(cx + x * scale).toFixed(1)},${(cy + y * scale).toFixed(1)}`)
    .join(" ");
  const flame = [[-4, 24], [0, 36], [4, 24]]
    .map(([x, y]) => `${(cx + x * scale).toFixed(1)},${(cy + y * scale).toFixed(1)}`)
    .join(" ");
  return `<polygon points="${flame}" fill="${flameColor}"/>
    <polygon points="${pts}" fill="${bodyColor}"/>
    <circle cx="${cx}" cy="${(cy - 2 * scale).toFixed(1)}" r="${(4.5 * scale).toFixed(1)}" fill="none" stroke="${flameColor === "none" ? bodyColor : "#0B0F16"}" stroke-width="${(2 * scale).toFixed(1)}" opacity="0.35"/>`;
}

/** A 4-point sparkle (diamond cross) at (x,y), size r. */
function sparkle(x, y, r, color, opacity = 1) {
  return `<path d="M ${x} ${y - r} Q ${x + r * 0.22} ${y - r * 0.22} ${x + r} ${y} Q ${x + r * 0.22} ${y + r * 0.22} ${x} ${y + r} Q ${x - r * 0.22} ${y + r * 0.22} ${x - r} ${y} Q ${x - r * 0.22} ${y - r * 0.22} ${x} ${y - r} Z" fill="${color}" opacity="${opacity}"/>`;
}

/** Ring (ellipse) an icon can visually "pass through" — draw before the icon. */
function ring(cx, cy, r, color, width, rotate = 0) {
  return `<ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${r * 0.42}" fill="none" stroke="${color}" stroke-width="${width}" transform="rotate(${rotate} ${cx} ${cy})"/>`;
}

function wordmark(text, x, y, size, color, weight = 800, spacing = 0.5, anchor = "start") {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-weight="${weight}" font-size="${size}" letter-spacing="${spacing}" fill="${color}" text-anchor="${anchor}">${text}</text>`;
}

function sub(text, x, y, size, color, spacing = 1.2, anchor = "start") {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-weight="600" font-size="${size}" letter-spacing="${spacing}" fill="${color}" text-anchor="${anchor}" text-transform="uppercase">${text}</text>`;
}

/**
 * Rough advance-width estimate for a run of text, in user units.
 *
 * These lockups set a font *stack*, so the glyphs that actually render depend
 * on the viewer's machine. A hardcoded viewBox that just fits in Helvetica
 * clips the last character the moment a wider fallback is substituted — which
 * is exactly how "PARSEC VENTURES" lost its final S. Estimating on the wide
 * side and sizing the canvas to fit means substitution costs whitespace
 * instead of letters.
 */
const AVG_ADVANCE_EM = 0.72; // upper-case sans, weight 600–800, measured wide
function estimateTextWidth(text, size, spacing) {
  return text.length * (size * AVG_ADVANCE_EM + Number(spacing || 0));
}

/**
 * Widen `w` until every left-anchored <text> in `inner` fits with a margin.
 * Left-anchored runs are the only ones that can overflow the right edge.
 */
// Wide enough to clear the widest realistic font substitution *and* the
// ambient drop shadow, which spreads a few units past the glyph edge.
const RIGHT_MARGIN = 26;
function widthFittingText(w, inner) {
  const textRe =
    /<text\s+x="([\d.]+)"[^>]*?font-size="([\d.]+)"[^>]*?letter-spacing="([\d.-]+)"[^>]*?(?:text-anchor="(\w+)")?[^>]*>([^<]*)<\/text>/g;
  let needed = w;
  for (const m of inner.matchAll(textRe)) {
    const [, x, size, spacing, anchor, text] = m;
    if (anchor && anchor !== "start") continue;
    const end =
      Number(x) + estimateTextWidth(text, Number(size), Number(spacing)) + RIGHT_MARGIN;
    if (end > needed) needed = Math.ceil(end);
  }
  return needed;
}

/**
 * Three-layer shadow. A real object casts a tight dark contact shadow where it
 * meets the surface plus a broad soft one further out; one blur alone reads as
 * a sticker with a glow behind it.
 */
const SHADOW_FILTER = `<filter id="lockupShadow" x="-16%" y="-28%" width="140%" height="176%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="0.5" stdDeviation="0.5" flood-color="#0B0F16" flood-opacity="0.40"/>
      <feDropShadow dx="0" dy="2" stdDeviation="2.2" flood-color="#0B0F16" flood-opacity="0.26"/>
      <feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#0B0F16" flood-opacity="0.16"/>
    </filter>`;

// ── dimensional shading ─────────────────────────────────────

/** Mix a hex toward white (amount > 0) or black (amount < 0). */
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const target = amount >= 0 ? 255 : 0;
    const v = Math.round(c + (target - c) * Math.abs(amount));
    return Math.max(0, Math.min(255, v));
  });
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Give an icon volume.
 *
 * Every flat `fill`/`stroke` colour becomes a three-stop diagonal ramp — a lit
 * tint at the top-left, the brand colour through the middle, a shaded edge at
 * the bottom-right — so each shape reads as a form catching a single light
 * rather than a cut-out. A gloss pass then overlays the same geometry filled
 * with a white-to-transparent gradient and masked to the upper half, which is
 * what sells curvature on the spheres and rings.
 *
 * Done by rewriting the markup rather than by hand, so all fourteen lockups are
 * lit identically and a new sponsor gets it for free.
 */
function depthify(inner, idPrefix) {
  const colors = new Map();
  const register = (hex) => {
    const key = hex.toLowerCase();
    if (!colors.has(key)) colors.set(key, `${idPrefix}-g${colors.size}`);
    return colors.get(key);
  };

  // `none` and url(...) references must pass through untouched.
  const isPlainHex = (v) => /^#[0-9a-fA-F]{6}$/.test(v);

  const shaded = inner.replace(
    /(fill|stroke)="(#[0-9a-fA-F]{6})"/g,
    (match, attr, hex) => (isPlainHex(hex) ? `${attr}="url(#${register(hex)})"` : match),
  );

  if (colors.size === 0) return { markup: inner, defs: "" };

  const gradients = [...colors.entries()]
    .map(
      ([hex, id]) => `<linearGradient id="${id}" x1="0" y1="0" x2="0.85" y2="1">
      <stop offset="0" stop-color="${shade(hex, 0.34)}"/>
      <stop offset="0.45" stop-color="${hex}"/>
      <stop offset="1" stop-color="${shade(hex, -0.28)}"/>
    </linearGradient>`,
    )
    .join("\n    ");

  // Gloss: the same shapes re-coloured white and faded downward, so solid forms
  // catch a highlight. Deliberately fills only — laying white over a 2px stroke
  // just eats its contrast, which visibly washed out the line-art marks
  // (Meridian, Parsec, Cygnus) on the first pass. Stroked shapes get their
  // dimension from the gradient ramp alone.
  const gloss = inner
    .replace(/(fill)="#[0-9a-fA-F]{6}"/g, `$1="url(#${idPrefix}-gloss)"`)
    .replace(/(stroke)="#[0-9a-fA-F]{6}"/g, `$1="none"`);

  const defs = `<linearGradient id="${idPrefix}-gloss" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.55"/>
      <stop offset="0.55" stop-color="#FFFFFF" stop-opacity="0.06"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    ${gradients}`;

  return {
    markup: `${shaded}
  <g aria-hidden="true" style="mix-blend-mode:screen" opacity="0.9">
  ${gloss}
  </g>`,
    defs,
  };
}

let docSeq = 0;

function doc(w, h, bg, inner) {
  const width = widthFittingText(w, inner);
  const idPrefix = `d${docSeq++}`;

  // Only the icon gets modelled. Running a gradient through the wordmark costs
  // contrast at small sizes for a effect nobody reads at 16px, so text keeps a
  // solid fill and takes its depth from the shared shadow.
  const iconEnd = inner.search(/<text[\s>]/);
  const iconPart = iconEnd === -1 ? inner : inner.slice(0, iconEnd);
  const textPart = iconEnd === -1 ? "" : inner.slice(iconEnd);

  const { markup, defs } = depthify(iconPart, idPrefix);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}">
  <defs>
    ${SHADOW_FILTER}
    ${defs}
  </defs>
  ${bg ? `<rect width="${width}" height="${h}" fill="${bg}"/>` : ""}
  <g filter="url(#lockupShadow)">
  ${markup}
  ${textPart}
  </g>
</svg>
`;
}

// ── the 14 lockups ──────────────────────────────────────────

// Every logo below is transparent-on-white with dark contrasting text —
// the sponsors page background is white by default, so no logo carries
// its own colored tile (matching the parsec-ventures treatment).

const LOGOS = {
  // ── Presenting ──
  "mars-colonization-project": doc(
    470, 104, null,
    `${ring(70, 52, 40, "#C1502F", 2.5, -14)}
     <circle cx="70" cy="52" r="24" fill="#C1502F"/>
     <circle cx="70" cy="52" r="24" fill="none" stroke="#9A3D22" stroke-width="1.5" opacity="0.5"/>
     ${sparkle(112, 24, 5, "#C1502F", 0.7)}
     ${sparkle(126, 40, 3, "#C1502F", 0.45)}
     ${wordmark("MARS COLONIZATION", 148, 46, 24, "#201812", 800, 0.5)}
     ${sub("PROJECT", 148, 68, 12, "#C1502F", 3)}`
  ),

  "helios-dynamics": doc(
    370, 104, null,
    `<circle cx="60" cy="52" r="22" fill="#E08A22"/>
     ${[0, 1, 2, 3, 4, 5, 6, 7]
       .map((i) => {
         const a = (i * Math.PI) / 4;
         const x1 = 60 + Math.cos(a) * 30, y1 = 52 + Math.sin(a) * 30;
         const x2 = 60 + Math.cos(a) * 38, y2 = 52 + Math.sin(a) * 38;
         return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#E08A22" stroke-width="3.5" stroke-linecap="round"/>`;
       })
       .join("\n     ")}
     ${wordmark("HELIOS DYNAMICS", 112, 46, 23, "#1C1917", 800, 0.4)}
     ${sub("SOLAR POWER SYSTEMS", 112, 68, 11, "#A87438", 2.4)}`
  ),

  // ── Gold ──
  "kepler-intelligence": doc(
    270, 96, null,
    `<defs><radialGradient id="kg" cx="0.35" cy="0.3" r="0.9">
       <stop offset="0" stop-color="#7C6FEE"/><stop offset="1" stop-color="#2A1F73"/>
     </radialGradient></defs>
     <circle cx="48" cy="48" r="26" fill="url(#kg)"/>
     <ellipse cx="48" cy="48" rx="36" ry="12" fill="none" stroke="#6D5FD1" stroke-width="1.8" opacity="0.6" transform="rotate(-18 48 48)"/>
     <circle cx="76" cy="34" r="3" fill="#4C3FC4"/>
     ${wordmark("KEPLER", 96, 42, 20, "#1B1440", 800, 0.5)}
     ${wordmark("INTELLIGENCE", 96, 62, 13, "#6D5FD1", 700, 1.4)}`
  ),

  "zenith-aerospace": doc(
    360, 100, null,
    `${ring(48, 50, 32, "#5B9BD5", 2, 0)}
     ${rocket(48, 50, 0.85, "#1E3A5F", "#5B9BD5")}
     ${wordmark("ZENITH AEROSPACE", 100, 46, 22, "#0E1B29", 800, 0.4)}
     ${sub("AEROSPACE TELEMETRY", 100, 68, 11, "#3E76A8", 2.4)}`
  ),

  "nova-foundry": doc(
    250, 100, null,
    `${sparkle(30, 34, 4, "#FB923C", 0.6)}
     <path d="M 46 20 C 50 40, 62 44, 78 48 C 62 52, 50 56, 46 76 C 42 56, 30 52, 14 48 C 30 44, 42 40, 46 20 Z" fill="#FB923C"/>
     ${sparkle(76, 26, 3, "#F97316", 0.7)}
     ${wordmark("NOVA", 100, 42, 22, "#18181B", 800, 0.6)}
     ${wordmark("FOUNDRY", 100, 64, 15, "#C2610E", 700, 2)}`
  ),

  "parsec-ventures": doc(
    270, 88, null,
    `<circle cx="34" cy="44" r="18" fill="none" stroke="#1C6B3F" stroke-width="3"/>
     <circle cx="48" cy="44" r="10" fill="none" stroke="#1C6B3F" stroke-width="3"/>
     <path d="M 30 50 L 40 38 L 50 44" fill="none" stroke="#1C6B3F" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
     ${wordmark("PARSEC VENTURES", 68, 40, 17, "#14231A", 700, 0.8)}
     ${sub("EARLY-STAGE CAPITAL", 68, 58, 9.5, "#5C8A6E", 2)}`
  ),

  // ── Silver ──
  "cygnus-robotics": doc(
    340, 96, null,
    `<rect x="14" y="40" width="20" height="14" rx="2" fill="#0F766E"/>
     <rect x="38" y="46" width="16" height="2" fill="#0F766E"/>
     <circle cx="60" cy="47" r="12" fill="#0F766E"/>
     <circle cx="60" cy="47" r="4" fill="#FFFFFF"/>
     <rect x="70" y="46" width="16" height="2" fill="#0F766E"/>
     <rect x="86" y="40" width="20" height="14" rx="2" fill="#0F766E" opacity="0.55"/>
     ${wordmark("CYGNUS ROBOTICS", 118, 44, 19, "#052E2A", 800, 0.5)}
     ${sub("FLOOR ROBOTICS", 118, 63, 10, "#0F766E", 2.4)}`
  ),

  "aether-compute": doc(
    270, 96, null,
    `<polygon points="42,20 68,34 68,62 42,76 16,62 16,34" fill="none" stroke="#7C3AED" stroke-width="3" stroke-linejoin="round"/>
     <polygon points="42,32 56,40 56,56 42,64 28,56 28,40" fill="#7C3AED"/>
     ${wordmark("AETHER", 90, 42, 20, "#1E1240", 800, 0.6)}
     ${wordmark("COMPUTE", 90, 63, 14, "#6D4FD1", 700, 1.6)}`
  ),

  "redshift-research": doc(
    290, 92, null,
    `${[0, 1, 2].map((i) => {
       const x = 20 + i * 22;
       const op = (1 - i * 0.3).toFixed(2);
       return `<rect x="${x}" y="36" width="16" height="20" rx="2" fill="#A83232" opacity="${op}" transform="skewX(-16 ${x} 46)"/>`;
     }).join("\n     ")}
     ${wordmark("REDSHIFT", 100, 42, 20, "#3A1010", 800, 0.5)}
     ${wordmark("RESEARCH", 100, 63, 14, "#A83232", 700, 1.8)}`
  ),

  "meridian-space-systems": doc(
    390, 92, null,
    `<circle cx="42" cy="46" r="24" fill="none" stroke="#47637F" stroke-width="2.4"/>
     <ellipse cx="42" cy="46" rx="9" ry="24" fill="none" stroke="#47637F" stroke-width="1.8"/>
     <line x1="18" y1="46" x2="66" y2="46" stroke="#47637F" stroke-width="1.8"/>
     <circle cx="42" cy="22" r="3" fill="#2B6CA3"/>
     ${wordmark("MERIDIAN SPACE SYSTEMS", 88, 42, 18, "#111A26", 800, 0.3)}
     ${sub("NAVIGATION &amp; WAYFINDING", 88, 62, 9.5, "#2B6CA3", 1.8)}`
  ),

  "orbital-freight-co": doc(
    340, 92, null,
    `${ring(42, 46, 26, "#C2540F", 2.2, -12)}
     <path d="M 56 30 L 72 38 L 56 46" fill="none" stroke="#C2540F" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" transform="rotate(-12 42 46)"/>
     <rect x="34" y="42" width="14" height="14" rx="2" fill="#C2540F" transform="rotate(-12 42 46)"/>
     ${wordmark("ORBITAL FREIGHT CO", 92, 42, 18, "#3A2313", 800, 0.4)}
     ${sub("LOGISTICS &amp; OPS", 92, 62, 9.5, "#C2540F", 2)}`
  ),

  // ── Community ──
  "andromeda-galaxy-chamber-of-commerce": doc(
    280, 130, null,
    `<circle cx="52" cy="52" r="5.5" fill="#6B1F82"/>
     <circle cx="70" cy="46" r="4" fill="#9333A6" opacity="0.9"/>
     <circle cx="84" cy="34" r="2.8" fill="#9333A6" opacity="0.7"/>
     <path d="M 52 52 A 24 24 0 0 1 84 34" fill="none" stroke="#9333A6" stroke-width="1.6" opacity="0.5"/>
     <circle cx="34" cy="62" r="3.2" fill="#9333A6" opacity="0.8"/>
     <path d="M 52 52 A 20 20 0 0 0 34 62" fill="none" stroke="#9333A6" stroke-width="1.6" opacity="0.5"/>
     ${sparkle(96, 24, 3, "#9333A6", 0.6)}
     ${sub("ANDROMEDA GALAXY", 16, 92, 12, "#7C2D91", 1.6)}
     ${wordmark("Chamber of Commerce", 16, 114, 17, "#2B0E33", 700, 0.2)}`
  ),

  // kept opaque deliberately: the crescent is cut by painting a second
  // circle in the page's background color (white), which only works
  // against a solid fill — matches the page's white default exactly.
  "the-europa-institute": doc(
    360, 92, "#FFFFFF",
    `<circle cx="44" cy="46" r="24" fill="#0E7490"/>
     <circle cx="54" cy="40" r="21" fill="#FFFFFF"/>
     ${wordmark("THE EUROPA INSTITUTE", 92, 42, 18, "#0B3A47", 800, 0.3)}
     ${sub("ETHICS &amp; EDUCATION", 92, 62, 9.5, "#0E7490", 2)}`
  ),

  "starbound-collective": doc(
    290, 92, null,
    `${sparkle(46, 46, 22, "#2F5FD8", 1)}
     ${sparkle(74, 26, 5, "#4A6FD4", 0.7)}
     ${sparkle(24, 66, 4, "#4A6FD4", 0.6)}
     ${wordmark("STARBOUND", 100, 42, 20, "#0B1638", 800, 0.6)}
     ${wordmark("COLLECTIVE", 100, 63, 14, "#4A6FD4", 700, 1.6)}`
  ),
};

mkdirSync(OUT_DIR, { recursive: true });
for (const [slug, contents] of Object.entries(LOGOS)) {
  writeFileSync(join(OUT_DIR, `${slug}.svg`), contents, "utf8");
}

console.log(`Wrote ${Object.keys(LOGOS).length} sponsor logos to ${OUT_DIR}`);
