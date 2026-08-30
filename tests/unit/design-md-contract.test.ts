/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * DESIGN.md contract sensors — the design spec stays in sync with the live
 * stylesheet.
 *
 * Background: /DESIGN.md adopts Google's DESIGN.md format
 * (google-labs-code/design.md) as the agent-readable design spec, mirroring
 * the chatterbuilt issue-283 contract pattern. Token values in DESIGN.md's
 * YAML front matter are extracted from src/app/globals.css — the normative
 * source for the shipped UI. These sensors fail if either file drifts from
 * the other.
 *
 * | Acceptance criterion | Test ID |
 * |---|---|
 * | DESIGN.md exists at repo root with valid front matter | UNIT-DESIGN-frontmatter |
 * | Every brand ramp token matches its @theme custom property | UNIT-DESIGN-brand-sync |
 * | Semantic tokens match the :root light-theme values | UNIT-DESIGN-semantic-sync |
 * | brand aliases nebula-500 | UNIT-DESIGN-brand-alias |
 * | rounded base matches --radius; derived scale matches @theme inline | UNIT-DESIGN-rounded-sync |
 * | typography families are exactly the fonts the app loads | UNIT-DESIGN-font-sync |
 * | canonical section order (DESIGN.md spec) | UNIT-DESIGN-section-order |
 * | no invisible/bidi Unicode (shared-config hardening) | UNIT-DESIGN-no-invisible-unicode |
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.join(__dirname, "..", "..");
const DESIGN_MD = readFileSync(path.join(REPO_ROOT, "DESIGN.md"), "utf8");
const GLOBALS_CSS = readFileSync(
  path.join(REPO_ROOT, "src", "app", "globals.css"),
  "utf8",
);
const LAYOUT_TSX = readFileSync(
  path.join(REPO_ROOT, "src", "app", "layout.tsx"),
  "utf8",
);

/** Front matter = text between the first two `---` lines. */
function frontmatter(md: string): string {
  const m = md.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) throw new Error("DESIGN.md has no YAML front matter");
  return m[1];
}

/** Collapse whitespace so oklch()/rgba() values compare stably. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Read a quoted scalar from a two-space-indented `key: "value"` line. */
function fmToken(fm: string, key: string): string {
  const re = new RegExp(
    `^  ${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: "([^"]+)"$`,
    "m",
  );
  const m = fm.match(re);
  if (!m) throw new Error(`DESIGN.md front matter missing token "${key}"`);
  return m[1];
}

/**
 * Extract a CSS block's body by selector. Brand ramps live in `@theme`,
 * light-theme semantics in `:root`, derived radii in `@theme inline`.
 * Anchored extraction avoids the substring trap where a regex for
 * `--background:` also matches `--color-background:`.
 */
function cssBlock(selector: string): string {
  const start = GLOBALS_CSS.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`globals.css missing block "${selector}"`);
  const open = GLOBALS_CSS.indexOf("{", start);
  const close = GLOBALS_CSS.indexOf("}", open);
  return GLOBALS_CSS.slice(open + 1, close);
}

/** Read `--name: value;` from a block body, anchored at line start. */
function blockVar(block: string, name: string): string {
  const re = new RegExp(`(?:^|\\n)\\s*--${name}:\\s*([^;]+);`);
  const m = block.match(re);
  if (!m) throw new Error(`custom property --${name} not found in block`);
  return m[1];
}

const FM = frontmatter(DESIGN_MD);
const THEME = cssBlock("@theme");
const ROOT = cssBlock(":root");
const THEME_INLINE = cssBlock("@theme inline");

