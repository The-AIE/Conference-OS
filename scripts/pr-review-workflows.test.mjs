/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { dump, load } from "js-yaml";
import { githubIfRuns, publishedCommitState } from "./github-if-runs.mjs";
import { evaluateReviewEvidence } from "./pr-review-evidence.mjs";
import { classifyPullRequestRisk } from "./pr-risk-classifier.mjs";
import {
  DIFFERENTLY_NAMED_COPY_FIXTURE,
  DUPLICATE_BINDING_PROOF_FIXTURE,
  GITHUB_IF_RUNS_EVASION_FIXTURES,
  GITHUB_IF_RUNS_POSITIVE_FIXTURES,
  formatGithubIfRunsViolations,
  formatModuleDiagnostics,
  formatSyntacticDiagnostics,
  inspectSharedGithubIfRunsUsage,
  legacyRegexWouldReject,
  parseGithubIfRunsSource,
  validateGithubIfRunsModule,
  validateGithubIfRunsModules,
} from "./github-if-runs-source-check.mjs";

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

const CONTRACT_FIXTURES = new URL(
  "../tests/fixtures/workflow-contract-1522/",
  import.meta.url,
);

function reviewEvidenceSteps(doc) {
  const steps = doc?.jobs?.["review-evidence"]?.steps;
  assert.ok(Array.isArray(steps) && steps.length > 0, "missing review-evidence steps");
  return steps;
}

function dumpSteps(steps) {
  return dump(steps ?? [], { lineWidth: -1, noRefs: true });
}

function stepIndexByName(steps, name) {
  const index = steps.findIndex((step) => step.name === name);
  assert.ok(index >= 0, `missing step ${name}`);
  return index;
}

function publishStepFromYaml(reviewWorkflow) {
  const doc = load(reviewWorkflow);
  const steps = reviewEvidenceSteps(doc);
  const publish = steps.find((step) => step.name === "Publish exact-head status");
  assert.ok(publish, "missing Publish exact-head status step");
  return publish;
}

function assertEvaluationFailureReplacesPriorSuccess(doc) {
  const steps = reviewEvidenceSteps(doc);
  const invalidateIndex = stepIndexByName(steps, "Invalidate prior exact-head status");
  const evaluateIndex = stepIndexByName(steps, "Evaluate current-head review evidence");
  const checkoutIndex = stepIndexByName(steps, "Checkout trusted gate");
  const publishIndex = stepIndexByName(steps, "Publish exact-head status");

  assert.ok(invalidateIndex >= 0);
  assert.ok(checkoutIndex > invalidateIndex, "checkout must follow invalidate");
  assert.ok(evaluateIndex > invalidateIndex, "evaluate must follow invalidate");
  assert.ok(publishIndex > evaluateIndex, "publish must follow evaluate");
  assert.match(
    String(steps[invalidateIndex].run ?? ""),
    /-f state="pending"[\s\S]*?-f context="review-evidence"/,
  );
  assert.match(
    dumpSteps(steps.slice(invalidateIndex, evaluateIndex)),
    /-f state="pending"[\s\S]*?-f context="review-evidence"/,
    "invalidate→evaluate region must stamp pending review-evidence",
  );
  assert.equal(
    Object.hasOwn(steps[invalidateIndex] ?? {}, "if"),
    false,
    `Invalidate prior exact-head status must have no if: (unconditional step); got if: ${JSON.stringify(steps[invalidateIndex]?.if)}`,
  );
  const publish = steps[publishIndex];
  assert.match(publish.run, /^\s*\*\) state=failure ;;/m);
  assert.equal(
    githubIfRuns(publish.if, "cancelled"),
    true,
    "cancelled runs must still reach status publish so a prior success cannot survive (#1458)",
  );
  assert.equal(
    githubIfRuns(publish.if, "failure"),
    true,
    "a genuine job failure must still reach fail-closed publish",
  );
  assert.equal(
    githubIfRuns(publish.if, "success"),
    true,
    "success (including continue-on-error evaluate crash) must still publish",
  );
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
  // #1743 reads authenticated exact-head prerequisite check runs before an
  // owner PASS can satisfy review evidence. Read is the least privilege; this
  // workflow never creates or mutates check runs.
  assert.match(reviewWorkflow, /^\s+checks:\s*read\s*$/m);
  assert.doesNotMatch(reviewWorkflow, /^\s+checks:\s*write\s*$/m);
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
  assertEvaluationFailureReplacesPriorSuccess(load(reviewWorkflow));
  const invalidateIndex = reviewWorkflow.indexOf(
    "Invalidate prior exact-head status",
  );
  const evaluateIndex = reviewWorkflow.indexOf(
    "Evaluate current-head review evidence",
  );
  assert.ok(invalidateIndex > 0);
  assert.ok(evaluateIndex > invalidateIndex);
  assert.match(
    reviewWorkflow.slice(invalidateIndex, evaluateIndex),
    /-f state="pending"[\s\S]*?-f context="review-evidence"/,
  );
  // STATUS decides the published state except on cancellation, which stamps
  // pending. A legacy pass/fail output must not be able to override a crash.
  assert.doesNotMatch(reviewWorkflow, /\$RESULT/);
});

