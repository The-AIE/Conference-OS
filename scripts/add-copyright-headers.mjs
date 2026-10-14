/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Stamps the ConferenceOS copyright + SPDX license header on every
// first-party source file, and migrates any file still carrying the legacy
// pre-AGPL "All Rights Reserved" block (#1071). Safe to re-run: files that
// already carry the current header are skipped. Not wired into any npm
// script on purpose; run manually with `node scripts/add-copyright-headers.mjs`.
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { LICENSE_HEADER_MARKER, LICENSE_HEADER_PATHSPECS } from "./license-header-paths.mjs";

const HEADER_TS = `/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
`;
const HEADER_HASH = `# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
`;

const MARKER = LICENSE_HEADER_MARKER;

// Legacy block body (the lines between `/**` and ` */`) from the
// pre-open-source era. Replaced in place so file layout is preserved.
const LEGACY_BODY =
  " * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.\n" +
  " * Unauthorized copying, modification, or distribution of this file,\n" +
  " * via any medium, is strictly prohibited.\n";
const CURRENT_BODY =
  " * Copyright (c) 2026 Mark R. Hinkle\n" +
  " * SPDX-License-Identifier: AGPL-3.0-or-later\n";

const STAMP_PATHSPECS = LICENSE_HEADER_PATHSPECS.map((p) => `'${p}'`).join(" ");

// Pass --migrate-all to rewrite the legacy block in every tracked file,
// not just the stamping globs below.
const migrateAll = process.argv.includes("--migrate-all");

const listCmd = migrateAll
  ? `git grep -l --fixed-strings "via any medium, is strictly prohibited."`
  : `git ls-files -- ${STAMP_PATHSPECS}`;

const files = execSync(listCmd, { cwd: process.cwd(), encoding: "utf8" })
  .split("\n")
  .filter(Boolean);

let stamped = 0;
let migrated = 0;
let skipped = 0;

for (const file of files) {
  const content = readFileSync(file, "utf8");
  if (content.includes(LEGACY_BODY)) {
    writeFileSync(file, content.split(LEGACY_BODY).join(CURRENT_BODY), "utf8");
    migrated++;
    continue;
  }
  if (content.includes(MARKER) || migrateAll) {
    skipped++;
    continue;
  }
  if (file.endsWith(".sh")) {
    const shebang = content.match(/^#!.*\n/);
    writeFileSync(
      file,
      shebang ? shebang[0] + HEADER_HASH + content.slice(shebang[0].length) : HEADER_HASH + content,
      "utf8"
    );
    stamped++;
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
  stamped++;
}

console.log(
  `Migrated ${migrated} legacy headers, stamped ${stamped} new files, skipped ${skipped} current files.`
);
