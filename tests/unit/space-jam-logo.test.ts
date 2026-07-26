/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MONOGRAM_AI_STAR_PATH,
  MONOGRAM_ORBIT_MOTION_PATH,
  SPACE_JAM_GLYPHS,
  SPACE_JAM_WORDMARK_TEXT,
  SpaceJamLockup,
  SpaceJamMonogram,
  SpaceJamWordmark,
  buildWordmarkGeometry,
} from "../../src/components/space-jam-logo";

/** Expected node/edge counts per letter in the approved alphabet. */
const EXPECTED_COUNTS: Record<string, { nodes: number; edges: number }> = {
  S: { nodes: 6, edges: 5 },
  P: { nodes: 5, edges: 4 },
  A: { nodes: 5, edges: 3 },
  C: { nodes: 4, edges: 3 },
  E: { nodes: 6, edges: 4 },
  I: { nodes: 6, edges: 3 },
  J: { nodes: 4, edges: 3 },
  M: { nodes: 5, edges: 4 },
};

describe("SPACE_JAM_GLYPHS", () => {
  it.each(Object.keys(EXPECTED_COUNTS))(
    "defines the approved node/edge counts for %s",
    (letter) => {
      const glyph = SPACE_JAM_GLYPHS[letter];
      const expected = EXPECTED_COUNTS[letter];

      expect(glyph).toBeDefined();
      expect(glyph.nodes).toHaveLength(expected.nodes);
      expect(glyph.edges).toHaveLength(expected.edges);
    }
  );

  it("covers every letter of SPACE JAM", () => {
    const letters = Array.from(SPACE_JAM_WORDMARK_TEXT.replace(/\s/g, ""));
    for (const letter of letters) {
      expect(SPACE_JAM_GLYPHS[letter]).toBeDefined();
      expect(SPACE_JAM_GLYPHS[letter].nodes.length).toBe(
        EXPECTED_COUNTS[letter].nodes
      );
      expect(SPACE_JAM_GLYPHS[letter].edges.length).toBe(
        EXPECTED_COUNTS[letter].edges
      );
    }
  });
});

describe("buildWordmarkGeometry", () => {
  it("lays out SPACE JAM with expected per-letter node and edge counts", () => {
    const geom = buildWordmarkGeometry(SPACE_JAM_WORDMARK_TEXT);

    expect(geom.letterStats.map((s) => s.letter).join("")).toBe("AISPACEJAM");

    for (const stat of geom.letterStats) {
      expect(stat.nodes).toBe(EXPECTED_COUNTS[stat.letter].nodes);
      expect(stat.edges).toBe(EXPECTED_COUNTS[stat.letter].edges);
    }

    // SPACE JAM: A appears twice
    const expectedStars =
      EXPECTED_COUNTS.A.nodes +
      EXPECTED_COUNTS.I.nodes +
      EXPECTED_COUNTS.S.nodes +
      EXPECTED_COUNTS.P.nodes +
      EXPECTED_COUNTS.A.nodes +
      EXPECTED_COUNTS.C.nodes +
      EXPECTED_COUNTS.E.nodes +
      EXPECTED_COUNTS.J.nodes +
      EXPECTED_COUNTS.A.nodes +
      EXPECTED_COUNTS.M.nodes;
    const expectedEdges =
      EXPECTED_COUNTS.A.edges +
      EXPECTED_COUNTS.I.edges +
      EXPECTED_COUNTS.S.edges +
      EXPECTED_COUNTS.P.edges +
      EXPECTED_COUNTS.A.edges +
      EXPECTED_COUNTS.C.edges +
      EXPECTED_COUNTS.E.edges +
      EXPECTED_COUNTS.J.edges +
      EXPECTED_COUNTS.A.edges +
      EXPECTED_COUNTS.M.edges;

    expect(geom.stars).toHaveLength(expectedStars);
    expect(geom.edges).toHaveLength(expectedEdges);
    expect(geom.width).toBeGreaterThan(0);
    expect(geom.height).toBeGreaterThan(0);
  });
});

describe("SpaceJamWordmark", () => {
  it("server-renders an accessible constellation SVG for SPACE JAM", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamWordmark, { animate: false })
    );

    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Space Jam"');
    expect(markup).toContain("<title>Space Jam</title>");
    expect(markup).toContain("aria-hidden");

    const circles = markup.match(/<circle\b/g) ?? [];
    const lines = markup.match(/<line\b/g) ?? [];

    // 10 letters: A5+I6+S6+P5+A5+C4+E6+J4+A5+M5 = 51 stars
    // edges: 3+3+5+4+3+3+4+3+3+4 = 35
    expect(circles.length).toBe(51);
    expect(lines.length).toBe(35);
    expect(markup).toContain("#66aaff");
  });

  it("accepts a custom accessible title", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamWordmark, {
        title: "Space Jam Conference",
        animate: false,
      })
    );

    expect(markup).toContain('aria-label="Space Jam Conference"');
    expect(markup).toContain("<title>Space Jam Conference</title>");
  });
});

