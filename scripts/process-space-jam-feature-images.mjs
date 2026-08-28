#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Turn raw generated Space Jam event-feature paintings into committed web
 * assets. Same trim-then-crop discipline as the portrait processor: the
 * generator intermittently mats the painting inside a white border.
 *
 * Usage:
 *   node scripts/process-space-jam-feature-images.mjs <src-dir> [<src-dir> ...]
 *
 * Each source file is named <slug>.<ext> matching a `slug` in
 * scripts/space-jam-feature-briefs.json. Output is the brief's publicPath
 * (webp, 1920×1080, 16:9 cover).
 *
 * See docs/runbooks/space-jam-demo-assets.md.
 */

import { mkdir, readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import sharp from "sharp";

const WIDTH = 1920;
const HEIGHT = 1080;
const WHITE_THRESHOLD = 226;
const ROW_WHITE_RATIO = 0.92;

async function loadBriefs() {
  const raw = await readFile("scripts/space-jam-feature-briefs.json", "utf8");
  const doc = JSON.parse(raw);
  const bySlug = new Map();
  for (const feature of doc.features) {
    bySlug.set(feature.slug, feature);
  }
  return bySlug;
}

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

function cover16x9(bounds) {
  const target = 16 / 9;
  const current = bounds.width / bounds.height;
  if (current > target) {
    const width = Math.round(bounds.height * target);
    return {
      left: bounds.left + Math.floor((bounds.width - width) / 2),
      top: bounds.top,
      width,
      height: bounds.height,
    };
  }
  const height = Math.round(bounds.width / target);
  return {
    left: bounds.left,
    top: bounds.top + Math.floor((bounds.height - height) / 2),
    width: bounds.width,
    height,
  };
}

async function processOne(srcPath, feature) {
  const rel = String(feature.publicPath || "").replace(/^\//, "");
  if (!rel.startsWith("events/") || !rel.endsWith(".webp")) {
    throw new Error(`${feature.slug}: publicPath must be /events/<slug>/….webp`);
  }
  const outPath = join("public", rel);

  const src = sharp(srcPath).rotate();
  const { data, info } = await src
    .clone()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const bounds = contentBounds(data, info.width, info.height, info.channels);
  if (!bounds) throw new Error(`${feature.slug}: image is blank after border trim`);

  const region = cover16x9(bounds);
  await mkdir(dirname(outPath), { recursive: true });
  await sharp(srcPath)
    .rotate()
    .extract(region)
    .resize(WIDTH, HEIGHT, { fit: "cover" })
    .webp({ quality: 82 })
    .toFile(outPath);

  const trimmedPx = info.width * info.height - bounds.width * bounds.height;
  return { slug: feature.slug, outPath, trimmed: trimmedPx > 0 };
}

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error(
    "Usage: node scripts/process-space-jam-feature-images.mjs <src-dir> [<src-dir> ...]",
  );
  process.exit(1);
}

const briefs = await loadBriefs();

let ok = 0;
const problems = [];
const unknown = [];

for (const dir of dirs) {
  for (const entry of (await readdir(dir)).sort()) {
    if (entry.startsWith("_") || entry.startsWith(".")) continue;
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(extname(entry).toLowerCase()))
      continue;
    const slug = basename(entry, extname(entry));
    const feature = briefs.get(slug);
    if (!feature) {
      unknown.push(slug);
      continue;
    }
    try {
      const r = await processOne(join(dir, entry), feature);
      ok++;
      console.log(`  ${r.trimmed ? "trimmed+" : "        "}wrote ${r.outPath}`);
    } catch (err) {
      problems.push(`${slug}: ${err.message}`);
    }
  }
}

console.log(`\n${ok} feature image(s) written`);
if (unknown.length)
  console.warn(`Skipped (no brief entry): ${unknown.join(", ")}`);
if (problems.length) {
  console.error(`Failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
