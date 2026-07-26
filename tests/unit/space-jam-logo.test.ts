/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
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

    expect(geom.letterStats.map((s) => s.letter).join("")).toBe("SPACEJAM");

    for (const stat of geom.letterStats) {
      expect(stat.nodes).toBe(EXPECTED_COUNTS[stat.letter].nodes);
      expect(stat.edges).toBe(EXPECTED_COUNTS[stat.letter].edges);
    }

    // SPACE JAM: A appears twice
    const expectedStars =
      EXPECTED_COUNTS.S.nodes +
      EXPECTED_COUNTS.P.nodes +
      EXPECTED_COUNTS.A.nodes +
      EXPECTED_COUNTS.C.nodes +
      EXPECTED_COUNTS.E.nodes +
      EXPECTED_COUNTS.J.nodes +
      EXPECTED_COUNTS.A.nodes +
      EXPECTED_COUNTS.M.nodes;
    const expectedEdges =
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

    // 8 letters: S6+P5+A5+C4+E6+J4+A5+M5 = 40 stars; edges 5+4+3+3+4+3+3+4 = 29
    expect(circles.length).toBe(40);
    expect(lines.length).toBe(29);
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
  it("renders the orbit ellipse and satellite", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: true })
    );

    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Space Jam"');
    expect(markup).toContain('viewBox="0 0 120 120"');
    expect(markup).toContain("<ellipse");
    expect(markup).toContain("#66aaff");
    expect(markup).toContain("#ec7723");
    expect(markup).toContain("sj-mg-orbit");
    expect(markup).toContain("sj-mg-satellite");
    expect(markup).toContain("animateMotion");
    expect(markup).toContain(
      "M60,48 a44,20 0 1,1 0,40 a44,20 0 1,1 0,-40"
    );
  });

  it("omits animateMotion when animate is false", () => {
    const markup = renderToStaticMarkup(
      createElement(SpaceJamMonogram, { animate: false })
    );

    expect(markup).toContain("sj-mg-static");
    expect(markup).not.toContain("animateMotion");
    expect(markup).toContain("#ec7723");
  });
});

describe("SpaceJamLockup", () => {
  it("renders the wordmark by default and monogram when compact", () => {
    const full = renderToStaticMarkup(
      createElement(SpaceJamLockup, {
        animate: false,
        tagline: "Conference OS",
      })
    );
    const compact = renderToStaticMarkup(
      createElement(SpaceJamLockup, {
        compact: true,
        animate: false,
      })
    );

    expect(full).toContain("<line");
    expect(full).toContain("Conference OS");
    expect(compact).toContain('viewBox="0 0 120 120"');
    expect(compact).toContain("<ellipse");
  });
});
