/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_THRESHOLD_MINUTES,
  greenSince,
  independentReviewers,
  overdueIndependentReviews,
  renderReport,
  reviewedBy,
} from "./independent-review-overdue.mjs";
import { REQUIRED_CHECK_NAMES } from "./merge-on-green.mjs";

const TRUST = JSON.parse(
  readFileSync(new URL("../.github/review-evidence-trust.json", import.meta.url), "utf8")
);
const HEAD = "a".repeat(40);
const GREEN_AT = Date.parse("2027-01-02T07:26:00Z");
const NOW = Date.parse("2027-01-02T17:06:00Z");

function checks(overrides = {}) {
  return REQUIRED_CHECK_NAMES.map((name) => ({
    name,
    head_sha: HEAD,
    status: "completed",
    conclusion: "success",
    started_at: "2027-01-02T07:13:00Z",
    completed_at: new Date(GREEN_AT).toISOString(),
    ...(overrides[name] ?? {}),
  }));
}

function pull(overrides = {}) {
  return { number: 968, title: "preflight", draft: false, headSha: HEAD, checkRuns: checks(), comments: [], ...overrides };
}

function reviewerComment({ head = HEAD, verdict = "PASS", ...overrides } = {}) {
  return {
    user: { login: "aie-independent-review[bot]" },
    performed_via_github_app: { id: 5189740, slug: "aie-independent-review" },
    body: `VERDICT: ${verdict}\n<!-- review-evidence:v1\nhead-sha: ${head}\nresult: ${verdict === "PASS" ? "pass" : "fail"}\n-->`,
    ...overrides,
  };
}

const run = (pulls, extra = {}) =>
  overdueIndependentReviews({ pulls, trustConfig: TRUST, now: NOW, ...extra });

test("the reviewers come from the trust file's independentReviewer marks", () => {
  assert.deepEqual(
    independentReviewers(TRUST).map((provider) => provider.appSlug).sort(),
    ["aie-independent-review", "chatgpt-codex-connector", "claude"]
  );
});

test("a green head nobody has reviewed is overdue once the threshold passes", () => {
  assert.deepEqual(run([pull()]), [
    { number: 968, title: "preflight", headSha: HEAD, waitedMinutes: 580 },
  ]);
  assert.deepEqual(run([pull()], { now: GREEN_AT + (DEFAULT_THRESHOLD_MINUTES - 1) * 60000 }), []);
  assert.equal(run([pull()], { now: GREEN_AT + DEFAULT_THRESHOLD_MINUTES * 60000 }).length, 1);
});

test("a verdict on the exact head, pass or not, ends the wait", () => {
  for (const verdict of ["PASS", "FAIL"]) {
    assert.deepEqual(run([pull({ comments: [reviewerComment({ verdict })] })]), []);
  }
});

test("a comment that is not an authenticated review of this head does not end the wait", () => {
  for (const comment of [
    reviewerComment({ head: "b".repeat(40) }),
    reviewerComment({ user: { login: "someone-else" } }),
    reviewerComment({ performed_via_github_app: null }),
    reviewerComment({ performed_via_github_app: { id: 1, slug: "aie-independent-review" } }),
    { user: { login: "coderabbitai[bot]" }, body: `head-sha: ${HEAD}` },
    // Progress notes from the reviewer itself: no evidence block, no result, or no verdict.
    reviewerComment({ body: `Reviewing now.\nhead-sha: ${HEAD}` }),
    reviewerComment({ body: `VERDICT: PASS\nhead-sha: ${HEAD}` }),
    reviewerComment({ body: `VERDICT: PASS\n<!-- review-evidence:v1\nhead-sha: ${HEAD}\nresult: pending\n-->` }),
    reviewerComment({ body: `Started.\n<!-- review-evidence:v1\nhead-sha: ${HEAD}\nresult: pass\n-->` }),
  ]) {
    assert.equal(run([pull({ comments: [comment] })]).length, 1, JSON.stringify(comment.user));
    assert.equal(reviewedBy([comment], independentReviewers(TRUST), HEAD).length, 0);
  }
});

test("a head that is not green yet, a draft and a closed pull request are not waiting on review", () => {
  assert.deepEqual(run([pull({ draft: true })]), []);
  assert.deepEqual(run([pull({ state: "closed" })]), []);
  for (const override of [
    { quality: { status: "in_progress", conclusion: null } },
    { quality: { conclusion: "failure" } },
    { DCO: { head_sha: "b".repeat(40) } },
  ]) {
    assert.deepEqual(run([pull({ checkRuns: checks(override) })]), []);
    assert.equal(greenSince(checks(override), HEAD), null);
  }
});

test("the latest run of a required check decides, and the wait starts when the last one passed", () => {
  const rerun = [
    ...checks({ quality: { conclusion: "failure", started_at: "2027-01-02T07:00:00Z" } }),
    { name: "quality", head_sha: HEAD, status: "completed", conclusion: "success", started_at: "2027-01-02T07:20:00Z", completed_at: "2027-01-02T07:40:00Z" },
  ];
  assert.equal(greenSince(rerun, HEAD), Date.parse("2027-01-02T07:40:00Z"));
});

test("the report lists the longest wait first and names who can review", () => {
  const overdue = run([pull({ number: 970 }), pull({ number: 968, checkRuns: checks({ quality: { completed_at: "2027-01-02T06:00:00Z" } }) })]);
  assert.deepEqual(overdue.map((item) => item.number), [968, 970]);
  const report = renderReport({ overdue, trustConfig: TRUST, thresholdMinutes: DEFAULT_THRESHOLD_MINUTES, now: NOW });
  assert.match(report, /^2 pull request\(s\) have passed their required checks/);
  assert.match(report, /\| #968 \| `aaaaaaaa` \| 9 h 40 min \|/);
  assert.match(report, /`aie-independent-review`/);
});
