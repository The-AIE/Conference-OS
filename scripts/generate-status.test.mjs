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
  withoutMirrorIssue,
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

test("excludes the mirror issue from the reported issue set (#680)", () => {
  // The mirror's body is the whole report, so it mentions every epic number.
  // groupEpics treats `#<epic>` in a body as a child link — so leaving the
  // mirror in made the report a child of all 12 epics and made childless
  // epics look occupied.
  const issues = [
    { number: 49, title: "Segment engine (EPIC)", labels: [], body: "" },
    {
      number: 673,
      title: "ConferenceOS status (auto-generated mirror)",
      labels: [{ name: MIRROR_LABEL }],
      body: "### #49 — Segment engine (EPIC)\n### #51 — Directory (EPIC)",
    },
  ];

  const kept = withoutMirrorIssue(issues);
  assert.deepEqual(
    kept.map((i) => i.number),
    [49]
  );
});

test("keeps ordinary issues that merely reference an epic", () => {
  // The filter must key on the label, not on "looks self-referential" — a real
  // child issue also quotes its epic number.
  const issues = [
    { number: 700, title: "Child work", labels: [{ name: "bug" }], body: "Part of #49." },
  ];
  assert.equal(withoutMirrorIssue(issues).length, 1);
});

test("withoutMirrorIssue tolerates a non-array payload", () => {
  assert.deepEqual(withoutMirrorIssue(null), []);
  assert.deepEqual(withoutMirrorIssue(undefined), []);
});