test("rejects a #1522 decoy-comment fixture that inverts review-evidence step order", () => {
  const decoy = readFileSync(new URL("pr4-decoy-comment.yml", CONTRACT_FIXTURES), "utf8");
  const invalidate = decoy.indexOf("Invalidate prior exact-head status");
  const evaluate = decoy.indexOf("Evaluate current-head review evidence");
  const checkout = decoy.indexOf("Checkout trusted gate");
  const publish = decoy.indexOf("Publish exact-head status");
  assert.ok(invalidate > 0);
  assert.ok(evaluate > invalidate);
  assert.ok(checkout > invalidate);
  assert.ok(publish > evaluate);
  assert.throws(
    () => assertEvaluationFailureReplacesPriorSuccess(load(decoy)),
    /evaluate must follow invalidate/,
  );
});

test("rejects a #1522 fixture that disables the review-evidence invalidate step", () => {
  assert.throws(
    () =>
      assertEvaluationFailureReplacesPriorSuccess(
        load(readFileSync(new URL("pr5-invalidate-disabled.yml", CONTRACT_FIXTURES), "utf8")),
      ),
    /must have no if/,
  );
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
  const publish = publishStepFromYaml(reviewWorkflow);
  assert.match(publish.run, /GITHUB_STEP_SUMMARY[\s\S]*/);
  const steps = reviewEvidenceSteps(load(reviewWorkflow));
  const publishIndex = stepIndexByName(steps, "Publish exact-head status");
  assert.match(
    dumpSteps(steps.slice(publishIndex)),
    /GITHUB_STEP_SUMMARY[\s\S]*/,
    "Publish exact-head status region must write GITHUB_STEP_SUMMARY",
  );
  assert.match(
    reviewWorkflow.slice(reviewWorkflow.indexOf("Publish exact-head status")),
    /GITHUB_STEP_SUMMARY[\s\S]*/,
  );
  assert.match(reviewWorkflow, /This head may not be merged\./);
  assert.match(publish.run, /This head may not be merged\./);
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

  // Both stay unconditional (#1340: an earlier draft of this narrowing tried
  // gating `edited` on a marker match and was caught, before merge, by an
  // independent Codex review that found a live evaluator regression —
  // editing an existing evidence comment to retract/corrupt its marker
  // would have skipped re-evaluation and left the prior success stale on
  // an unchanged head. See the two regression tests below.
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

test("#1340: job if narrows pull_request_review and pull_request_review_comment to trust-eligible actors only", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");
  const doc = load(reviewWorkflow);
  const jobIf = doc.jobs["review-evidence"].if;

  // pull_request_review: only a Bot-type reviewer can ever satisfy
  // latestTrustedDevinReview's authenticatedReview check. Confirmed safe by
  // an independent Codex review of every `reviews` consumer in
  // pr-review-evidence.mjs (no human-review acceptance path exists).
  assert.match(jobIf, /github\.event_name == 'pull_request_review'/);
  assert.match(jobIf, /github\.event\.review\.user\.type == 'Bot'/);

  // pull_request_review_comment: only an App-authored comment can ever
  // satisfy authenticatedComment (performed_via_github_app.id/.slug).
  // Confirmed safe the same way; the workflow condition only checks that
  // performed_via_github_app is present (broader than the exact id/slug
  // match), which fails closed, never open.
  assert.match(jobIf, /github\.event_name == 'pull_request_review_comment'/);
  assert.match(jobIf, /github\.event\.comment\.performed_via_github_app/);

  // pull_request_target and issue_comment are NOT narrowed by this issue
  // beyond their pre-existing shape — see the two regression tests below
  // for why (#1340, Codex review). Confirm pull_request_target has no
  // per-action guard at all (the whole event name is one unconditional
  // disjunct), and every declared type is unchanged.
  assert.match(jobIf, /\(github\.event_name == 'pull_request_target'\) \|\|/);
  const onTypes = doc.on.pull_request_target.types;
  for (const type of [
    "opened",
    "reopened",
    "synchronize",
    "edited",
    "ready_for_review",
    "labeled",
    "unlabeled",
  ]) {
    assert.ok(
      onTypes.includes(type),
      `pull_request_target must still declare ${type}`
    );
  }
});

test("#1340 regression: a PR-body edit that adds an owner-gated closing issue must still be evaluated", async () => {
  // Reproduces the exact live-evaluator probe an independent Codex review
  // used to reject a `changes.base`-only guard on pull_request_target's
  // `edited` action: fetchPullRequestRiskContext reads the PR body's
  // "Closes #N" references, and their labels can flip `ownerRequired` with
  // no base-branch change and no new head commit at all.
  const routine = classifyPullRequestRisk(["docs/readme.md"]);
  const strengthened = classifyPullRequestRisk(["docs/readme.md"], {
    linkedIssueLabels: ["owner-gate-sensitive"],
  });
  assert.equal(routine.ownerRequired, false);
  assert.equal(
    strengthened.ownerRequired,
    true,
    "a body edit linking an owner-gate-sensitive issue must be able to flip ownerRequired"
  );

  const headSha = "a".repeat(40);
  // Current delegated-review policy (owner out of the loop): the linked issue no longer makes the head
  // owner-required, but it still strengthens the classification to Tier-C,
  // which a routine-only provider cannot cover. The re-evaluation on `edited`
  // therefore still matters, for the same reason: the same head and evidence
  // stop being sufficient once the linked issue changes the required capability.
  const provider = {
    actor: "review-bot[bot]",
    appId: 84,
    appSlug: "trusted-comment-reviewer",
    capabilities: ["routine"],
  };
  const trustConfig = { trustedCommentProviders: [provider] };
  const passingComment = {
    id: 1,
    user: { login: provider.actor },
    performed_via_github_app: { id: provider.appId, slug: provider.appSlug },
    body: `<!-- review-evidence:v1\nhead-sha: ${headSha}\nresult: pass\n-->`,
  };
  const common = {
    headSha,
    ownerLogin: "owner",
    trustConfig,
    headCommitActors: ["author"],
    pullRequestAuthor: "author",
    comments: [passingComment],
  };

  const before = evaluateReviewEvidence({ ...common, classification: routine });
  const after = evaluateReviewEvidence({ ...common, classification: strengthened });
  assert.equal(before.status, "success");
  assert.equal(
    after.status,
    "pending",
    "the same head/evidence must stop being sufficient once the linked issue strengthens the required capability (owner-gate-sensitive → Tier-C needs tier-c-delegated) — this is exactly what a changes.base-only guard on `edited` would miss"
  );
});

test("#1340 regression: editing an evidence comment to retract its marker must still be evaluated", async () => {
  // Reproduces the second live-evaluator probe from the same Codex review:
  // a marker-gated `edited` condition looks only at the NEW comment body,
  // so an edit that removes/corrupts the marker would never re-trigger
  // evaluation, leaving the prior success stale on an unchanged head.
  const headSha = "a".repeat(40);
  const provider = {
    actor: "review-bot[bot]",
    appId: 84,
    appSlug: "trusted-comment-reviewer",
  };
  const trustConfig = { trustedCommentProviders: [provider] };
  const evidenceComment = {
    id: 1,
    user: { login: provider.actor },
    performed_via_github_app: { id: provider.appId, slug: provider.appSlug },
    body: `<!-- review-evidence:v1\nhead-sha: ${headSha}\nresult: pass\n-->`,
  };
  const common = {
    headSha,
    ownerLogin: "owner",
    trustConfig,
    headCommitActors: ["author"],
    pullRequestAuthor: "author",
    classification: classifyPullRequestRisk(["docs/readme.md"]),
  };

  const before = evaluateReviewEvidence({ ...common, comments: [evidenceComment] });
  const after = evaluateReviewEvidence({
    ...common,
    comments: [{ ...evidenceComment, body: "evidence retracted" }],
  });
  assert.equal(before.status, "success");
  assert.equal(
    after.status,
    "pending",
    "retracting the only evidence comment must be visible to a re-evaluation — a marker-gated `edited` condition would never re-run the job to see it"
  );
});

// The publish step's cancellation predicate, pinned as an EXACT string — not a
// pattern, and not trimmed. The value is consumed by an exact shell `case`
// match at pr-review-evidence.yml:174, so anything looser lets a runtime-broken
// workflow keep this suite green. See the twin in
// tests/unit/pr-review-evidence-cancel.test.ts for the three false-greens that
// motivated it.
const CANCELLED_EXPRESSION = "${{ job.status == 'cancelled' }}";

test("concurrency cancellation does not stamp a review-evidence failure status (#1458)", async () => {
  const reviewWorkflow = await readFile(REVIEW_WORKFLOW_PATH, "utf8");
  const publish = publishStepFromYaml(reviewWorkflow);
  const live = publish.if;
  const skipOnCancel =
    "(success() || failure()) && (steps.evidence.outputs.head_sha != '' || steps.pull.outputs.head_sha != '')";

  assert.equal(githubIfRuns(live, "cancelled"), true, String(live));
  // Non-vacuity: skip-on-cancel MUST evaluate false, otherwise this suite
  // cannot catch a re-narrow that writes nothing on cancel.
  assert.equal(githubIfRuns(skipOnCancel, "cancelled"), false);
  assert.equal(githubIfRuns("!success()", "cancelled"), true);
  // `cancelled()` is an `if:`-only status-check function; in `env:` it is not a
  // valid expression and made the whole workflow fail to load (#1458/#1501).
  assert.equal(publish.env.CANCELLED, CANCELLED_EXPRESSION);
  // Redundant under exact equality, kept as an explicit epitaph for the #1462
  // form so the specific regression is named at the assertion site.
  assert.doesNotMatch(publish.env.CANCELLED, /cancelled\(\)/);
  assert.equal(
    publishedCommitState(publish.run, { status: "", cancelled: "true" }),
    "pending",
    "cancelled branch must yield pending, not failure and not nothing",
  );
  assert.equal(
    publishedCommitState(publish.run, { status: "success", cancelled: "true" }),
    "pending",
  );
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
  assert.match(publish.run, /case "\$\{CANCELLED\}:\$\{STATUS\}" in/);
  assert.match(publish.run, /^\s*\*\) state=failure ;;/m);
  assert.match(publish.run, /-f state="\$state"/);
  assert.match(publish.run, /-f context="review-evidence"/);
  assert.match(
    publish.env.REASON,
    /review evidence evaluation failed closed/
  );
  assert.equal(
    publishedCommitState(publish.run, { status: "", cancelled: "false" }),
    "failure",
  );
});

