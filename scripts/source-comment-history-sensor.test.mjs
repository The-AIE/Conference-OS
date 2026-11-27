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
  defaultBaseRef,
  extractComments,
  findNewSourceCommentHistory,
  formatSourceCommentHistory,
  runSourceCommentHistorySensor,
  unexpectedSourceCommentHistory,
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

test("extracts line comments between JSX attributes", () => {
  const source = [
    "const view = (",
    "  <Widget",
    "    first={1}",
    "    // round-3 review finding",
    "    second={2}",
    "  />",
    ");",
  ].join("\n");
  assert.deepEqual(
    extractComments("src/example.tsx", source).map(({ text }) => text),
    ["// round-3 review finding"]
  );
});

test("extracts JSX block comments", () => {
  const source = "const view = <Widget>{/* PR #1571 review */}</Widget>;";
  assert.deepEqual(
    extractComments("src/example.tsx", source).map(({ text }) => text),
    ["/* PR #1571 review */"]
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
    "// review fix",
    "// CodeRabbit review caught this",
    "// HIGH finding",
    "// finding 3",
    "// See https://github.com/The-AIE/Conference-OS/issues/999999.",
    "// See https://github.com/the-aie/conference-os/PULL/999999.",
  ]) {
    assert.ok(commentViolationReason(comment), comment);
  }
});

test("fails closed when the default merge-base cannot be resolved", () => {
  const failure = new Error("missing origin/main");
  assert.throws(
    () => defaultBaseRef(ROOT, () => { throw failure; }),
    /cannot resolve the merge-base/
  );

  const errors = [];
  assert.equal(
    runSourceCommentHistorySensor({
      root: path.join(ROOT, "does-not-exist"),
      files: [],
      error: (message) => errors.push(message),
    }),
    2
  );
  assert.deepEqual(errors, [
    "CANNOT EVALUATE: cannot resolve the merge-base of origin/main and HEAD",
  ]);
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

test("only reports violations beyond the merge-base multiset", () => {
  const finding = {
    file: "src/example.ts",
    line: 1,
    reason: "narrates review history",
    comment: "// round-3 review finding",
  };
  assert.deepEqual(unexpectedSourceCommentHistory([finding], [finding]), []);
  assert.deepEqual(unexpectedSourceCommentHistory([finding, finding], [finding]), [finding]);
});

test("the src tree contains no new private issue shorthand or review narration", () => {
  const findings = findNewSourceCommentHistory({ root: ROOT, baseRef: "origin/main" });
  assert.deepEqual(
    findings,
    [],
    `source comment history found:\n${formatSourceCommentHistory(findings)
      .map((line) => ` - ${line}`)
      .join("\n")}`
  );
});
