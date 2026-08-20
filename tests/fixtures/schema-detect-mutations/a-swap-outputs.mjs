/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Regression fixture for mutation (a): swap the two $GITHUB_OUTPUT writes
 * so a schema-relevant match emits schema=false. Every schema PR then
 * skips the Neon rehearsal. The suite must FAIL this fixture's verdict
 * against prisma/schema.prisma (expected schema=true).
 */
import { appendFileSync, readFileSync } from "node:fs";

import {
  classifyChangedFiles,
  parseChangedFiles,
} from "../../../scripts/detect-schema-paths.mjs";

const classified = classifyChangedFiles(
  parseChangedFiles(readFileSync(0, "utf8"))
);
// SWAPPED: a match writes false; a non-match writes true.
const schema = classified.schema ? "false" : "true";
const line = `schema=${schema}\n`;
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, line);
}
console.log(line.trimEnd());
