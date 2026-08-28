#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Print the exact image-generation prompt for Space Jam event feature art,
 * assembled from scripts/space-jam-feature-briefs.json plus the locked
 * portrait render spec in scripts/space-jam-portrait-briefs.json.
 *
 * The portrait render block is the source of painted-realism truth — this
 * script concatenates it rather than copying it, so the two asset families
 * cannot drift. Copy what it prints straight into the image tool.
 *
 * Usage:
 *   node scripts/space-jam-feature-prompt.mjs <slug> [<slug> ...]
 *   node scripts/space-jam-feature-prompt.mjs --all
 *   node scripts/space-jam-feature-prompt.mjs --missing
 *   node scripts/space-jam-feature-prompt.mjs --list
 *
 * See docs/runbooks/space-jam-demo-assets.md for the full workflow.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FEATURE_BRIEFS = "scripts/space-jam-feature-briefs.json";
const PORTRAIT_BRIEFS = "scripts/space-jam-portrait-briefs.json";

const featuresDoc = JSON.parse(readFileSync(FEATURE_BRIEFS, "utf8"));
const portraitsDoc = JSON.parse(readFileSync(PORTRAIT_BRIEFS, "utf8"));

function publicFile(feature) {
  const rel = String(feature.publicPath || "").replace(/^\//, "");
  return join(process.cwd(), "public", rel);
}

function hasArt(feature) {
  return existsSync(publicFile(feature));
}

/** The one true prompt assembly. Portrait render is locked; framing is ours. */
function buildPrompt(feature) {
  return `${featuresDoc.styleSpec.framing}\n\nSUBJECT: ${feature.subject}\n\n${portraitsDoc.styleSpec.render}`;
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error(
    "Usage: node scripts/space-jam-feature-prompt.mjs <slug>... | --all | --missing | --list",
  );
  process.exit(1);
}

const catalog = featuresDoc.features;
if (!Array.isArray(catalog) || catalog.length === 0) {
  console.error("No feature briefs in", FEATURE_BRIEFS);
  process.exit(1);
}

if (args.includes("--list")) {
  for (const f of catalog) {
    console.log(
      `${f.slug.padEnd(22)} ${f.eventSlug.padEnd(22)} ${hasArt(f) ? "" : "(NO ART)"}`,
    );
  }
  process.exit(0);
}

let selected;
if (args.includes("--all")) selected = catalog;
else if (args.includes("--missing")) selected = catalog.filter((f) => !hasArt(f));
else {
  selected = [];
  for (const slug of args) {
    const f = catalog.find((c) => c.slug === slug);
    if (!f) {
      console.error(`Unknown slug '${slug}'. Run with --list to see valid slugs.`);
      process.exit(1);
    }
    selected.push(f);
  }
}

if (selected.length === 0) {
  console.log("Nothing to generate — every feature brief already has committed art.");
  process.exit(0);
}

console.log(
  `# ${selected.length} prompt(s). Generate each at aspect_ratio=${featuresDoc.styleSpec.aspectRatio}, ` +
    `resolution=${featuresDoc.styleSpec.resolution}, model=${featuresDoc.styleSpec.model}.\n` +
    `# Save each result as <slug>.png, then run:\n` +
    `#   node scripts/process-space-jam-feature-images.mjs <download-dir>\n`,
);

for (const f of selected) {
  console.log(`\n${"═".repeat(78)}`);
  console.log(`# ${f.slug}  —  ${f.eventSlug}`);
  console.log(`${"═".repeat(78)}\n`);
  console.log(buildPrompt(f));
}