test("githubIfRuns models implicit success() and throws on unknown remainder", () => {
  assert.equal(githubIfRuns("true", "cancelled"), false);
  assert.equal(githubIfRuns("true", "success"), true);
  assert.equal(githubIfRuns(true, "cancelled"), false);
  assert.equal(githubIfRuns("always()", "cancelled"), true);
  assert.throws(
    () => githubIfRuns("always() && steps.evidence.outputs.status != ''", "cancelled"),
    /Unknown step output/,
  );
  assert.throws(
    () => githubIfRuns("steps.nope.outputs.nope != ''", "success"),
    /Unknown step output/,
  );
  assert.throws(
    () => githubIfRuns("github.event_name == 'x'", "success"),
    /Cannot evaluate GitHub if remainder/,
  );
});

test("neither review-evidence test suite defines its own githubIfRuns", async () => {
  const [nodeSuite, vitestSuite] = await Promise.all([
    readFile(new URL("./pr-review-workflows.test.mjs", import.meta.url), "utf8"),
    readFile(
      new URL("../tests/unit/pr-review-evidence-cancel.test.ts", import.meta.url),
      "utf8",
    ),
  ]);
  for (const [label, source] of [
    ["scripts/pr-review-workflows.test.mjs", nodeSuite],
    ["tests/unit/pr-review-evidence-cancel.test.ts", vitestSuite],
  ]) {
    const result = inspectSharedGithubIfRunsUsage(source, label);
    assert.equal(
      result.ok,
      true,
      `${label} must import and use shared githubIfRuns without a local copy\n${formatGithubIfRunsViolations(result)}`,
    );
  }
});

