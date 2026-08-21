/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { load } from "js-yaml";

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

/**
 * Evaluate a GitHub Actions `if:` expression for the three job conclusions
 * that matter to #1458. Status-check functions are substituted from
 * `jobStatus`; remaining boolean operators are parsed. Unknown remainder
 * throws — a silently-green string-slice is how #1430-class tests rot.
 */
function githubIfRuns(ifExpr, jobStatus, outputs = { "evidence.head_sha": true, "pull.head_sha": true }) {
  if (ifExpr === undefined || ifExpr === null || ifExpr === "") {
    return jobStatus === "success";
  }
  if (typeof ifExpr === "boolean") {
    return ifExpr;
  }
  if (typeof ifExpr !== "string") {
    throw new Error(`Unsupported if expression type: ${typeof ifExpr}`);
  }

  let expr = ifExpr.trim();
  const wrapped = expr.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  if (wrapped) {
    expr = wrapped[1].trim();
  }

  expr = expr.replace(/\balways\s*\(\s*\)/g, "true");
  expr = expr.replace(/\bsuccess\s*\(\s*\)/g, jobStatus === "success" ? "true" : "false");
  expr = expr.replace(/\bfailure\s*\(\s*\)/g, jobStatus === "failure" ? "true" : "false");
  expr = expr.replace(/\bcancelled\s*\(\s*\)/g, jobStatus === "cancelled" ? "true" : "false");
  expr = expr.replace(
    /steps\.(\w+)\.outputs\.(\w+)\s*!=\s*(?:''|"")/g,
    (_match, step, name) => (outputs[`${step}.${name}`] ? "true" : "false")
  );

  return evalBooleanExpr(expr, ifExpr);
}

function evalBooleanExpr(expr, original) {
  const tokens = [];
  const re = /\s*(true|false|&&|\|\||!|\(|\))/y;
  let pos = 0;
  const source = expr.trim();
  while (pos < source.length) {
    re.lastIndex = pos;
    const match = re.exec(source);
    if (!match) {
      throw new Error(
        `Cannot evaluate GitHub if remainder ${JSON.stringify(source.slice(pos))} in ${JSON.stringify(original)}`
      );
    }
    tokens.push(match[1]);
    pos = re.lastIndex;
  }

  let i = 0;
  const peek = () => tokens[i];
  const eat = (expected) => {
    const token = tokens[i];
    if (expected !== undefined && token !== expected) {
      throw new Error(`Expected ${expected} got ${token} in ${JSON.stringify(original)}`);
    }
    i += 1;
    return token;
  };

  const parseOr = () => {
    let left = parseAnd();
    while (peek() === "||") {
      eat("||");
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseNot();
    while (peek() === "&&") {
      eat("&&");
      const right = parseNot();
      left = left && right;
    }
    return left;
  };
  const parseNot = () => {
    if (peek() === "!") {
      eat("!");
      return !parseNot();
    }
    return parseAtom();
  };
  const parseAtom = () => {
    if (peek() === "(") {
      eat("(");
      const value = parseOr();
      eat(")");
      return value;
    }
    if (peek() === "true") {
      eat("true");
      return true;
    }
    if (peek() === "false") {
      eat("false");
      return false;
    }
    throw new Error(`Unexpected token ${JSON.stringify(peek())} in ${JSON.stringify(original)}`);
  };

  const value = parseOr();
  if (i !== tokens.length) {
    throw new Error(`Trailing tokens ${JSON.stringify(tokens.slice(i))} in ${JSON.stringify(original)}`);
  }
  return value;
}

function publishStepFromYaml(reviewWorkflow) {
  const doc = load(reviewWorkflow);
  const steps = doc?.jobs?.["review-evidence"]?.steps;
  assert.ok(Array.isArray(steps) && steps.length > 0, "missing review-evidence steps");
  const publish = steps.find((step) => step.name === "Publish exact-head status");
  assert.ok(publish, "missing Publish exact-head status step");
  return publish;
}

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
  const publish = publishStepFromYaml(reviewWorkflow);
  assert.match(publish.run, /^\s*\*\) state=failure ;;/m);
  assert.equal(
    githubIfRuns(publish.if, "cancelled"),
    false,
    "cancelled runs must not reach status publish (#1458)"
  );
  assert.equal(
    githubIfRuns(publish.if, "failure"),
    true,
    "a genuine job failure must still reach fail-closed publish"
  );
  assert.equal(
    githubIfRuns(publish.if, "success"),
    true,
    "success (including continue-on-error evaluate crash) must still publish"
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

test("concurrency cancellation does not stamp a review-evidence failure status (#1458)", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");
  const publish = publishStepFromYaml(reviewWorkflow);
  const live = publish.if;
  const broadened =
    "always() && (steps.evidence.outputs.head_sha != '' || steps.pull.outputs.head_sha != '')";

  assert.equal(githubIfRuns(live, "cancelled"), false, String(live));
  // Non-vacuity of the evaluator: the pre-#1458 always() condition MUST
  // evaluate true on cancel, otherwise this suite cannot catch a re-broaden.
  assert.equal(githubIfRuns(broadened, "cancelled"), true);
  assert.equal(githubIfRuns("!success()", "cancelled"), true);
});

test("a genuine evaluation crash still fail-closes the review-evidence status (#1458)", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");
  const doc = load(reviewWorkflow);
  const steps = doc.jobs["review-evidence"].steps;
  const evaluate = steps.find(
    (step) => step.name === "Evaluate current-head review evidence"
  );
  const publish = publishStepFromYaml(reviewWorkflow);

  assert.equal(evaluate["continue-on-error"], true);
  assert.equal(githubIfRuns(publish.if, "failure"), true, String(publish.if));
  assert.equal(githubIfRuns(publish.if, "success"), true, String(publish.if));
  assert.equal(githubIfRuns(false, "failure"), false);
  assert.equal(githubIfRuns("false", "failure"), false);
  assert.match(publish.run, /case "\$STATUS" in/);
  assert.match(publish.run, /^\s*\*\) state=failure ;;/m);
  assert.match(publish.run, /-f state="\$state"/);
  assert.match(publish.run, /-f context="review-evidence"/);
  assert.match(
    publish.env.REASON,
    /review evidence evaluation failed closed/
  );
});