/** Brand ramp tokens: DESIGN.md `nebula-500` ↔ globals.css `--color-nebula-500`. */
const BRAND_RAMPS = [
  ...[50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map(
    (n) => `nebula-${n}`,
  ),
  ...[50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map(
    (n) => `rocket-${n}`,
  ),
  "space-700",
  "space-800",
  "space-900",
] as const;

/** Semantic tokens: DESIGN.md name ↔ :root custom property, same names. */
const SEMANTIC = [
  "background",
  "foreground",
  "primary",
  "primary-foreground",
  "muted-foreground",
  "border",
  "destructive",
  "ring",
] as const;

// Zero-width, bidi-control, and BOM characters (the-gibson#23/#26 hardening).
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/u;

describe("DESIGN.md contract (/DESIGN.md)", () => {
  it("UNIT-DESIGN-frontmatter: front matter declares the alpha spec version and the brand name", () => {
    expect(FM).toMatch(/^version: alpha$/m);
    expect(FM).toMatch(/^name: ConferenceOS$/m);
  });

  it("UNIT-DESIGN-brand-sync: every brand ramp token equals its @theme custom property", () => {
    for (const name of BRAND_RAMPS) {
      expect(
        norm(fmToken(FM, name)),
        `DESIGN.md colors.${name} must equal globals.css --color-${name} — ` +
          `update BOTH files in the same commit (DESIGN.md is a mirror, ` +
          `globals.css is the normative source).`,
      ).toBe(norm(blockVar(THEME, `color-${name}`)));
    }
  });

  it("UNIT-DESIGN-semantic-sync: semantic tokens equal the :root light-theme values", () => {
    for (const name of SEMANTIC) {
      expect(
        norm(fmToken(FM, name)),
        `DESIGN.md colors.${name} must equal globals.css :root --${name}`,
      ).toBe(norm(blockVar(ROOT, name)));
    }
  });

  it("UNIT-DESIGN-brand-alias: brand aliases the nebula-500 anchor", () => {
    expect(fmToken(FM, "brand")).toBe("{colors.nebula-500}");
  });

  it("UNIT-DESIGN-rounded-sync: rounded base matches --radius and the derived scale matches @theme inline", () => {
    expect(norm(blockVar(ROOT, "radius"))).toBe("0.625rem");
    expect(FM).toMatch(/^  base: 0\.625rem$/m);
    // The derived scale in DESIGN.md (0.6x/0.8x/1x/1.4x/1.8x/2.2x/2.6x) must
    // mirror the calc() multipliers @theme inline actually defines.
    for (const [token, factor] of [
      ["radius-sm", "0.6"],
      ["radius-md", "0.8"],
      ["radius-xl", "1.4"],
      ["radius-2xl", "1.8"],
      ["radius-3xl", "2.2"],
      ["radius-4xl", "2.6"],
    ] as const) {
      expect(
        norm(blockVar(THEME_INLINE, token)),
        `@theme inline --${token} multiplier drifted from DESIGN.md's scale`,
      ).toBe(`calc(var(--radius) * ${factor})`);
    }
    expect(norm(blockVar(THEME_INLINE, "radius-lg"))).toBe("var(--radius)");
  });

  it("UNIT-DESIGN-font-sync: typography families are exactly the fonts the app loads", () => {
    // next/font loads Geist, Geist_Mono, Montserrat, JetBrains_Mono; Verdana
    // is the .ata-theme heading system stack (deliberately not a webfont —
    // see src/app/ata-fonts.css).
    expect(LAYOUT_TSX).toMatch(/\bGeist\b/);
    expect(LAYOUT_TSX).toMatch(/\bGeist_Mono\b/);
    expect(LAYOUT_TSX).toMatch(/\bMontserrat\b/);
    expect(LAYOUT_TSX).toMatch(/\bJetBrains_Mono\b/);
    const families = [...FM.matchAll(/^    fontFamily: (.+)$/gm)].map(
      (m) => m[1],
    );
    expect(families.length).toBeGreaterThan(0);
    for (const f of families) {
      expect([
        "Geist",
        "Geist Mono",
        "Montserrat",
        "JetBrains Mono",
        "Verdana",
      ]).toContain(f);
    }
  });

  it("UNIT-DESIGN-section-order: canonical DESIGN.md sections, in spec order", () => {
    const sections = [...DESIGN_MD.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(sections).toEqual([
      "Overview",
      "Colors",
      "Typography",
      "Layout",
      "Elevation & Depth",
      "Shapes",
      "Components",
      "Do's and Don'ts",
    ]);
  });

  it("UNIT-DESIGN-no-invisible-unicode: DESIGN.md rejects zero-width/bidi characters (shared-config hardening)", () => {
    expect(INVISIBLE.test(DESIGN_MD)).toBe(false);
  });
});