test("every githubIfRuns fixture is a valid module", () => {
  const fixtures = [
    ...GITHUB_IF_RUNS_EVASION_FIXTURES,
    ...GITHUB_IF_RUNS_POSITIVE_FIXTURES,
    DIFFERENTLY_NAMED_COPY_FIXTURE,
  ];
  const results = validateGithubIfRunsModules(fixtures);
  for (const [index, fixture] of fixtures.entries()) {
    const formatted = formatModuleDiagnostics(results[index].diagnostics);
    assert.equal(
      formatted,
      "",
      `${fixture.id} must be a legal module (no syntactic or semantic diagnostics)\n${formatted}`,
    );
  }
});

test("module validation rejects a duplicate githubIfRuns binding that parseDiagnostics miss", () => {
  const { source, path } = DUPLICATE_BINDING_PROOF_FIXTURE;
  const parseOnly = formatSyntacticDiagnostics(parseGithubIfRunsSource(source, path));
  assert.equal(
    parseOnly,
    "",
    "parseDiagnostics must stay empty so this proves binder validation is doing the work",
  );
  const { diagnostics } = validateGithubIfRunsModule(source, path);
  const formatted = formatModuleDiagnostics(diagnostics);
  assert.notEqual(
    diagnostics.length,
    0,
    "duplicate binding must be rejected by binder/semantic diagnostics",
  );
  assert.match(
    formatted,
    /Duplicate identifier|Cannot redeclare|conflicts with local declaration/i,
    formatted,
  );
});

