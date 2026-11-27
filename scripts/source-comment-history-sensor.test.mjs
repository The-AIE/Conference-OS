/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  commentViolationReason,
  extractComments,
  findSourceCommentHistory,
  formatSourceCommentHistory,
} from "./source-comment-history-sensor.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("extracts comments without treating strings as comments", () => {
  const source = [
    'const text = "issue #123 and round-2 review finding";',
    "// Keep this plain.",
    "/* PR #456 review */",
  ].join("\n");
  assert.deepEqual(
    extractComments("src/example.ts", source).map(({ text }) => text),
    ["// Keep this plain.", "/* PR #456 review */"]
  );
});

test("rejects private-number shorthand and review narration", () => {
  for (const comment of [
    "// issue #1464 introduced this",
    "// #1571",
    "// round-3 review finding",
    "// Codex #1583",
    "// Devin #45",
    "// Claude #91",
    "// per review, keep this",
    "// PR #1571 review",
  ]) {
    assert.ok(commentViolationReason(comment), comment);
  }
});

test("allows plain rationale, ADR links, and canonical repository links", () => {
  for (const comment of [
    "// Keep the write atomic so a retry cannot split state.",
    "// See docs/adr/001-example.md.",
    "// See https://github.com/The-AIE/Conference-OS/issues/413.",
    "// See https://github.com/The-AIE/Conference-OS/pull/427.",
  ]) {
    assert.equal(commentViolationReason(comment), null, comment);
  }
});

test("the src tree contains no private issue shorthand or review narration", () => {
  const findings = findSourceCommentHistory({ root: ROOT });
  assert.deepEqual(
    findings,
    [],
    `source comment history found:\n${formatSourceCommentHistory(findings)
      .map((line) => ` - ${line}`)
      .join("\n")}`
  );
});
