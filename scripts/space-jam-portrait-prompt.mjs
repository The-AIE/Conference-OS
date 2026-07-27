#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Print the exact image-generation prompt for one or more Space Jam cast
 * members, assembled from scripts/space-jam-portrait-briefs.json.
 *
 * The whole point of this script is that nobody has to re-derive how a prompt
 * is put together, or retype the style spec and risk drifting off-style. Copy
 * what it prints straight into the image tool.
 *
 * Usage:
 *   node scripts/space-jam-portrait-prompt.mjs <slug> [<slug> ...]
 *   node scripts/space-jam-portrait-prompt.mjs --all
 *   node scripts/space-jam-portrait-prompt.mjs --missing   # only slugs with no committed webp
 *   node scripts/space-jam-portrait-prompt.mjs --list      # slugs + roles, no prompts
 *
 * See docs/runbooks/space-jam-demo-assets.md for the full workflow.
 */

import { readFileSync, existsSync } from "node:fs";

const BRIEFS = "scripts/space-jam-portrait-briefs.json";
const ART_DIR = "public/avatars/space-jam";

const { styleSpec, cast } = JSON.parse(readFileSync(BRIEFS, "utf8"));

/** The one true prompt assembly. Keep this in sync with nothing — it IS the source. */
function buildPrompt(member) {
  return `${styleSpec.framing}\n\nSUBJECT: ${member.subject}\n\n${styleSpec.render}`;
}

const hasArt = (slug) => existsSync(`${ART_DIR}/${slug}.webp`);

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error(
    "Usage: node scripts/space-jam-portrait-prompt.mjs <slug>... | --all | --missing | --list",
  );
  process.exit(1);
}

if (args.includes("--list")) {
  for (const m of cast) {
    console.log(
      `${m.slug.padEnd(22)} ${m.role.padEnd(12)} ${m.archetype.padEnd(8)} ${hasArt(m.slug) ? "" : "(NO ART)"}`,
    );
  }
  process.exit(0);
}

let selected;
if (args.includes("--all")) selected = cast;
else if (args.includes("--missing")) selected = cast.filter((m) => !hasArt(m.slug));
else {
  selected = [];
  for (const slug of args) {
    const m = cast.find((c) => c.slug === slug);
    if (!m) {
      console.error(`Unknown slug '${slug}'. Run with --list to see valid slugs.`);
      process.exit(1);
    }
    selected.push(m);
  }
}

if (selected.length === 0) {
  console.log("Nothing to generate — every brief already has a committed portrait.");
  process.exit(0);
}

console.log(
  `# ${selected.length} prompt(s). Generate each at aspect_ratio=${styleSpec.aspectRatio}, ` +
    `resolution=${styleSpec.resolution}, model=${styleSpec.model}.\n` +
    `# Save each result as <slug>.png, then run:\n` +
    `#   node scripts/process-space-jam-portraits.mjs <download-dir>\n`,
);

for (const m of selected) {
  console.log(`\n${"═".repeat(78)}`);
  console.log(`# ${m.slug}  —  ${m.name}  (${m.role}, ${m.archetype})`);
  if (m.subjectNote) console.log(`# NOTE: ${m.subjectNote}`);
  console.log(`${"═".repeat(78)}\n`);
  console.log(buildPrompt(m));
}