for (const fixture of GITHUB_IF_RUNS_POSITIVE_FIXTURES) {
  test(`AST check accepts ${fixture.id}`, () => {
    const result = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path);
    assert.equal(result.ok, true, formatGithubIfRunsViolations(result));
  });
}

test(`AST check does not claim ${DIFFERENTLY_NAMED_COPY_FIXTURE.id}`, () => {
  const result = inspectSharedGithubIfRunsUsage(
    DIFFERENTLY_NAMED_COPY_FIXTURE.source,
    DIFFERENTLY_NAMED_COPY_FIXTURE.path,
  );
  assert.equal(
    result.ok,
    true,
    "a rewritten helper under a different identifier is outside the claimed guarantee\n" +
      formatGithubIfRunsViolations(result),
  );
});

for (const fixture of GITHUB_IF_RUNS_EVASION_FIXTURES) {
  test(`AST check rejects ${fixture.id}`, () => {
    const full = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path);
    assert.equal(
      full.ok,
      false,
      `${fixture.id} must be rejected\n${formatGithubIfRunsViolations(full)}`,
    );
    assert.ok(
      full.violations.some((violation) => violation.kind === fixture.branch),
      `${fixture.id} expected kind ${fixture.branch}, got:\n${formatGithubIfRunsViolations(full)}`,
    );

    const ablated = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path, {
      [fixture.branch]: false,
    });
    assert.equal(
      ablated.ok,
      true,
      `${fixture.id} must pass when ${fixture.branch} is disabled\n${formatGithubIfRunsViolations(ablated)}`,
    );

    if (fixture.legacyMisses) {
      assert.equal(
        legacyRegexWouldReject(fixture.source),
        false,
        `${fixture.id} must be a form the legacy regex misses`,
      );
    }
  });
}
