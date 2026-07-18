/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// One-off script (NEXT.md Queue 1 follow-up, Mark 2026-07-17): prepend a
// copyright header to every first-party source file. Safe to re-run —
// skips files that already have the header. Not wired into any npm script
// on purpose; run manually with `node scripts/add-copyright-headers.mjs`.
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const HEADER_TS = `/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
`;

const MARKER = "Copyright (c) 2026 Mark R. Hinkle";

const files = execSync(
  `git ls-files -- 'src/*.ts' 'src/*.tsx' 'src/**/*.ts' 'src/**/*.tsx' 'prisma/*.ts' 'prisma/**/*.ts' 'scripts/*.ts' 'scripts/*.mjs' 'scripts/*.js' 'tests/**/*.ts' | grep -v '\\.d\\.ts$'`,
  { cwd: process.cwd(), encoding: "utf8" }
)
  .split("\n")
  .filter(Boolean);

let changed = 0;
let skipped = 0;

for (const file of files) {
  const content = readFileSync(file, "utf8");
  if (content.includes(MARKER)) {
    skipped++;
    continue;
  }
  // Shebang lines and directive comments (e.g. "use client", "use server")
  // must stay the first line of the file — insert the header after any
  // leading shebang/directive line instead of before it.
  const leadMatch = content.match(/^(#!.*\n|["']use (client|server)["'];?\n)/);
  const next = leadMatch
    ? leadMatch[1] + HEADER_TS + content.slice(leadMatch[1].length)
    : HEADER_TS + content;
  writeFileSync(file, next, "utf8");
  changed++;
}

console.log(`Stamped ${changed} files, skipped ${skipped} already-stamped files.`);