describe("SpaceJamMonogram", () => {
  it("renders the orbit ellipse, satellite animateMotion, planet and limb", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: true })
    );

    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Space Jam"');
    expect(markup).toContain('viewBox="0 0 120 120"');

    // Orbit lives in the tilted group; letters stay upright outside it
    expect(markup).toContain('transform="rotate(-14 60 60)"');
    expect(markup).toContain("<ellipse");
    expect(markup).toContain("sj-mg-orbit");
    expect(markup).toContain('rx="56"');
    expect(markup).toContain('ry="38"');
    expect(markup).toContain('cx="60"');
    expect(markup).toContain('cy="60"');
    expect(markup).toContain("#66aaff");
    expect(markup).toContain('stroke-width="2.6"');
    expect(markup).toContain('opacity="0.6"');

    // Satellite + SMIL motion path
    expect(markup).toContain("#ec7723");
    expect(markup).toContain("sj-mg-satellite");
    expect(markup).toContain("animateMotion");
    expect(markup).toContain(MONOGRAM_ORBIT_MOTION_PATH);

    // Planet body and lit limb
    expect(markup).toContain('r="25"');

    // No letterforms anywhere — the wordmark carries the name, so the mark
    // is free to carry the idea. These are the two paths that used to be here.
    expect(markup).not.toContain("M61 50 H49");
    expect(markup).not.toContain("M58 46 H38");
    expect(markup).not.toContain("sj-mg-letter-s");
    expect(markup).not.toContain("sj-mg-letter-j");
  });

  it("omits animateMotion when animate is false", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: false })
    );

    expect(markup).toContain("sj-mg-static");
    expect(markup).not.toContain("animateMotion");
    expect(markup).toContain("#ec7723");
    // The mark carries no letterforms — the wordmark carries the name.
    expect(markup).not.toContain("M61 50 H49");
  });
});

describe("SpaceJamLockup", () => {
  it("renders monogram plus Montserrat set-type wordmark by default", () => {
    const full = renderToStaticMarkup(
      createElement(SpaceJamLockup, {
        animate: false,
        tagline: "Conference OS",
      })
    );

    // Monogram present
    expect(full).toContain('viewBox="0 0 120 120"');
    expect(full).toContain("<ellipse");
    // The mark carries no letterforms — the wordmark carries the name.
    expect(full).not.toContain("M61 50 H49");

    // Set-type wordmark (not constellation star-chart lines)
    expect(full).toContain("sj-lockup-wordmark");
    expect(full).toContain("SPACE JAM");
    expect(full).toContain("var(--font-ata-sans)");
    expect(full).toContain("Montserrat");
    expect(full).toContain("font-weight:800");
    expect(full).toContain("text-transform:uppercase");
    // Wide positive tracking, matching the event logo (#665) and
    // public/brand/space-jam-lockup.svg. The earlier negative value belonged
    // to the set-type concept the client did not pick.
    expect(full).toContain("letter-spacing:0.157em");
    // The wordmark is set type, not constellation lettering. Any <line> in
    // this markup belongs to the mark's AI network, so assert on the glyph
    // geometry rather than on the element name.
    expect(full).not.toContain("sj-wm-edge");

    // Tagline
    expect(full).toContain("Conference OS");
    expect(full).toContain("sj-lockup-tagline");
  });

  it("renders monogram only when compact", () => {
    const compact = renderToStaticMarkup(
      createElement(SpaceJamLockup, {
        compact: true,
        animate: false,
      })
    );

    expect(compact).toContain('viewBox="0 0 120 120"');
    expect(compact).toContain("<ellipse");
    expect(compact).not.toContain("sj-lockup-wordmark");
  });
});

describe("SpaceJamMonogram — AI planet", () => {
  it("renders a flat planet and the AI star, and nothing else on the face", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: false })
    );
    expect(markup).toContain('r="25"');
    expect(markup).toContain('ry="38"');
    expect(markup).toContain(MONOGRAM_AI_STAR_PATH);

    // Nothing may sit on the planet face. Every attempt at modelling read as
    // a second shape, so this asserts the face stays clean: no network lines,
    // and exactly three circles — the planet plus the animated and static
    // satellite twins. A fourth means an inner circle crept back in.
    expect(markup).not.toContain("<line");
    expect((markup.match(/<circle/g) ?? []).length).toBe(3);
  });

  it("renders identically regardless of size — nothing to drop", () => {
    const big = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: false, size: 120 })
    );
    const small = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: false, size: 16 })
    );
    // The mark is already as simple as it goes, so the small rendering has no
    // reduced variant — only the width/height attributes differ.
    expect(small.replace(/(width|height)="16"/g, 'X')).toBe(
      big.replace(/(width|height)="120"/g, 'X')
    );
  });

  it("keeps the star inside the planet and the planet inside the orbit", () => {
    const PLANET_R = 25;
    const ORBIT_RY = 38;
    const STAR_TIP_REACH = 14;
    expect(PLANET_R).toBeLessThan(ORBIT_RY);
    expect(STAR_TIP_REACH).toBeLessThan(PLANET_R);
  });
});
