#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Turn raw generated Space Jam portraits into the committed web assets.
 *
 * Usage:
 *   node scripts/process-space-jam-portraits.mjs <src-dir> [<src-dir> ...]
 *
 * Each source file is named <slug>.<ext> (the slug must match a `slug` in
 * scripts/space-jam-portrait-briefs.json). For each one we:
 *
 *   1. Trim any near-white margin. The generator intermittently mats the
 *      painting inside a white "trading card" border no matter how firmly the
 *      prompt forbids it, so we crop it off here rather than re-rolling the
 *      image. Deterministic and self-healing.
 *   2. Center-crop to a square on the trimmed content.
 *   3. Resize to 512x512 and write public/avatars/space-jam/<slug>.webp.
 *
 * Requires `sharp`, which is already a transitive dep of the Next toolchain.
 *
 * Full workflow for adding a cast member, including the two failure modes this
 * cast has already hit: docs/runbooks/space-jam-demo-assets.md
 */

import { readdir, mkdir, readFile } from "node:fs/promises";
import { join, extname, basename } from "node:path";
import sharp from "sharp";

const OUT_DIR = "public/avatars/space-jam";
const SIZE = 512;
/** A pixel counts as "border" if every channel is at least this bright. */
const WHITE_THRESHOLD = 226;
/** A row/column is border if at least this fraction of it is near-white. */
const ROW_WHITE_RATIO = 0.92;

async function loadKnownSlugs() {
  const raw = await readFile("scripts/space-jam-portrait-briefs.json", "utf8");
  return new Set(JSON.parse(raw).cast.map((c) => c.slug));
}

/**
 * Find the bounding box of actual artwork, ignoring near-white matting on any
 * side. Returns null when the image is entirely "border" (never expected —
 * treated as a hard error by the caller so a blank asset can't ship).
 */
function contentBounds(data, width, height, channels) {
  const isWhiteAt = (x, y) => {
    const i = (y * width + x) * channels;
    return (
      data[i] >= WHITE_THRESHOLD &&
      data[i + 1] >= WHITE_THRESHOLD &&
      data[i + 2] >= WHITE_THRESHOLD
    );
  };
  const rowIsBorder = (y) => {
    let white = 0;
    for (let x = 0; x < width; x++) if (isWhiteAt(x, y)) white++;
    return white / width >= ROW_WHITE_RATIO;
  };
  const colIsBorder = (x) => {
    let white = 0;
    for (let y = 0; y < height; y++) if (isWhiteAt(x, y)) white++;
    return white / height >= ROW_WHITE_RATIO;
  };

  let top = 0;
  while (top < height - 1 && rowIsBorder(top)) top++;
  let bottom = height - 1;
  while (bottom > top && rowIsBorder(bottom)) bottom--;
  let left = 0;
  while (left < width - 1 && colIsBorder(left)) left++;
  let right = width - 1;
  while (right > left && colIsBorder(right)) right--;

  const w = right - left + 1;
  const h = bottom - top + 1;
  if (w < 16 || h < 16) return null;
  return { left, top, width: w, height: h };
}

async function processOne(srcPath, slug) {
  const src = sharp(srcPath).rotate();
  const { data, info } = await src
    .clone()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const bounds = contentBounds(data, info.width, info.height, info.channels);
  if (!bounds) throw new Error(`${slug}: image is blank after border trim`);

  // Largest centered square that fits inside the trimmed artwork.
  const side = Math.min(bounds.width, bounds.height);
  const region = {
    left: bounds.left + Math.floor((bounds.width - side) / 2),
    top: bounds.top + Math.floor((bounds.height - side) / 2),
    width: side,
    height: side,
  };

  const trimmedPx = info.width * info.height - bounds.width * bounds.height;
  await sharp(srcPath)
    .rotate()
    .extract(region)
    .resize(SIZE, SIZE, { fit: "cover" })
    .webp({ quality: 82 })
    .toFile(join(OUT_DIR, `${slug}.webp`));

  return { slug, trimmed: trimmedPx > 0, side };
}

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error(
    "Usage: node scripts/process-space-jam-portraits.mjs <src-dir> [<src-dir> ...]",
  );
  process.exit(1);
}

const knownSlugs = await loadKnownSlugs();
await mkdir(OUT_DIR, { recursive: true });

let ok = 0;
const problems = [];
const unknown = [];

for (const dir of dirs) {
  for (const entry of (await readdir(dir)).sort()) {
    if (entry.startsWith("_") || entry.startsWith(".")) continue;
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(extname(entry).toLowerCase()))
      continue;
    const slug = basename(entry, extname(entry));
    if (!knownSlugs.has(slug)) {
      unknown.push(slug);
      continue;
    }
    try {
      const r = await processOne(join(dir, entry), slug);
      ok++;
      console.log(`  ${r.trimmed ? "trimmed+" : "        "}wrote ${slug}.webp`);
    } catch (err) {
      problems.push(`${slug}: ${err.message}`);
    }
  }
}

console.log(`\n${ok} portrait(s) written to ${OUT_DIR}`);
if (unknown.length)
  console.warn(`Skipped (no brief entry): ${unknown.join(", ")}`);
if (problems.length) {
  console.error(`Failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
