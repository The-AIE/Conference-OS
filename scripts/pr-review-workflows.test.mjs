/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const RISK_TRIAGE_PATH = new URL(
  "../.github/workflows/pr-risk-triage.yml",
  import.meta.url
);
const DEPENDABOT_TRIAGE_PATH = new URL(
  "../.github/workflows/dependabot-risk-triage.yml",
  import.meta.url
);
const REVIEW_WORKFLOW_PATH = new URL(
  "../.github/workflows/pr-review-evidence.yml",
  import.meta.url
);
const REVIEW_SCRIPT_PATH = new URL("./pr-review-evidence.mjs", import.meta.url);

test("both PR lifecycle workflows use trusted default-branch code and one classifier", async () => {
  const [riskTriage, reviewWorkflow, reviewScript] = await Promise.all([
    readFile(RISK_TRIAGE_PATH, "utf8"),
    readFile(REVIEW_WORKFLOW_PATH, "utf8"),
    readFile(REVIEW_SCRIPT_PATH, "utf8"),
  ]);

  assert.match(riskTriage, /^\s*pull_request_target:/m);
  assert.match(reviewWorkflow, /^\s*pull_request_target:/m);
  assert.match(
    riskTriage,
    /synchronize, edited, ready_for_review, labeled, unlabeled/
  );
  assert.match(
    reviewWorkflow,
    /synchronize, edited, ready_for_review, labeled, unlabeled/
  );
  assert.match(reviewWorkflow, /^\s*pull_request_review:/m);
  assert.match(reviewWorkflow, /^\s*pull_request_review_comment:/m);
  assert.match(riskTriage, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(reviewWorkflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(riskTriage, /node scripts\/pr-risk-classifier\.mjs/);
  assert.match(
    reviewScript,
    /classifyPullRequestRisk,\s*\n\s*fetchPullRequestRiskContext/
  );
  assert.doesNotMatch(reviewScript, /pullRequest\.body|pullRequestBody/);
});

test("risk triage workflows label but never invoke auto-merge", async () => {
  const [riskTriage, dependabotTriage] = await Promise.all([
    readFile(RISK_TRIAGE_PATH, "utf8"),
    readFile(DEPENDABOT_TRIAGE_PATH, "utf8"),
  ]);

  assert.match(riskTriage, /steps\.classify\.outputs\.schema == 'true'/);
  assert.match(riskTriage, /steps\.classify\.outputs\.tierc == 'true'/);
  assert.match(riskTriage, /Label routine PRs for review/);
  assert.match(
    riskTriage,
    /steps\.classify\.outputs\.owner_gated == 'false'/
  );
  assert.match(dependabotTriage, /^\s*pull_request_target:/m);
  assert.match(dependabotTriage, /synchronize, labeled, unlabeled/);
  assert.match(
    dependabotTriage,
    /github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'/
  );
  assert.match(dependabotTriage, /Label patch\/minor bumps for review/);
  for (const workflow of [riskTriage, dependabotTriage]) {
    assert.doesNotMatch(workflow, /\bgh\s+pr\s+merge\b/);
    assert.doesNotMatch(workflow, /\bautoMergeRequest\b/);
    assert.doesNotMatch(workflow, /--(?:disable-)?auto\b/);
  }
});

test("review workflow enforces evidence for every PR class", async () => {
  const [reviewWorkflow, reviewScript] = await Promise.all([
    readFile(REVIEW_WORKFLOW_PATH, "utf8"),
    readFile(REVIEW_SCRIPT_PATH, "utf8"),
  ]);

  assert.match(reviewWorkflow, /Enforce exact-head review evidence/);
  assert.match(reviewWorkflow, /^\s*pull_request_review:/m);
  assert.match(reviewWorkflow, /^\s*pull_request_review_comment:/m);
  assert.doesNotMatch(reviewWorkflow, /^\s*check_run:/m);
  assert.doesNotMatch(reviewWorkflow, /^\s+checks:\s*(?:read|write)\s*$/m);
  // Flipped 2026-08-11 (#1303, Actions-cost audit): this job re-evaluates
  // the full current PR state on every run, not incrementally, so a
  // superseded run's result is always subsumed by the run that follows it -
  // cancelling it loses no evidence. merge-on-green.mjs recomputes
  // authenticated evidence itself and never reads this status as its
  // authorization input, so the earlier "protect a possibly-authoritative
  // in-flight run" rationale for `false` did not apply here.
  assert.match(reviewWorkflow, /^\s*cancel-in-progress:\s*true\s*$/m);
  assert.doesNotMatch(reviewWorkflow, /Enforce sensitive review evidence/);
  assert.doesNotMatch(reviewScript, /not-required/);
  assert.doesNotMatch(
    reviewScript,
    /if\s*\(\s*!required\s*\)\s*\{[\s\S]*?pass:\s*true/
  );
  // Production evaluation always extracts commit.verification from the same
  // REST commit payload as author/committer, and never swallows a failed
  // current-head commit fetch into a default-accept.
  assert.match(reviewScript, /headCommitVerificationFrom\(headCommit\)/);
  assert.doesNotMatch(
    reviewScript,
    /ghJson\(\[`repos\/\$\{args\.repo\}\/commits\/\$\{headSha\}`\]\)\.catch/
  );
});

test("evaluation failure replaces prior success on the current head", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");
  const invalidateIndex = reviewWorkflow.indexOf(
    "Invalidate prior exact-head status"
  );
  const evaluateIndex = reviewWorkflow.indexOf(
    "Evaluate current-head review evidence"
  );
  const checkoutIndex = reviewWorkflow.indexOf("Checkout trusted gate");
  const publishIndex = reviewWorkflow.indexOf("Publish exact-head status");

  assert.ok(invalidateIndex > 0);
  assert.ok(checkoutIndex > invalidateIndex);
  assert.ok(evaluateIndex > invalidateIndex);
  assert.ok(publishIndex > evaluateIndex);
  assert.match(
    reviewWorkflow.slice(invalidateIndex, evaluateIndex),
    /-f state="pending"[\s\S]*?-f context="review-evidence"/
  );
  assert.match(
    reviewWorkflow.slice(publishIndex),
    /if: always\(\)[\s\S]*?\*\) state=failure ;;/
  );
  // The evaluator's `status` output is the only thing that decides the published
  // state: a legacy pass/fail output must not be able to override a crash.
  assert.doesNotMatch(reviewWorkflow, /\$RESULT/);
});

test("an unreviewed head is distinguishable from an evaluation still running", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");

  // GitHub has no third non-blocking commit-status state, so "nobody has
  // reviewed this head" and "the evaluation is in flight" are both `pending`.
  // The description is what tells a merge captain which one it is.
  assert.match(
    reviewWorkflow,
    /-f description="IN PROGRESS: re-evaluating authenticated review evidence/
  );
  assert.match(reviewWorkflow, /REASON="UNREVIEWED: \$\{REASON:0:128\}"/);
  assert.match(
    reviewWorkflow.slice(reviewWorkflow.indexOf("Publish exact-head status")),
    /GITHUB_STEP_SUMMARY[\s\S]*/
  );
  assert.match(reviewWorkflow, /This head may not be merged\./);
});

test("trusted-base job name cannot be confused with PR-head status context", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");

  assert.match(
    reviewWorkflow,
    /name: Evaluate review evidence \(trusted base\)/
  );
  assert.match(reviewWorkflow, /-f context="review-evidence"/);
  assert.doesNotMatch(reviewWorkflow, /^\s+name: review-evidence\s*$/m);
});

test("comment edits and deletes always re-evaluate prior evidence", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");

  assert.match(reviewWorkflow, /github\.event\.action == 'deleted'/);
  assert.match(reviewWorkflow, /github\.event\.action == 'edited'/);
  assert.match(
    reviewWorkflow,
    /repos\/\$GH_REPO\/pulls\/\$PR_NUMBER/
  );
  assert.match(
    reviewWorkflow,
    /structured comment; prior status is not authoritative and manual review is required/
  );
  assert.match(reviewWorkflow, /COMMENT_BODY:/);
  assert.match(
    reviewWorkflow,
    /review-evidence:v1\|owner-review-attestation:v1/
  );
  assert.match(
    reviewWorkflow,
    /--expected-head "\$\{\{ steps\.pull\.outputs\.head_sha \}\}"/
  );
});
