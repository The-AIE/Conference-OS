#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Verify every Space Jam sponsor logo fits inside its own canvas.
 *
 * These lockups declare a font *stack* rather than embedding glyph outlines, so
 * the text that actually renders depends on the viewer's machine. A viewBox
 * sized to just fit in Helvetica silently clips the last character the moment a
 * wider fallback is substituted — that is how "PARSEC VENTURES" lost its final
 * S and shipped that way. Eyeballing the SVGs will not catch it, because the
 * machine that renders them for review is usually not the machine that clips.
 *
 * So: rasterize each logo and look for ink in the outermost pixels. Any ink
 * that differs from the logo's own background colour means content is running
 * off the edge.
 *
 * Run after every edit to scripts/generate-space-jam-sponsor-logos.mjs:
 *   node scripts/check-space-jam-logos.mjs
 *
 * Exits non-zero if any logo clips.
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

const DIR = "public/sponsors/space-jam";
/** Rasterize wide so a one-unit overflow is several pixels and can't be missed. */
const RENDER_WIDTH = 1000;
/** How many pixels deep to inspect at each edge. */
const EDGE = 3;
/** Per-channel delta from the background before a pixel counts as content. */
const INK_DELTA = 60;

const files = (await readdir(DIR)).filter((f) => f.endsWith(".svg")).sort();
if (files.length === 0) {
  console.error(`No SVGs found in ${DIR}`);
  process.exit(1);
}

let failures = 0;

for (const file of files) {
  const { data, info } = await sharp(join(DIR, file), { density: 300 })
    .resize({ width: RENDER_WIDTH })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  const at = (x, y) => {
    const i = (y * width + x) * channels;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };

  // The logo's own background: sample a corner, which is canvas by construction.
  const bg = at(0, 0);
  const isInk = (p) => {
    // Both transparent -> same thing, no ink.
    if (p[3] < 24 && bg[3] < 24) return false;
    if (Math.abs(p[3] - bg[3]) > INK_DELTA) return true;
    return (
      Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) >
      INK_DELTA
    );
  };

  const edges = {
    left: [],
    right: [],
    top: [],
    bottom: [],
  };
  for (let y = 0; y < height; y++) {
    for (let d = 0; d < EDGE; d++) {
      if (isInk(at(d, y))) edges.left.push(1);
      if (isInk(at(width - 1 - d, y))) edges.right.push(1);
    }
  }
  for (let x = 0; x < width; x++) {
    for (let d = 0; d < EDGE; d++) {
      if (isInk(at(x, d))) edges.top.push(1);
      if (isInk(at(x, height - 1 - d))) edges.bottom.push(1);
    }
  }

  const hit = Object.entries(edges)
    .filter(([, px]) => px.length > 0)
    .map(([side, px]) => `${side}=${px.length}px`);

  if (hit.length) {
    failures++;
    console.error(`CLIP  ${file.padEnd(44)} ${hit.join(" ")}`);
  } else {
    console.log(`ok    ${file}`);
  }
}

console.log(`\n${files.length - failures}/${files.length} logos clear of their edges.`);
if (failures) {
  console.error(
    "\nWiden the affected lockup: raise AVG_ADVANCE_EM or RIGHT_MARGIN in\n" +
      "scripts/generate-space-jam-sponsor-logos.mjs, regenerate, and re-run this check.",
  );
  process.exit(1);
}
