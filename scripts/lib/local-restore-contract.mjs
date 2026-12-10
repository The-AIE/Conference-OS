/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";

const START = "## Upgrade and restore a local install";
const END = "## 3. Upgrade a self-hosted install";

// SHA-256 of the reviewed raw section, INCLUDING both boundary lines. Any
// other section edit requires reviewing the entire procedure and deliberately
// updating this digest in the same PR. No Markdown, HTML or shell is parsed.
export const LOCAL_RESTORE_SHA256 = "0c4523c29798e7606d8002045ab04f045200e9952ece73ae8819c87a179c6943";

// Complete substitution list: two cosmetic prose spellings only. Neither
// variant nor canonical form occurs in a published command. No command,
// target, port, or path can vary.
export const LOCAL_RESTORE_PROSE_SUBSTITUTIONS = Object.freeze([
  Object.freeze(["Ctrl+C", "Ctrl-C"]),
  Object.freeze(["Next.js’s", "Next.js's"]),
]);

/**
 * Whitespace contract: CRLF becomes LF; trailing ASCII spaces/tabs on each
 * line are removed. Preserve leading/interior whitespace, blank-line count,
 * wrapping, bare CR and every other Unicode character. In particular, never
 * trim indentation or collapse whitespace inside quoted command arguments.
 * Bounds are unique literal source lines, not inferred rendered headings.
 */
export function checkLocalRestoreContract(text) {
  const fail = (reason, line = 1) => ({ line, detail: `local restore section contract: ${reason}` });
  const lines = text.replaceAll("\r\n", "\n").split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  const starts = [], ends = [];
  for (const [index, line] of lines.entries()) {
    if (line === START) starts.push(index);
    if (line === END) ends.push(index);
  }
  const start = starts[0], end = ends[0];
  if (starts.length !== 1 || ends.length !== 1 || end <= start)
    return fail("expected exactly one ordered pair of literal boundary lines", (start ?? 0) + 1);
  let section = lines.slice(start, end + 1).join("\n");
  for (const [variant, canonical] of LOCAL_RESTORE_PROSE_SUBSTITUTIONS) section = section.replaceAll(variant, canonical);
  const actual = createHash("sha256").update(section, "utf8").digest("hex");
  if (actual !== LOCAL_RESTORE_SHA256)
    return fail(`SHA-256 mismatch; expected ${LOCAL_RESTORE_SHA256}, actual ${actual}; review the entire section and update LOCAL_RESTORE_SHA256 in the same PR`, start + 1);
  return null;
}
