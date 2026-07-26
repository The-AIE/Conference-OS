/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  MIRROR_LABEL,
  findMirrorIssue,
} from "./generate-status.mjs";

const labeled = (number) => ({
  number,
  labels: [{ name: MIRROR_LABEL }],
});

test("importing the module does not execute the generator", () => {
  // The direct-execution guard is what makes this file testable at all: without
  // it, importing would shell out to `gh` and fail in any offline runner.
  assert.equal(typeof findMirrorIssue, "function");
});

test("returns null when no issue carries the mirror label", () => {
  assert.equal(findMirrorIssue([]), null);
  assert.equal(
    findMirrorIssue([{ number: 4, labels: [{ name: "bug" }] }]),
    null
  );
});

test("finds the mirror issue by label, not by title", () => {
  // Matched by label so a hand-retitle cannot orphan the mirror and start a
  // duplicate on the next scheduled run.
  assert.equal(findMirrorIssue([labeled(21)]), 21);
});

test("ignores issues that merely have other labels", () => {
  const issues = [
    { number: 8, labels: [{ name: "risk" }, { name: "bug" }] },
    labeled(19),
  ];
  assert.equal(findMirrorIssue(issues), 19);
});

test("converges on the oldest mirror when duplicates exist", () => {
  // Two mirrors should never happen, but if they do, repeated runs must settle
  // on one rather than alternating and splitting history between them.
  assert.equal(findMirrorIssue([labeled(90), labeled(12), labeled(51)]), 12);
});

test("tolerates issues with a missing labels array", () => {
  // `gh issue list --json number,labels` has returned label-less shapes before;
  // a status refresh must not crash the workflow over it.
  assert.equal(findMirrorIssue([{ number: 3 }, labeled(7)]), 7);
});

test("tolerates a non-array payload instead of throwing", () => {
  assert.equal(findMirrorIssue(null), null);
  assert.equal(findMirrorIssue(undefined), null);
});
