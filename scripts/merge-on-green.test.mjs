/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { load } from "js-yaml";

import {
  branchUpdateDecision,
  decideMerge,
  evaluateMergeReviewEvidence,
  evaluatePullRequestEvidence,
  reviewEvidenceEndpoints,
  manifestMajorBumps,
  ownerLoginFromRequiredCheckWorkflow,
  REQUIRED_CHECK_NAMES,
  REQUIRED_CHECK_WORKFLOW_PATH,
  REVIEW_EVIDENCE_CONTEXT,
  shouldRequestBranchUpdate,
  authorGate,
  MAX_LINKED_ISSUES,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  TRUSTED_BOT_LOGINS,
  linkedIssueNumbers,
  workflowMajorBumps,
} from "./merge-on-green.mjs";
import { evaluateReviewEvidence } from "./pr-review-evidence.mjs";
import { classifyPullRequestRisk } from "./pr-risk-classifier.mjs";

const HEAD_SHA = "a".repeat(40);
const REPOSITORY = "The-AIE/conference-os";
const BASE_SHA = "d".repeat(40);
const SCRIPT_PATH = new URL("./merge-on-green.mjs", import.meta.url);
const WORKFLOW_PATH = new URL(
  "../.github/workflows/merge-on-green.yml",
  import.meta.url
);

function greenChecks(overrides = []) {
  return [
    ...REQUIRED_CHECK_NAMES.map((name) => ({
      name,
      head_sha: HEAD_SHA,
      status: "completed",
      conclusion: "success",
    })),
    ...overrides,
  ];
}

function greenStatuses(overrides = []) {
  return [
    { context: REVIEW_EVIDENCE_CONTEXT, state: "success", sha: HEAD_SHA },
    ...overrides,
  ];
}

function routinePullRequest(overrides = {}) {
  return {
    number: 1234,
    state: "open",
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    labels: [{ name: "routine" }],
    head: { sha: HEAD_SHA, repo: { full_name: REPOSITORY } },
    base: { ref: "main", repo: { full_name: REPOSITORY } },
    user: { login: "cos-agent-lanes[bot]", type: "Bot" },
    author_association: "NONE",
    ...overrides,
  };
}

function routineClassification(overrides = {}) {
  return {
    risk: "routine",
    schema: false,
    tierC: false,
    majorBump: false,
    ownerGated: false,
    tierCSensitive: false,
    ownerRequired: false,
    delegated: false,
    ownerMergeFiles: [],
    ...overrides,
  };
}

function upToDateComparison(overrides = {}) {
  return {
    status: "ahead",
    behind_by: 0,
    base_commit: { sha: BASE_SHA },
    ...overrides,
  };
}

function decide(overrides = {}) {
  const evidence = "evidence" in overrides ? overrides.evidence : { pass: true };
  return decideMerge({
    pullRequest: routinePullRequest(overrides.pullRequest),
    statuses: overrides.statuses ?? greenStatuses(),
    checkRuns: overrides.checkRuns ?? greenChecks(),
    classification:
      "classification" in overrides
        ? overrides.classification
        : routineClassification(),
    baseSha: "baseSha" in overrides ? overrides.baseSha : BASE_SHA,
    baseComparison:
      "baseComparison" in overrides
        ? overrides.baseComparison
        : upToDateComparison(),
    majorBumps: "majorBumps" in overrides ? overrides.majorBumps : [],
    workflowMajorBumps:
      "workflowMajorBumps" in overrides ? overrides.workflowMajorBumps : [],
    evidence: evidence && {
      independentReview: { pass: true, headSha: HEAD_SHA },
      ...evidence,
    },
    ignoreStaleBase: overrides.ignoreStaleBase === true,
    authorPermission: overrides.authorPermission ?? null,
    ownerLogin: "ownerLogin" in overrides ? overrides.ownerLogin : OWNER_LOGIN,
    linkedIssues:
      "linkedIssues" in overrides ? overrides.linkedIssues : ownerIssues(),
  });
}

// Owner direction (2026-11-12): unattended merges are for the owner's agents
// working on issues the owner opened.
const OWNER_LOGIN = "mrhinkle";

function ownerIssues(overrides = {}) {
  return [{ number: 29, author: OWNER_LOGIN, isPullRequest: false, ...overrides }];
}

function behindComparison() {
  return upToDateComparison({ behind_by: 2, status: "behind" });
}

test("labels alone cannot authorize a merge: risk is recomputed from the files", () => {
  // A triage actor can strip `owner-gate-*` and add `routine` faster than the
  // label-triggered triage workflow can replace the evidence status, so the
  // captain classifies the pull request's own changed files instead.
  for (const classification of [
    null,
    routineClassification({ risk: "schema", schema: true, ownerGated: true }),
    routineClassification({ risk: "tier-c", tierC: true, ownerGated: true }),
    routineClassification({
      risk: "major-bump",
      majorBump: true,
      ownerGated: true,
    }),
  ]) {
    const decision = decide({ classification });

    assert.equal(decision.merge, false, JSON.stringify(classification));
    assert.match(decision.reason, /recomputed|owner authorization/);
  }
});

test("schema risk merges on provider evidence with the schema capability; the owner is not required", () => {
  const classification = routineClassification({
    risk: "schema",
    schema: true,
    ownerGated: true,
    ownerRequired: true,
  });
  const refused = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-schema" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["schema", "tier-c-delegated"],
      separation: "distinct",
    },
  });
  assert.equal(refused.merge, true);
  assert.match(refused.reason, /delegated by recomputed risk/);
  // An owner attestation is still honoured when present (never required);
  // a provider without the schema capability is refused below.
  const flagOnly = decide({
    classification: routineClassification({
      risk: "schema",
      schema: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-schema" }],
    }),
    evidence: { pass: true, authorizedBy: "owner", capabilities: null },
  });
  assert.equal(flagOnly.merge, true);

  const blocked = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-schema" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["routine"],
    },
  });
  assert.equal(blocked.merge, false);
});

test("delegated Tier-C risk requires tier-c-delegated capability", () => {
  const classification = routineClassification({
    risk: "tier-c",
    tierC: true,
    ownerGated: true,
    delegated: true,
  });
  const merged = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  });
  assert.equal(merged.merge, true);

  const blocked = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["routine"],
    },
  });
  assert.equal(blocked.merge, false);
});

test("delegated risk blocks provider evidence without proven implementer separation", () => {
  const classification = routineClassification({
    risk: "tier-c",
    tierC: true,
    ownerGated: true,
    delegated: true,
  });
  const blocked = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "unenforced",
    },
  });
  assert.equal(blocked.merge, false);
  assert.match(blocked.reason, /independent provider|independence/);
});

test("an owner attestation on former owner-required risk is honoured though never required", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      tierCSensitive: true,
      ownerRequired: true,
      ownerGated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "owner",
      capabilities: null,
    },
  });

  assert.equal(decision.merge, true);
});

test("owner evidence may authorize delegated risk", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: { pass: true, authorizedBy: "owner", capabilities: null },
  });

  assert.equal(decision.merge, true);
});

function ownerAttestationComment({
  actor = "mrhinkle",
  association = "MEMBER",
  headSha = HEAD_SHA,
  result = "pass",
} = {}) {
  return {
    id: 200,
    user: { login: actor },
    author_association: association,
    performed_via_github_app: null,
    body: `<!-- owner-review-attestation:v1\nhead-sha: ${headSha}\nresult: ${result}\n-->`,
  };
}

test("owner-gated auto-merge recognizes a mrhinkle attestation on The-AIE/conference-os", async () => {
  // The required-check workflow hardcodes OWNER_LOGIN: mrhinkle because the
  // repository owner login is now The-AIE (the org), not the attester. The
  // captain used to derive ownerLogin as repo.split("/")[0], which is
  // "The-AIE" here, so a genuine mrhinkle attestation never counted and
  // owner-gated auto-merge silently locked out the owner.
  const repo = "The-AIE/conference-os";
  const orgLogin = repo.split("/")[0];
  const workflow = await readFile(REQUIRED_CHECK_WORKFLOW_PATH, "utf8");
  const ownerLogin = ownerLoginFromRequiredCheckWorkflow(workflow);

  assert.equal(orgLogin, "The-AIE");
  assert.equal(ownerLogin, "mrhinkle");
  assert.notEqual(ownerLogin, orgLogin);
  assert.throws(
    () => ownerLoginFromRequiredCheckWorkflow("name: Merge routine PRs on green\n"),
    /missing OWNER_LOGIN/
  );

  const classification = routineClassification({
    risk: "tier-c",
    tierC: true,
    ownerGated: true,
    delegated: true,
  });
  const comments = [ownerAttestationComment()];
  const headCommitActors = ["cos-agent-lanes[bot]"];

  const lockedOut = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification,
    comments,
    ownerLogin: orgLogin,
    trustConfig: {},
    headCommitActors,
  });
  assert.equal(lockedOut.pass, false);
  assert.notEqual(lockedOut.evidenceType, "owner-attestation");

  const recognized = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification,
    comments,
    ownerLogin,
    trustConfig: {},
    headCommitActors,
  });
  assert.equal(recognized.pass, true);
  assert.equal(recognized.evidenceType, "owner-attestation");
  assert.equal(recognized.authorizedBy, "owner");

  const decision = decide({
    classification,
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: recognized,
  });
  assert.equal(decision.merge, true);
});

test("#1743: merge captain enforces exact-head prerequisites on owner evidence", () => {
  const classification = routineClassification({
    risk: "schema",
    schema: true,
    schemaFiles: ["prisma/schema.prisma"],
    ownerGated: true,
    delegated: true,
  });
  const check = (name, id) => ({
    id,
    name,
    head_sha: HEAD_SHA,
    status: "completed",
    conclusion: "success",
    app: { id: 15368, slug: "github-actions" },
  });
  const baseChecks = [
    check("quality", 1),
    check("build-e2e-required", 2),
    check("DCO", 3),
  ];
  const args = {
    headSha: HEAD_SHA,
    classification,
    checks: baseChecks,
    comments: [ownerAttestationComment()],
    ownerLogin: "mrhinkle",
    trustConfig: {},
    headCommitActors: ["cos-agent-lanes[bot]"],
  };
  const missingRehearsal = evaluateMergeReviewEvidence(args);
  const greenRehearsal = evaluateMergeReviewEvidence({
    ...args,
    checks: [
      ...baseChecks,
      ...["provision", "apply", "rehearse", "verify", "cleanup"].map(
        (name, index) =>
          check(`Neon schema rehearsal / Neon COW ${name}`, 10 + index)
      ),
    ],
  });

  assert.equal(missingRehearsal.pass, false);
  assert.equal(
    missingRehearsal.evidenceType,
    "owner-prerequisites-not-green"
  );
  assert.equal(greenRehearsal.pass, true);
  assert.equal(greenRehearsal.evidenceType, "owner-attestation");
});

test("a major dependency bump is delegated risk even when nothing is labelled (2026-10-05)", () => {
  // `classifyPullRequestRisk` can only infer a major bump from
  // `owner-gate-major-bump`, which a triage actor can remove, so severity is
  // derived from the manifests at the two pinned SHAs instead. A major bump no
  // longer needs the owner, but routine-only evidence cannot land it.
  const bumped = decide({
    majorBumps: ["next 16.2.12 -> 17.0.0"],
  });

  assert.equal(bumped.merge, false);
  assert.match(bumped.reason, /delegated risk major-bump.*tier-c-delegated/);

  const routineOnly = decide({
    majorBumps: ["next 16.2.12 -> 17.0.0"],
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["routine"],
      separation: "distinct",
    },
  });
  assert.equal(routineOnly.merge, false);

  const carried = decide({
    majorBumps: ["next 16.2.12 -> 17.0.0"],
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["routine", "tier-c-delegated"],
      separation: "distinct",
      carriedFrom: "b".repeat(40),
    },
  });
  assert.equal(carried.merge, false);
  assert.match(carried.reason, /exact current head/);

  const capable = decide({
    majorBumps: ["next 16.2.12 -> 17.0.0"],
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["routine", "tier-c-delegated"],
      separation: "distinct",
    },
  });
  assert.equal(capable.merge, true);
  assert.match(capable.reason, /^delegated by recomputed risk/);

  // A labelled major bump (owner-gate-major-bump) is delegated too.
  const labelled = decide({
    classification: routineClassification({
      risk: "major-bump",
      majorBump: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-major-bump" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  });
  assert.equal(labelled.merge, true);

  // Unreadable manifests are unproven, not routine.
  const unproven = decide({ majorBumps: null });

  assert.equal(unproven.merge, false);
  assert.match(unproven.reason, /could not be proven/);
});

test("manifest major bumps are read from the manifests, not from labels", () => {
  const base = {
    dependencies: { next: "16.2.12", hono: "^4.12.30" },
    devDependencies: { vitest: "^3.2.0" },
  };

  assert.deepEqual(manifestMajorBumps(base, base), []);
  assert.deepEqual(
    manifestMajorBumps(base, {
      ...base,
      dependencies: { next: "16.2.12", hono: "^4.13.0" },
    }),
    []
  );
  assert.deepEqual(
    manifestMajorBumps(base, {
      ...base,
      dependencies: { next: "17.0.0", hono: "^4.12.30" },
    }),
    ["next 16.2.12 -> 17.0.0"]
  );
  // A range whose major cannot be parsed is not provably minor.
  assert.deepEqual(
    manifestMajorBumps(base, {
      ...base,
      devDependencies: { vitest: "github:vitest-dev/vitest#main" },
    }),
    ["vitest ^3.2.0 -> github:vitest-dev/vitest#main"]
  );
  // An unreadable manifest at either SHA proves nothing.
  assert.equal(manifestMajorBumps(null, base), null);
  assert.equal(manifestMajorBumps(base, null), null);
});

test("workflow action changes are gated by immutable SHA or semver major", () => {
  const base = `jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v3`;
  const headMajor = `jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4`;
  const headSha = `jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@${"a".repeat(40)}`;
  const headMutable = `jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@main`;

  assert.deepEqual(
    workflowMajorBumps([
      { filename: ".github/workflows/ci.yml", baseContent: base, headContent: headMajor },
    ]),
    [".github/workflows/ci.yml: actions/setup-node v3 -> v4"]
  );
  assert.deepEqual(
    workflowMajorBumps([
      { filename: ".github/workflows/ci.yml", baseContent: base, headContent: headSha },
    ]),
    []
  );
  assert.deepEqual(
    workflowMajorBumps([
      { filename: ".github/workflows/ci.yml", baseContent: base, headContent: headMutable },
    ]),
    [".github/workflows/ci.yml: actions/setup-node v3 -> main"]
  );
  // Missing content from either side is unproven.
  assert.equal(
    workflowMajorBumps([
      { filename: ".github/workflows/ci.yml", baseContent: null, headContent: headMajor },
    ]),
    null
  );
});

test("a major workflow action change is delegated risk (2026-10-05)", () => {
  const bumped = decide({
    workflowMajorBumps: [".github/workflows/ci.yml: actions/setup-node v3 -> v4"],
  });

  assert.equal(bumped.merge, false);
  assert.match(bumped.reason, /delegated risk major-bump.*tier-c-delegated/);

  const capable = decide({
    workflowMajorBumps: [".github/workflows/ci.yml: actions/setup-node v3 -> v4"],
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  });
  assert.equal(capable.merge, true);
});

test("the captain's own control plane is not routine", () => {
  // Otherwise a later PR could weaken the unattended merge authority itself and
  // be merged by the previous version of that authority.
  for (const file of [
    ".github/workflows/merge-on-green.yml",
    "scripts/merge-on-green.mjs",
    "scripts/pr-review-carryover.mjs",
  ]) {
    const classification = classifyPullRequestRisk([file], {
      prLabels: [{ name: "routine" }],
    });

    assert.equal(classification.risk, "tier-c", file);
    assert.equal(classification.ownerGated, true, file);
  }
});

test("a head that does not contain the current base tip is not merged", () => {
  for (const overrides of [
    { baseSha: null },
    { baseSha: "not-a-sha" },
    { baseComparison: null },
    { baseComparison: upToDateComparison({ behind_by: 1, status: "diverged" }) },
    {
      baseComparison: upToDateComparison({
        base_commit: { sha: "e".repeat(40) },
      }),
    },
  ]) {
    const decision = decide(overrides);

    assert.equal(decision.merge, false, JSON.stringify(overrides));
  }
});

test("ignoreStaleBase merges an otherwise eligible head that is behind", () => {
  const behind = { baseComparison: behindComparison() };
  const blocked = decide(behind);

  assert.equal(blocked.merge, false);
  assert.match(
    blocked.reason,
    /^head does not contain the current main tip d{40}, so its checks were evaluated against an older base$/
  );

  const allowed = decide({ ...behind, ignoreStaleBase: true });
  assert.equal(allowed.merge, true);
  assert.match(allowed.reason, /stale-base check ignored/);
  assert.doesNotMatch(allowed.reason, /up to date with main/);
});

test("ignoreStaleBase does not bypass a non-routine classification that lacks its gate label or evidence", () => {
  const decision = decide({
    ignoreStaleBase: true,
    baseComparison: behindComparison(),
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      tierCSensitive: true,
      ownerRequired: true,
    }),
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /owner-gate-tierc label is not present|tier-c-delegated capability/);
  assert.doesNotMatch(decision.reason, /head does not contain the current/);
});

test("ignoreStaleBase does not bypass missing review evidence", () => {
  const decision = decide({
    ignoreStaleBase: true,
    baseComparison: behindComparison(),
    evidence: { pass: false, reason: "no passing review evidence" },
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /review evidence: no passing review evidence/);
});

test("ignoreStaleBase does not bypass a failing required check", () => {
  const decision = decide({
    ignoreStaleBase: true,
    baseComparison: behindComparison(),
    checkRuns: greenChecks().map((check) =>
      check.name === "quality" ? { ...check, conclusion: "failure" } : check
    ),
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /required check quality is completed\/failure/);
});

test("ignoreStaleBase still refuses a base tip that could not be read", () => {
  const decision = decide({
    ignoreStaleBase: true,
    baseSha: null,
    baseComparison: behindComparison(),
  });

  assert.equal(decision.merge, false);
  assert.equal(decision.reason, "base branch tip could not be read");
});

test("a branch update is requested only for a routine PR blocked solely on a stale base", () => {
  const behind = { baseComparison: behindComparison() };
  const real = decide(behind);
  const ignoring = decide({ ...behind, ignoreStaleBase: true });
  const allowed = {
    dryRun: false,
    hasToken: true,
    routine: true,
    updateEnabled: true,
  };

  assert.equal(ignoring.risk, "routine");
  assert.equal(Object.hasOwn(decide(), "risk"), false);
  assert.equal(shouldRequestBranchUpdate(real, ignoring, allowed), true);
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, { ...allowed, dryRun: true }),
    false
  );
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, { ...allowed, hasToken: false }),
    false
  );
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, { dryRun: false, hasToken: true }),
    false
  );

  // Delegated Tier-C can merge when it is up to date, and ignoreStaleBase would
  // pass it while behind. It is not routine, so the captain must not update it.
  const schemaBehind = {
    baseComparison: behindComparison(),
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  };
  const schemaReal = decide(schemaBehind);
  const schemaIgnoring = decide({ ...schemaBehind, ignoreStaleBase: true });
  assert.equal(schemaReal.merge, false);
  assert.match(schemaReal.reason, /head does not contain the current/);
  assert.equal(schemaIgnoring.merge, true);
  assert.equal(schemaIgnoring.risk, "delegated");
  assert.equal(
    shouldRequestBranchUpdate(schemaReal, schemaIgnoring, allowed),
    false
  );
  assert.equal(
    shouldRequestBranchUpdate(schemaReal, schemaIgnoring, {
      ...allowed,
      routine: false,
    }),
    false
  );

  const failing = {
    baseComparison: behindComparison(),
    checkRuns: greenChecks().map((check) =>
      check.name === "DCO" ? { ...check, conclusion: "failure" } : check
    ),
  };
  assert.equal(
    shouldRequestBranchUpdate(
      decide(failing),
      decide({ ...failing, ignoreStaleBase: true }),
      allowed
    ),
    false
  );

  const unreviewed = {
    baseComparison: behindComparison(),
    evidence: null,
  };
  assert.equal(
    shouldRequestBranchUpdate(
      decide(unreviewed),
      decide({ ...unreviewed, ignoreStaleBase: true }),
      allowed
    ),
    false
  );

  // Already eligible: merge it, do not update the branch.
  assert.equal(
    shouldRequestBranchUpdate(decide(), decide({ ignoreStaleBase: true }), allowed),
    false
  );

  assert.deepEqual(branchUpdateDecision(1234, HEAD_SHA, "main"), {
    pr: 1234,
    headSha: HEAD_SHA,
    merge: false,
    update: true,
    reason:
      "behind main; requested branch update so checks and review evidence re-run on a current head",
  });
});

test("a branch update is never requested unless updateEnabled is explicitly true", () => {
  // Otherwise-eligible stale routine PR: behind, would merge if the base check
  // were skipped, dry-run off, token present, risk routine. Absent or false
  // opt-in must still refuse. GitHub's update-branch commit is unsigned and
  // owner-attributed, which fails DCO and blocks owner attestation.
  const behind = { baseComparison: behindComparison() };
  const real = decide(behind);
  const ignoring = decide({ ...behind, ignoreStaleBase: true });
  const eligible = { dryRun: false, hasToken: true, routine: true };

  assert.equal(real.merge, false);
  assert.match(real.reason, /head does not contain the current/);
  assert.equal(ignoring.merge, true);
  assert.equal(ignoring.risk, "routine");
  assert.equal(shouldRequestBranchUpdate(real, ignoring, eligible), false);
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, {
      ...eligible,
      updateEnabled: false,
    }),
    false
  );
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, {
      ...eligible,
      updateEnabled: "true",
    }),
    false
  );
  assert.equal(
    shouldRequestBranchUpdate(real, ignoring, {
      ...eligible,
      updateEnabled: true,
    }),
    true
  );
});

test("two Apps publishing one check name are evaluated separately", () => {
  const required = REQUIRED_CHECK_NAMES[0];
  const decision = decide({
    checkRuns: [
      ...greenChecks().map((check) => ({
        ...check,
        app: { id: 15368 },
        started_at: "2026-08-01T10:00:00Z",
      })),
      {
        name: required,
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "failure",
        app: { id: 99 },
        started_at: "2026-08-01T09:00:00Z",
      },
    ],
  });

  assert.equal(decision.merge, false);
});

test("same-second reruns are ordered deterministically, not by array order", () => {
  // `started_at` has second resolution, so a failed rerun sharing a timestamp
  // with the earlier success must still win on the run id.
  const required = REQUIRED_CHECK_NAMES[0];
  const success = {
    name: required,
    head_sha: HEAD_SHA,
    status: "completed",
    conclusion: "success",
    app: { id: 15368 },
    started_at: "2026-08-01T10:00:00Z",
    id: 10,
  };
  const failure = { ...success, conclusion: "failure", id: 11 };
  const rest = greenChecks()
    .filter((check) => check.name !== required)
    .map((check) => ({ ...check, app: { id: 15368 } }));

  for (const checkRuns of [
    [...rest, success, failure],
    [...rest, failure, success],
  ]) {
    assert.equal(decide({ checkRuns }).merge, false);
  }
});

test("merges a routine PR whose gates are all green", () => {
  const decision = decide();

  assert.equal(decision.merge, true);
  assert.equal(decision.headSha, HEAD_SHA);
});

test("delegated Tier-C merges with matching exact-head provider evidence", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  });

  assert.equal(decision.merge, true);
});

test("delegated Tier-C refuses stale-head evidence", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
      carriedFrom: "b".repeat(40),
    },
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /exact current head/);
});

test("sensitive Tier-C merges on independent delegated evidence", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      tierCSensitive: true,
      ownerRequired: true,
      ownerGated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "distinct",
    },
  });

  assert.equal(decision.merge, true);
  assert.match(decision.reason, /delegated by recomputed risk/);
});

test("delegated Tier-C self-review remains blocked", () => {
  const decision = decide({
    classification: routineClassification({
      risk: "tier-c",
      tierC: true,
      ownerGated: true,
      delegated: true,
    }),
    pullRequest: routinePullRequest({
      labels: [{ name: "owner-gate-tierc" }],
    }),
    evidence: {
      pass: true,
      authorizedBy: "provider",
      capabilities: ["tier-c-delegated"],
      separation: "self",
    },
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /independent provider|independence/);
});

test("owner-gate labels on a routine head are informational, not holds", () => {
  for (const label of ["owner-gate-schema", "owner-gate-tierc", "owner-gate-major-bump"]) {
    const decision = decide({
      pullRequest: { labels: [{ name: "routine" }, { name: label }] },
    });

    assert.doesNotMatch(decision.reason, /owner authorization/, label);
    assert.equal(decision.merge, true, label);
  }
});

test("never merges an unclassified PR", () => {
  for (const labels of [[], [{ name: "documentation" }]]) {
    assert.equal(decide({ pullRequest: { labels } }).merge, false);
  }
});

test("never merges without authenticated review evidence for this head", () => {
  for (const evidence of [
    null,
    undefined,
    { pass: false, reason: "trusted provider rejected evidence" },
    { pass: false, status: "pending", reason: "awaiting review" },
  ]) {
    const decision = decide({ evidence });

    assert.equal(decision.merge, false);
    assert.match(decision.reason, /review evidence|authenticated/);
  }
});

test("a required check that has not reported is not a pass", () => {
  for (const name of REQUIRED_CHECK_NAMES) {
    const decision = decide({
      checkRuns: greenChecks().filter((check) => check.name !== name),
    });

    assert.equal(decision.merge, false, name);
    assert.match(decision.reason, /has not reported/);
  }
});

test("a failing, running, or duplicated-and-failed check blocks", () => {
  const required = REQUIRED_CHECK_NAMES[0];
  for (const checkRuns of [
    greenChecks().map((check) =>
      check.name === required ? { ...check, conclusion: "failure" } : check
    ),
    greenChecks().map((check) =>
      check.name === required
        ? { ...check, status: "in_progress", conclusion: null }
        : check
    ),
    greenChecks([
      {
        name: required,
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "failure",
      },
    ]),
    greenChecks([
      {
        name: "some other check",
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "failure",
      },
    ]),
    greenChecks([
      {
        name: "some other check",
        head_sha: HEAD_SHA,
        status: "queued",
        conclusion: null,
      },
    ]),
  ]) {
    assert.equal(decide({ checkRuns }).merge, false);
  }
});

test("a required check that skipped itself is not a pass", () => {
  const required = REQUIRED_CHECK_NAMES[0];
  for (const conclusion of ["skipped", "neutral"]) {
    const decision = decide({
      checkRuns: greenChecks().map((check) =>
        check.name === required ? { ...check, conclusion } : check
      ),
    });

    assert.equal(decision.merge, false, conclusion);
    assert.match(decision.reason, new RegExp(conclusion));
  }
});

test("a superseded check run does not block its rerun", () => {
  // Real heads carry cancelled and stale duplicates of the same check name; only
  // the latest run per name is the one protection evaluates.
  const required = REQUIRED_CHECK_NAMES[0];
  const decision = decide({
    checkRuns: [
      {
        name: required,
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "cancelled",
        started_at: "2026-08-01T10:00:00Z",
      },
      ...greenChecks().map((check) => ({
        ...check,
        started_at: "2026-08-01T11:00:00Z",
      })),
    ],
  });

  assert.equal(decision.merge, true);
});

test("a rerun that failed is not rescued by an earlier success", () => {
  const required = REQUIRED_CHECK_NAMES[0];
  const decision = decide({
    checkRuns: [
      ...greenChecks().map((check) => ({
        ...check,
        started_at: "2026-08-01T10:00:00Z",
      })),
      {
        name: required,
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "failure",
        started_at: "2026-08-01T11:00:00Z",
      },
    ],
  });

  assert.equal(decision.merge, false);
});

test("a skipped or neutral non-required check does not block", () => {
  const decision = decide({
    checkRuns: greenChecks([
      {
        name: "build-e2e (shard 1/2)",
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "skipped",
      },
      {
        name: "Neon schema rehearsal",
        head_sha: HEAD_SHA,
        status: "completed",
        conclusion: "neutral",
      },
    ]),
  });

  assert.equal(decision.merge, true);
});

test("a non-success commit status blocks even when every check run is green", () => {
  const decision = decide({
    statuses: greenStatuses([
      { context: "security/snyk", state: "failure", sha: HEAD_SHA },
    ]),
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /snyk/);
});

test("a fork's head never merges unattended, whatever its checks say", () => {
  // A fork's pull_request runs use the fork's own workflow files, so it can
  // make every required check name pass. Green checks prove nothing here.
  const decision = decide({
    pullRequest: {
      head: { sha: HEAD_SHA, repo: { full_name: "stranger/conference-os" } },
      user: { login: "stranger", type: "User" },
      author_association: "NONE",
    },
  });

  assert.equal(decision.merge, false);
  assert.match(decision.reason, /forks never merge unattended/);
});

test("a fork cannot borrow a trusted author or the bot type", () => {
  for (const author of [
    { user: { login: "a-member", type: "User" }, author_association: "MEMBER" },
    { user: { login: "some-app[bot]", type: "Bot" }, author_association: "NONE" },
  ]) {
    const decision = decide({
      pullRequest: {
        head: { sha: HEAD_SHA, repo: { full_name: "a-member/conference-os" } },
        ...author,
      },
    });
    assert.equal(decision.merge, false, JSON.stringify(author));
    assert.match(decision.reason, /forks never merge unattended/);
  }
});

test("an unreadable head repository is a block (a deleted fork reports null)", () => {
  for (const head of [
    { sha: HEAD_SHA, repo: null },
    { sha: HEAD_SHA },
    { sha: HEAD_SHA, repo: { full_name: "" } },
  ]) {
    const decision = decide({ pullRequest: { head } });
    assert.equal(decision.merge, false, JSON.stringify(head));
    assert.match(decision.reason, /repository could not be read/);
  }
  const noBase = decide({ pullRequest: { base: { ref: "main" } } });
  assert.equal(noBase.merge, false);
  assert.match(noBase.reason, /repository could not be read/);
});

test("an outsider's pull request from a branch in this repository does not merge", () => {
  // On a public repository anyone can open a pull request from an existing
  // branch here, for example an unfinished agent branch.
  for (const association of [
    "NONE",
    "CONTRIBUTOR",
    "FIRST_TIMER",
    "FIRST_TIME_CONTRIBUTOR",
    "MANNEQUIN",
    undefined,
  ]) {
    const decision = decide({
      pullRequest: {
        user: { login: "stranger", type: "User" },
        author_association: association,
      },
      authorPermission: "write",
    });
    assert.equal(decision.merge, false, String(association));
    assert.match(decision.reason, /is not an owner, member, collaborator, or trusted app/);
  }
});

test("the owner's login without write access does not merge", () => {
  // MEMBER does not imply write, so even the owner's account must also hold a
  // writing repository role when the captain reads it.
  for (const authorPermission of ["read", "triage", "none", null, undefined]) {
    const decision = decide({
      pullRequest: {
        user: { login: OWNER_LOGIN, type: "User" },
        author_association: "MEMBER",
      },
      authorPermission,
    });
    assert.equal(decision.merge, false, String(authorPermission));
    assert.match(decision.reason, /not write or higher/);
  }
});

test("another person's pull request is merged by hand, whatever their role", () => {
  for (const [author, authorPermission] of [
    [{ user: { login: "teammate", type: "User" }, author_association: "MEMBER" }, "write"],
    [{ user: { login: "helper", type: "User" }, author_association: "COLLABORATOR" }, "maintain"],
    [{ user: { login: "co-owner", type: "User" }, author_association: "OWNER" }, "admin"],
  ]) {
    const decision = decide({ pullRequest: author, authorPermission });
    assert.equal(decision.merge, false, JSON.stringify(author));
    assert.match(decision.reason, /is not the owner \(mrhinkle\) or one of the owner's agent apps/);
  }
});

test("apps that are not the owner's agents are merged by hand", () => {
  for (const login of ["dependabot[bot]", "devin-ai-integration[bot]"]) {
    const decision = decide({
      pullRequest: { user: { login, type: "Bot" }, author_association: "NONE" },
    });
    assert.equal(decision.merge, false, login);
    assert.match(decision.reason, /not on the trusted bot list/);
  }
});

test("an unreadable owner login blocks a person's pull request", () => {
  for (const ownerLogin of [null, "", undefined]) {
    const decision = decide({
      pullRequest: { user: { login: OWNER_LOGIN, type: "User" }, author_association: "OWNER" },
      authorPermission: "admin",
      ownerLogin,
    });
    assert.equal(decision.merge, false, String(ownerLogin));
    assert.match(decision.reason, /owner login could not be read/);
  }
});

test("the owner's agents merge only work on an issue the owner opened", () => {
  const cases = [
    [[], /not linked to an issue mrhinkle opened/],
    [[{ number: 7, author: "stranger", isPullRequest: false }], /not linked to an issue mrhinkle opened/],
    [[{ number: 8, author: OWNER_LOGIN, isPullRequest: true }], /not linked to an issue mrhinkle opened/],
    [null, /linked issues could not be read/],
  ];
  for (const [linkedIssues, reason] of cases) {
    const decision = decide({ linkedIssues });
    assert.equal(decision.merge, false, JSON.stringify(linkedIssues));
    assert.match(decision.reason, reason);
  }
  const mixed = decide({
    linkedIssues: [
      { number: 7, author: "stranger", isPullRequest: false },
      ...ownerIssues(),
    ],
  });
  assert.equal(mixed.merge, true, mixed.reason);
});

test("linked issues are read from closing keywords and Refs, same repository only", () => {
  assert.deepEqual(
    linkedIssueNumbers(
      "Closes #29\nRefs #31 and fixes: #12.\nResolved #29 again.\nSee The-AIE/other#5, x#6, refs#4, #77."
    ),
    [29, 31, 12]
  );
  assert.deepEqual(linkedIssueNumbers(""), []);
  assert.deepEqual(linkedIssueNumbers(null), []);
  const many = Array.from({ length: 40 }, (_, i) => `Refs #${i + 1}`).join("\n");
  assert.equal(linkedIssueNumbers(many).length, MAX_LINKED_ISSUES);
});

test("an installed app that is not on the trusted bot list does not merge", () => {
  // Any app installed on the repository can open a same-repository pull
  // request, including one that acts on an outsider's issue or comment.
  for (const login of ["some-triage-agent[bot]", "renovate[bot]", ""]) {
    const decision = decide({
      pullRequest: {
        user: { login, type: "Bot" },
        author_association: "NONE",
      },
    });
    assert.equal(decision.merge, false, login);
    assert.match(decision.reason, /not on the trusted bot list/);
  }
});

test("the owner and the owner's agent apps may merge", () => {
  for (const [author, authorPermission] of [
    [{ user: { login: "mrhinkle", type: "User" }, author_association: "OWNER" }, "admin"],
    [{ user: { login: "MrHinkle", type: "User" }, author_association: "member" }, "write"],
    [{ user: { login: "cos-agent-lanes[bot]", type: "Bot" }, author_association: "CONTRIBUTOR" }, null],
    [{ user: { login: "aie-agent-lanes-grok[bot]", type: "Bot" }, author_association: "NONE" }, null],
    [{ user: { login: "aie-agent-lanes-mini[bot]", type: "Bot" }, author_association: "NONE" }, null],
  ]) {
    const decision = decide({ pullRequest: author, authorPermission });
    assert.equal(decision.merge, true, `${JSON.stringify(author)}: ${decision.reason}`);
  }
  assert.deepEqual([...TRUSTED_AUTHOR_ASSOCIATIONS].sort(), [
    "COLLABORATOR",
    "MEMBER",
    "OWNER",
  ]);
  assert.deepEqual([...TRUSTED_BOT_LOGINS].sort(), [
    "aie-agent-lanes-grok[bot]",
    "aie-agent-lanes-mini[bot]",
    "cos-agent-lanes[bot]",
  ]);
});

test("the author gate runs before the expensive per-PR reads", async () => {
  // A fork or outsider must cost one pull request read (and, for a person,
  // one permission read), not the full status, check-run and compare sweep.
  const source = await readFile(SCRIPT_PATH, "utf8");
  const main = source.slice(source.indexOf("pullRequest = await ghJson("));
  const identity = main.indexOf("authorGate(pullRequest, null, { requirePermission: false, ownerLogin })");
  const permissionRead = main.indexOf("/permission`");
  const gate = main.indexOf("authorGate(pullRequest, authorPermission, { ownerLogin })");
  const issueRead = main.indexOf("/issues/${number}`");
  const issueGate = main.indexOf("ownerIssueGate(linkedIssues, ownerLogin)");
  assert.ok(identity > 0, "main() does not run the identity gate");
  assert.ok(permissionRead > identity, "the permission read runs before forks and outsiders are refused");
  assert.ok(gate > permissionRead, "the permission gate runs before the permission is read");
  assert.ok(issueRead > gate, "linked issues are read before the author gate passes");
  assert.ok(issueGate > issueRead, "the owner-issue gate runs before the issues are read");
  for (const laterRead of ["baseTip(", "/status?per_page", "/check-runs?per_page", "/compare/"]) {
    const at = main.indexOf(laterRead);
    assert.ok(at > issueGate, `${laterRead} runs before the author and owner-issue gates`);
  }
  // Identity-only mode refuses forks and unlisted apps, and passes a
  // same-repository member without asking for a permission yet.
  const fork = routinePullRequest({ head: { sha: HEAD_SHA, repo: { full_name: "x/y" } } });
  assert.equal(authorGate(fork, null, { requirePermission: false }).merge, false);
  const owner = routinePullRequest({ user: { login: OWNER_LOGIN, type: "User" }, author_association: "MEMBER" });
  assert.equal(authorGate(owner, null, { requirePermission: false, ownerLogin: OWNER_LOGIN }), null);
  assert.equal(authorGate(owner, null, { ownerLogin: OWNER_LOGIN }).merge, false);
  const member = routinePullRequest({ user: { login: "teammate", type: "User" }, author_association: "MEMBER" });
  assert.equal(authorGate(member, null, { requirePermission: false, ownerLogin: OWNER_LOGIN }).merge, false);
  assert.equal(
    authorGate(routinePullRequest({ head: { sha: HEAD_SHA, repo: { full_name: "x/y" } } })).merge,
    false
  );
});

test("state GitHub has not computed yet is a block, not an assumption", () => {
  for (const pullRequest of [
    { mergeable: null },
    { mergeable: false },
    { mergeable_state: "behind" },
    { mergeable_state: "blocked" },
    { mergeable_state: "dirty" },
    { draft: true },
    { state: "closed" },
    { base: { ref: "release" } },
    { head: { sha: "not-a-sha" } },
    { head: {} },
  ]) {
    assert.equal(decide({ pullRequest }).merge, false, JSON.stringify(pullRequest));
  }
});

test("an unstable head merges when the only unpassed runs were replaced by a later pass", () => {
  // A superseded run stays cancelled forever and GitHub keeps reporting the
  // pull request as unstable. The latest run of each check decides.
  const superseded = {
    name: "schema-migration-guard",
    head_sha: HEAD_SHA,
    status: "completed",
    conclusion: "cancelled",
    started_at: "2027-01-02T07:12:56Z",
    app: { id: 15368 },
  };
  const rerun = {
    ...superseded,
    conclusion: "success",
    started_at: "2027-01-02T07:14:19Z",
  };
  const decision = decide({
    pullRequest: { mergeable_state: "unstable" },
    checkRuns: greenChecks([superseded, rerun]),
  });
  assert.equal(decision.merge, true, decision.reason);
});

test("an unstable head is still refused, by name, when a check's latest run did not pass", () => {
  for (const conclusion of ["cancelled", "failure", "timed_out"]) {
    const decision = decide({
      pullRequest: { mergeable_state: "unstable" },
      checkRuns: greenChecks([
        {
          name: "schema-migration-guard",
          head_sha: HEAD_SHA,
          status: "completed",
          conclusion,
          started_at: "2027-01-02T07:12:56Z",
          app: { id: 15368 },
        },
      ]),
    });
    assert.equal(decision.merge, false);
    assert.match(decision.reason, /schema-migration-guard concluded/);
  }
  const pending = decide({
    pullRequest: { mergeable_state: "unstable" },
    statuses: greenStatuses([{ context: "vercel", state: "failure", sha: HEAD_SHA }]),
  });
  assert.equal(pending.merge, false);
  assert.match(pending.reason, /commit status vercel is failure/);
});

test("the captain reads the same review sources as the status job", () => {
  assert.deepEqual(reviewEvidenceEndpoints("The-AIE/conference-os", 968), {
    comments: "repos/The-AIE/conference-os/issues/968/comments?per_page=100",
    reviews: "repos/The-AIE/conference-os/pulls/968/reviews?per_page=100",
    reviewComments: "repos/The-AIE/conference-os/pulls/968/comments?per_page=100",
  });
});

// The captain's own fetch-and-evaluate path, with GitHub replaced by fixtures
// keyed on the endpoint, so a source that is not fetched or not forwarded
// changes the verdict.
async function captainEvidence({ reviews = [], reviewComments = [] } = {}) {
  const endpoints = reviewEvidenceEndpoints(REPOSITORY, 1234);
  const lists = {
    [endpoints.comments]: [independentComment()],
    [endpoints.reviews]: reviews,
    [endpoints.reviewComments]: reviewComments,
    [`repos/${REPOSITORY}/pulls/1234/commits?per_page=100`]: [
      { sha: HEAD_SHA, commit: { message: "feat: x\n\nAgent-Vendor: claude" } },
    ],
  };
  return evaluatePullRequestEvidence(
    {
      repo: REPOSITORY,
      pullNumber: 1234,
      headSha: HEAD_SHA,
      pullRequest: routinePullRequest(),
      classification: routineClassification(),
      checkRuns: greenChecks(),
    },
    {
      ghPaginated: async (path) => {
        assert.ok(path in lists, `unexpected list read: ${path}`);
        return lists[path];
      },
      ghJson: async (path) => {
        assert.equal(path, `repos/${REPOSITORY}/commits/${HEAD_SHA}`);
        return {
          author: { login: "cos-agent-lanes[bot]" },
          committer: { login: "cos-agent-lanes[bot]" },
        };
      },
    }
  );
}

test("the captain's verdict depends on pull-request reviews and inline review comments", async () => {
  const baseline = await captainEvidence();
  assert.equal(baseline.pass, true, baseline.reason);
  assert.equal(baseline.independentReview.pass, true);

  // Only a pull-request review says no.
  const rejectedByReview = await captainEvidence({
    reviews: [
      { id: 701, user: { login: "coderabbitai[bot]", type: "Bot" }, state: "CHANGES_REQUESTED", commit_id: HEAD_SHA },
    ],
  });
  assert.equal(rejectedByReview.pass, false);
  assert.equal(rejectedByReview.evidenceType, "trusted-rejection");
  assert.equal(rejectedByReview.evidenceId, "701");

  // Only an inline review comment says no.
  const rejectedInline = await captainEvidence({
    reviewComments: [
      {
        id: 702,
        user: { login: "devin-ai-integration[bot]", type: "Bot" },
        performed_via_github_app: { id: 811515, slug: "devin-ai-integration" },
        commit_id: HEAD_SHA,
      },
    ],
  });
  assert.equal(rejectedInline.pass, false);
  assert.equal(rejectedInline.evidenceType, "trusted-rejection");
  assert.equal(rejectedInline.evidenceId, "702");
});


test("checks and statuses belonging to another head are ignored", () => {
  const otherHead = "c".repeat(40);
  const decision = decide({
    checkRuns: greenChecks([
      {
        name: REQUIRED_CHECK_NAMES[0],
        head_sha: otherHead,
        status: "completed",
        conclusion: "failure",
      },
    ]),
    statuses: greenStatuses([
      { context: "security/snyk", state: "failure", sha: otherHead },
    ]),
  });

  assert.equal(decision.merge, true);
});

test("merge-on-green derives ownerLogin from the required-check OWNER_LOGIN, not the repo org", async () => {
  const script = await readFile(SCRIPT_PATH, "utf8");
  const workflow = await readFile(REQUIRED_CHECK_WORKFLOW_PATH, "utf8");

  assert.match(workflow, /^\s*OWNER_LOGIN:\s*mrhinkle\s*$/m);
  assert.match(script, /ownerLoginFromRequiredCheckWorkflow\(/);
  assert.doesNotMatch(script, /const ownerLogin = repo\.split\("\/"\)\[0\]/);
});

const CONTRACT_FIXTURES = new URL(
  "../tests/fixtures/workflow-contract-1522/",
  import.meta.url,
);

function mergeEligibleRun(doc) {
  const steps = doc?.jobs?.merge?.steps;
  assert.ok(Array.isArray(steps) && steps.length > 0, "missing jobs.merge.steps");
  const step = steps.find((entry) => entry.name === "Merge eligible PRs");
  assert.ok(step, "missing Merge eligible PRs step");
  assert.equal(typeof step.run, "string");
  return step.run;
}

/**
 * Direct `${{ inputs.* }}` interpolation into any shell `run` is script
 * injection on a crafted dispatch input. Scan every step in every job —
 * not only the current last step — so a later-added run body cannot
 * weaken this gate.
 */
function assertNoDirectInputsInterpolationInAnyRun(doc) {
  const jobs = doc?.jobs;
  assert.ok(
    jobs && typeof jobs === "object" && !Array.isArray(jobs),
    "missing jobs",
  );
  for (const [jobId, job] of Object.entries(jobs)) {
    const steps = job?.steps;
    if (!Array.isArray(steps)) continue;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (typeof step?.run !== "string") continue;
      assert.doesNotMatch(
        step.run,
        /\$\{\{\s*inputs\./,
        `jobs.${jobId}.steps[${i}] (${step.name ?? "unnamed"}) interpolates \${{ inputs. }} into run`,
      );
    }
  }
}

// A crafted dispatch input reaching DATABASE_URL is script/connection
// injection exactly like reaching a `run:` — GitHub interpolates
// `${{ inputs.* }}` before the step ever executes. The run-only scan above and
// the first-`run: |`-to-EOF text scan both miss a job- or workflow-level `env:`
// (or `with:`/`outputs:`) block that sits BEFORE the first run body, which is
// where `DATABASE_URL: ${{ inputs.* }}` regressed (#1450). Walk the parsed
// document and reject a sensitive key sourced from inputs in any structured
// env:/with:/outputs: block, at any nesting depth. Benign inputs (PULL_NUMBER,
// DRY_RUN) stay allowed because only sensitive keys are banned.
const INJECTION_SENSITIVE_ENV_KEYS = Object.freeze(["DATABASE_URL"]);

function assertNoInputsIntoSensitiveEnv(doc) {
  const INPUTS = /\$\{\{\s*inputs\./;
  const visit = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => visit(item, `${path}[${i}]`));
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const block of ["env", "with", "outputs"]) {
      const map = node[block];
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const key of INJECTION_SENSITIVE_ENV_KEYS) {
          if (Object.hasOwn(map, key) && INPUTS.test(String(map[key]))) {
            assert.fail(
              `${path}.${block}.${key} interpolates \${{ inputs. }} (injection via dispatch input)`,
            );
          }
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      visit(value, `${path}.${key}`);
    }
  };
  visit(doc, "$");
}

function pullNumberCaseGlob(run) {
  const match = String(run ?? "").match(
    /case "\$PULL_NUMBER" in\s+''\|(.+)\)\s*$/m,
  );
  assert.ok(match, 'merge run must contain case "$PULL_NUMBER" in');
  return match[1];
}

function bashCaseClassify(glob, value) {
  return spawnSync(
    "bash",
    [
      "-c",
      `case "$1" in ''|${glob}) echo reject;; *) echo accept;; esac`,
      "bash",
      value,
    ],
    // Hosted runners run bash under C.UTF-8. Under a locale such as
    // en_US.UTF-8, bash bracket ranges collate, so [0-9] also matches
    // Arabic-Indic digits and the classification depends on the host.
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
  );
}

const PULL_NUMBER_ACCEPTED = Object.freeze(["0", "1", "1234"]);
const PULL_NUMBER_REJECTED = Object.freeze([
  "",
  "12b",
  "1 2",
  "-5",
  "+3",
  "1.0",
  "1_2",
  "12;id",
  "١٢",
  " 12",
]);

function assertPullNumberDigitsGlob(run) {
  const glob = pullNumberCaseGlob(run);
  assert.doesNotMatch(glob, /\(\?[!<=:]/);
  for (const value of PULL_NUMBER_ACCEPTED) {
    const classified = bashCaseClassify(glob, value);
    assert.equal(
      classified.status,
      0,
      `bash error classifying pull_number=${JSON.stringify(value)}: ${classified.stderr}`,
    );
    assert.match(
      classified.stdout,
      /accept/,
      `pull_number=${JSON.stringify(value)} must be accepted as digits-only`,
    );
  }
  for (const value of PULL_NUMBER_REJECTED) {
    const classified = bashCaseClassify(glob, value);
    assert.equal(
      classified.status,
      0,
      `bash error classifying pull_number=${JSON.stringify(value)}: ${classified.stderr}`,
    );
    assert.match(
      classified.stdout,
      /reject/,
      `pull_number=${JSON.stringify(value)} must be rejected as non-digits`,
    );
  }
}

test("merge-on-green also wakes when CI or review evidence completes", async () => {
  const workflow = load(await readFile(WORKFLOW_PATH, "utf8"));
  const ci = load(
    await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")
  );
  const evidence = load(
    await readFile(
      new URL("../.github/workflows/pr-review-evidence.yml", import.meta.url),
      "utf8"
    )
  );

  assert.equal(ci.name, "CI");
  assert.equal(evidence.name, "PR review evidence");
  assert.deepEqual(workflow.on.workflow_run.workflows, [ci.name, evidence.name]);
  assert.deepEqual(workflow.on.workflow_run.types, ["completed"]);
  assert.ok(Array.isArray(workflow.on.schedule));
  assert.equal(workflow.on.schedule[0].cron, "*/10 * * * *");
  assert.ok(workflow.on.workflow_dispatch);
  assert.equal(workflow.jobs.merge["runs-on"], "ubuntu-24.04");
  assert.equal(workflow.concurrency.group, "merge-on-green");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.match(
    workflow.jobs.merge.steps[0].with.ref,
    /github\.event\.repository\.default_branch/
  );
});

test("the workflow merges from trusted default-branch code, serialized, and never uses GitHub auto-merge", async () => {
  const workflow = await readFile(WORKFLOW_PATH, "utf8");
  const doc = load(workflow);
  const run = mergeEligibleRun(doc);

  assert.match(workflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /group: merge-on-green/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /node scripts\/merge-on-green\.mjs/);
  assert.match(workflow, /if: github\.repository == 'The-AIE\/conference-os'/);
  assert.doesNotMatch(workflow, /github\.repository == 'mrhinkle\/conference-os'/);
  // The dispatch input reaches the shell only through the environment, is
  // rejected unless it is digits, and is passed as a quoted argument.
  assert.match(workflow, /PULL_NUMBER: \$\{\{ inputs\.pull_number \}\}/);
  assert.match(workflow, /\*\[!0-9\]\*\)/);
  assert.match(workflow, /args\+=\(--pr "\$PULL_NUMBER"\)/);
  assert.doesNotMatch(workflow, /format\('--pr \{0\}'/);
  assert.doesNotMatch(run, /\$\{\{\s*inputs\./);
  assertNoDirectInputsInterpolationInAnyRun(doc);
  assertNoInputsIntoSensitiveEnv(doc);
  // First `run: |` → EOF. Covers later steps' shell:/env:/with:, not just
  // `run`. Do not scan the whole document: PULL_NUMBER/DRY_RUN sit in
  // step env *before* the first `run: |` and legitimately interpolate inputs.
  const firstRunBlock = workflow.indexOf("run: |");
  assert.ok(firstRunBlock >= 0, 'merge-on-green.yml must contain a `run: |` block');
  assert.doesNotMatch(
    workflow.slice(firstRunBlock),
    /\$\{\{\s*inputs\./,
    "from first run: | to EOF must not interpolate ${{ inputs. }} (covers later steps' shell:/env:/with:)",
  );
  assert.doesNotMatch(workflow, /^\s*pull_request(_target)?:/m);
  assert.doesNotMatch(workflow, /\bautoMergeRequest\b/);
  assert.doesNotMatch(workflow, /--auto\b/);
  assertPullNumberDigitsGlob(run);
});

test("rejects a #1522 fixture whose pull_number case glob is JS-only lookahead", () => {
  const fixture = readFileSync(
    new URL("mg1-invalid-case-glob.yml", CONTRACT_FIXTURES),
    "utf8",
  );
  const run = mergeEligibleRun(load(fixture));
  const glob = pullNumberCaseGlob(run);
  assert.match(glob, /\(\?!x\)/);
  const classified = bashCaseClassify(glob, "1234");
  assert.notEqual(classified.status, 0);
  assert.throws(() => assertPullNumberDigitsGlob(run));
});

test("rejects a #1522 fixture whose pull_number case glob is a letter-only decoy", () => {
  const fixture = readFileSync(
    new URL("mg1-weakened-digits-glob.yml", CONTRACT_FIXTURES),
    "utf8",
  );
  const run = mergeEligibleRun(load(fixture));
  const glob = pullNumberCaseGlob(run);
  assert.equal(glob, "*[a]*");
  assert.match(fixture, /\*\[!0-9\]\*\)/);
  const classified = bashCaseClassify(glob, "12b");
  assert.equal(classified.status, 0, classified.stderr);
  assert.match(classified.stdout, /accept/);
  assert.throws(
    () => assertPullNumberDigitsGlob(run),
    /pull_number="12b" must be rejected as non-digits/,
  );
});

test("rejects a #1450 fixture that sources DATABASE_URL from a dispatch input via env:", () => {
  // Non-vacuity: the widened structured scan must catch what the run-only scan
  // cannot. This fixture puts `DATABASE_URL: ${{ inputs.* }}` in a job-level
  // env: block (before the first run body) while every `run:` stays clean, so
  // assertNoDirectInputsInterpolationInAnyRun passes and only the widened
  // env:/with:/outputs: scan fails.
  const fixture = readFileSync(
    new URL("mg2-database-url-inputs-env.yml", CONTRACT_FIXTURES),
    "utf8",
  );
  const doc = load(fixture);
  assertNoDirectInputsInterpolationInAnyRun(doc);
  assert.throws(
    () => assertNoInputsIntoSensitiveEnv(doc),
    /DATABASE_URL interpolates \$\{\{ inputs\. \}\}/,
  );
});

test("reads use the scoped Actions token while only the merge uses the captain identity", async () => {
  // Events created by GITHUB_TOKEN do not start workflow runs, so merging with
  // it would skip ci.yml, status-refresh.yml, and the Clerk matrix on main. The
  // fine-grained merge token also cannot read check-runs, so the identities
  // must remain separate rather than sharing GH_TOKEN for the whole process.
  const workflow = await readFile(WORKFLOW_PATH, "utf8");
  const script = await readFile(SCRIPT_PATH, "utf8");

  assert.match(workflow, /GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(
    workflow,
    /MERGE_CAPTAIN_TOKEN: \$\{\{ secrets\.MERGE_CAPTAIN_TOKEN \}\}/
  );
  assert.match(
    workflow,
    /HAS_MERGE_IDENTITY: \$\{\{ secrets\.MERGE_CAPTAIN_TOKEN != '' \}\}/
  );
  assert.match(workflow, /^\s+contents: read$/m);
  assert.match(workflow, /^\s+pull-requests: read$/m);
  assert.match(workflow, /^\s+issues: read$/m);
  assert.match(script, /const mergeToken = process\.env\.MERGE_CAPTAIN_TOKEN/);
  assert.match(script, /env: \{ \.\.\.process\.env, GH_TOKEN: mergeToken \}/);
  // Absent that identity the sweep still reports, but merges nothing.
  assert.match(
    workflow,
    /if \[ "\$\{HAS_MERGE_IDENTITY:-false\}" != "true" \][\s\S]{0,400}args\+=\(--dry-run\)/
  );
});

test("the classified file set comes from the two pinned SHAs", async () => {
  // `pulls/:n/files` follows the head as it moves, so an A -> B -> A flap would
  // satisfy `--match-head-commit A` while carrying B's classification.
  const script = await readFile(SCRIPT_PATH, "utf8");

  assert.match(
    script,
    /compare\/\$\{baseSha\}\.\.\.\$\{headSha\}\?per_page=100`,\s*\n?\s*\{ paginate: true \}/
  );
  assert.match(script, /files\.length >= COMPARE_FILE_CAP\) return null/);
  assert.match(script, /classification = files\s*\n?\s*\? classifyPullRequestRisk\(files, riskContext\)/);
  // The risk context is still read for its labels, but never for its files.
  assert.doesNotMatch(script, /classifyPullRequestRisk\(\s*(context|riskContext)\.files/);
  // Manifests are read at the pinned SHAs, not from the branch.
  assert.match(script, /contents\/\$\{MANIFEST_PATH\}\?ref=\$\{sha\}/);
});

test("the merge call pins the reviewed head", async () => {
  const script = await readFile(
    new URL("./merge-on-green.mjs", import.meta.url),
    "utf8"
  );

  assert.match(script, /"--match-head-commit"/);
  assert.match(script, /"--squash"/);
  // A stale routine head can be updated with the same captain token, pinned to
  // the evaluated SHA, and that call is not a merge. The call stays off unless
  // MERGE_CAPTAIN_UPDATE_BRANCH is exactly "true": the update-branch commit is
  // unsigned and owner-attributed.
  assert.match(script, /repos\/\$\{repo\}\/pulls\/\$\{pullNumber\}\/update-branch/);
  assert.match(script, /expected_head_sha=\$\{expectedHeadSha\}/);
  assert.match(script, /"--method",\s*\n?\s*"PUT"/);
  assert.match(script, /shouldRequestBranchUpdate\(/);
  assert.match(script, /if \(options\.updateEnabled !== true\) return false/);
  assert.match(
    script,
    /updateEnabled: process\.env\.MERGE_CAPTAIN_UPDATE_BRANCH === "true"/
  );
  // The base is re-read immediately before the merge, because GitHub's merge API
  // pins only the head and `main` has no merge queue.
  assert.match(
    script,
    /await baseTip\(args\.repo, args\.baseRef\)\) !== decision\.baseSha/
  );
  assert.doesNotMatch(script, /"--admin"/);
  assert.doesNotMatch(script, /--auto\b/);
});

test("every list read is paginated, since an unread page would fail open", async () => {
  const script = await readFile(
    new URL("./merge-on-green.mjs", import.meta.url),
    "utf8"
  );

  for (const path of [
    /commits\/\$\{headSha\}\/status\?per_page=100`,\s*\n?\s*"statuses"/,
    /commits\/\$\{headSha\}\/check-runs\?per_page=100`,\s*\n?\s*"check_runs"/,
    /pulls\?state=open&base=\$\{args\.baseRef\}&sort=created&direction=asc&per_page=100/,
  ]) {
    assert.match(script, path);
  }
  assert.match(script, /"--paginate", "--slurp"/);
  // No default cap: twenty permanently blocked pull requests must not starve
  // every eligible one behind them.
  assert.doesNotMatch(script, /limit: 20/);
});

const INDEPENDENT_TRUST = JSON.parse(readFileSync(
  new URL("../.github/review-evidence-trust.json", import.meta.url), "utf8"
));

function independentComment({ head = HEAD_SHA, verdict = "PASS", ...overrides } = {}) {
  return {
    id: 645,
    user: { login: "aie-independent-review[bot]" },
    performed_via_github_app: { id: 5189740, slug: "aie-independent-review" },
    body: `Independent review\nVERDICT: ${verdict}\n<!-- review-evidence:v1\nhead-sha: ${head}\nresult: pass\n-->`,
    ...overrides,
  };
}

for (const [risk, flags, label] of [
  ["routine", {}, "routine"],
  ["schema", { schema: true, ownerGated: true }, "owner-gate-schema"],
  ["tier-c", { tierC: true, ownerGated: true }, "owner-gate-tierc"],
  ["major-bump", { majorBump: true, ownerGated: true }, "owner-gate-major-bump"],
]) {
  for (const [scenario, comments, expected] of [
    ["exact-head PASS", [independentComment()], true],
    ["multiple reviewers PASS", [independentComment({ verdict: "PASS\nVERDICT: PASS" })], true],
    ["missing comment", [], false],
    ["older head PASS even with proven carryover", [independentComment({ head: BASE_SHA })], false],
    ["REQUEST_CHANGES despite pass marker", [independentComment({ verdict: "REQUEST_CHANGES" })], false],
    ["FAIL despite pass marker", [independentComment({ verdict: "FAIL" })], false],
    ["conflicting verdicts", [independentComment({ verdict: "FAIL\nVERDICT: PASS" })], false],
    ["missing verdict", [independentComment({ verdict: "" })], false],
    ["marker-only evidence", [independentComment({ body: `<!-- review-evidence:v1\nhead-sha: ${HEAD_SHA}\nresult: pass\n-->` })], false],
    ["impersonating actor", [independentComment({ user: { login: "untrusted-reviewer" } })], false],
    ["missing app metadata", [independentComment({ performed_via_github_app: null })], false],
    ["wrong app ID", [independentComment({ performed_via_github_app: { id: 1, slug: "aie-independent-review" } })], false],
    ["wrong app slug", [independentComment({ performed_via_github_app: { id: 5189740, slug: "other-app" } })], false],
  ]) {
    test(`#645 ${risk}: ${scenario} with CodeRabbit approval`, () => {
      const classification = routineClassification({ risk, ...flags });
      const evidence = evaluateMergeReviewEvidence({
        headSha: HEAD_SHA,
        classification,
        trustConfig: INDEPENDENT_TRUST,
        comments,
        reviews: [{ id: 646, user: { login: "coderabbitai[bot]", type: "Bot" }, state: "APPROVED", commit_id: HEAD_SHA }],
        pullRequestAuthor: "cos-agent-lanes[bot]",
        headCommitActors: ["cos-agent-lanes[bot]"],
        equivalentHeads: [BASE_SHA],
        equivalentHeadActors: { [BASE_SHA]: ["cos-agent-lanes[bot]"] },
      });
      const decision = decide({
        classification,
        pullRequest: { labels: [{ name: label }] },
        evidence,
      });
      assert.equal(decision.merge, expected, decision.reason);
      if (!expected) assert.match(decision.reason, /independent.*exact.*head/i);
    });
  }
}

test("#645 missing or stale independent evaluation cannot authorize a merge", () => {
  for (const independentReview of [undefined, { pass: false, headSha: HEAD_SHA }, { pass: true, headSha: BASE_SHA }]) {
    const decision = decide({ evidence: { pass: true, independentReview } });
    assert.equal(decision.merge, false);
    assert.match(decision.reason, /independent.*exact.*head/i);
  }
});

test("#645 independent PASS cannot replace the existing trusted review rejection", () => {
  const evidence = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [independentComment()],
    reviews: [{ id: 646, user: { login: "coderabbitai[bot]", type: "Bot" }, state: "CHANGES_REQUESTED", commit_id: HEAD_SHA }],
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
  });
  assert.equal(evidence.independentReview.pass, true);
  assert.equal(evidence.pass, false);
  assert.equal(decide({ evidence }).merge, false);
});

test("#645 app verdict requires the configured trust policy and implementer separation", () => {
  for (const overrides of [
    { trustConfig: {} },
    { pullRequestAuthor: "aie-independent-review[bot]" },
    { headCommitActors: ["aie-independent-review[bot]"] },
    { pullRequestAuthor: null, headCommitActors: [] },
  ]) {
    const evidence = evaluateMergeReviewEvidence({
      headSha: HEAD_SHA,
      classification: routineClassification(),
      trustConfig: INDEPENDENT_TRUST,
      comments: [independentComment()],
      pullRequestAuthor: "cos-agent-lanes[bot]",
      headCommitActors: ["cos-agent-lanes[bot]"],
      ...overrides,
    });
    assert.equal(evidence.independentReview.pass, false);
    assert.equal(decide({ evidence }).merge, false);
  }
});

// Two-agent review lane: either frontier agent may supply the merge-time
// independent review for the other's work, so the queue does not depend on one
// reviewer being online.
function agentIndependentComment(app, { verdict = "PASS", head = HEAD_SHA, result = "pass" } = {}) {
  return {
    id: 950,
    user: { login: "mrhinkle" },
    author_association: "OWNER",
    performed_via_github_app: app,
    body: `Review\nVERDICT: ${verdict}\n<!-- review-evidence:v1\nhead-sha: ${head}\nresult: ${result}\n-->`,
  };
}
const CODEX_REVIEW_APP = { id: 1144995, slug: "chatgpt-codex-connector" };
const CLAUDE_REVIEW_APP = { id: 1236702, slug: "claude" };

for (const [risk, flags, label] of [
  ["routine", {}, "routine"],
  ["schema", { schema: true, ownerGated: true }, "owner-gate-schema"],
  ["tier-c", { tierC: true, ownerGated: true }, "owner-gate-tierc"],
]) {
  for (const [scenario, app, vendors, options, expected] of [
    ["Codex PASS on Claude's work", CODEX_REVIEW_APP, ["claude"], {}, true],
    ["Claude PASS on Codex's work", CLAUDE_REVIEW_APP, ["codex"], {}, true],
    ["Codex PASS on its own work", CODEX_REVIEW_APP, ["codex"], {}, false],
    ["Claude PASS on its own work", CLAUDE_REVIEW_APP, ["claude"], {}, false],
    ["PASS on work both wrote", CODEX_REVIEW_APP, ["claude", "codex"], {}, false],
    ["PASS with an untagged commit", CODEX_REVIEW_APP, null, {}, false],
    ["marker without a verdict line", CODEX_REVIEW_APP, ["claude"], { verdict: "" }, false],
    ["REQUEST_CHANGES verdict", CODEX_REVIEW_APP, ["claude"], { verdict: "REQUEST_CHANGES" }, false],
    ["PASS for an older head", CODEX_REVIEW_APP, ["claude"], { head: BASE_SHA }, false],
    ["PASS from the wrong App", { id: 7, slug: "claude" }, ["codex"], {}, false],
  ]) {
    test(`two-agent lane ${risk}: ${scenario}`, () => {
      const classification = routineClassification({ risk, ...flags });
      const evidence = evaluateMergeReviewEvidence({
        headSha: HEAD_SHA,
        classification,
        trustConfig: INDEPENDENT_TRUST,
        comments: [agentIndependentComment(app, options)],
        pullRequestAuthor: "mrhinkle",
        headCommitActors: ["claude"],
        implementerVendors: vendors,
        equivalentHeads: [BASE_SHA],
        equivalentHeadActors: { [BASE_SHA]: ["claude"] },
      });
      const decision = decide({
        classification,
        pullRequest: { labels: [{ name: label }] },
        evidence,
      });
      assert.equal(decision.merge, expected, decision.reason);
      assert.equal(evidence.independentReview.pass, expected);
    });
  }
}

test("two-agent lane: a provider not marked independentReviewer cannot supply the merge-time review", () => {
  const trustConfig = {
    trustedCommentProviders: INDEPENDENT_TRUST.trustedCommentProviders.map(
      ({ independentReviewer, ...provider }) => provider
    ),
  };
  for (const comment of [independentComment(), agentIndependentComment(CODEX_REVIEW_APP)]) {
    const evidence = evaluateMergeReviewEvidence({
      headSha: HEAD_SHA,
      classification: routineClassification(),
      trustConfig,
      comments: [comment],
      pullRequestAuthor: "cos-agent-lanes[bot]",
      headCommitActors: ["cos-agent-lanes[bot]"],
      implementerVendors: ["claude"],
    });
    assert.equal(evidence.independentReview.pass, false);
    assert.equal(decide({ evidence }).merge, false);
  }
});

test("two-agent lane: one reviewer's incomplete comment does not hide another's valid review", () => {
  // Codex comes first in the trust file and posted a pass marker with no verdict.
  const markerOnly = {
    ...agentIndependentComment(CODEX_REVIEW_APP),
    id: 951,
    body: `<!-- review-evidence:v1\nhead-sha: ${HEAD_SHA}\nresult: pass\n-->`,
  };
  const evidence = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [markerOnly, independentComment()],
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    implementerVendors: ["claude"],
  });
  assert.equal(evidence.independentReview.pass, true);

  // A self-authored review from one agent does not hide the other agent's review.
  const both = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [
      { ...agentIndependentComment(CLAUDE_REVIEW_APP), id: 952 },
      agentIndependentComment(CODEX_REVIEW_APP),
    ],
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["claude"],
    implementerVendors: ["claude"],
  });
  assert.equal(both.independentReview.pass, true);
});

test("two-agent lane: a trusted FAIL still blocks when another reviewer passes the same head", () => {
  const evidence = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [
      { ...agentIndependentComment(CODEX_REVIEW_APP, { verdict: "FAIL", result: "fail" }), id: 953 },
      independentComment(),
    ],
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    implementerVendors: ["claude"],
  });
  assert.equal(evidence.pass, false);
  assert.equal(
    decide({ pullRequest: { labels: [{ name: "routine" }] }, evidence }).merge,
    false
  );
});

test("two-agent lane: a FAIL verdict under a pass marker is not outvoted by another reviewer", () => {
  for (const verdict of ["FAIL", "REQUEST_CHANGES", "PASS\nVERDICT: FAIL"]) {
    // Claude wrote nothing here, so both reviewers are distinct from the writer.
    const evidence = evaluateMergeReviewEvidence({
      headSha: HEAD_SHA,
      classification: routineClassification(),
      trustConfig: INDEPENDENT_TRUST,
      comments: [
        { ...agentIndependentComment(CODEX_REVIEW_APP, { verdict }), id: 954 },
        { ...agentIndependentComment(CLAUDE_REVIEW_APP), id: 955 },
      ],
      pullRequestAuthor: "mrhinkle",
      headCommitActors: ["mrhinkle"],
      implementerVendors: ["grok"],
    });
    assert.equal(evidence.independentReview.pass, false, verdict);
    assert.equal(
      decide({ pullRequest: { labels: [{ name: "routine" }] }, evidence }).merge,
      false
    );
  }
  // The writer's own contrary verdict is not evidence and does not hold the head.
  const selfObjection = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [
      { ...agentIndependentComment(CLAUDE_REVIEW_APP, { verdict: "FAIL" }), id: 956 },
      agentIndependentComment(CODEX_REVIEW_APP),
    ],
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["claude"],
    implementerVendors: ["claude"],
  });
  assert.equal(selfObjection.independentReview.pass, true);
});

test("two-agent lane: a FAIL verdict under a pass marker holds the head when authors are unresolved", () => {
  for (const implementerVendors of [null, []]) {
    const evidence = evaluateMergeReviewEvidence({
      headSha: HEAD_SHA,
      classification: routineClassification(),
      trustConfig: INDEPENDENT_TRUST,
      comments: [
        { ...agentIndependentComment(CODEX_REVIEW_APP, { verdict: "FAIL" }), id: 957 },
        independentComment(),
      ],
      pullRequestAuthor: "cos-agent-lanes[bot]",
      headCommitActors: ["cos-agent-lanes[bot]"],
      implementerVendors,
    });
    assert.equal(evidence.independentReview.pass, false);
    assert.equal(
      decide({ pullRequest: { labels: [{ name: "routine" }] }, evidence }).merge,
      false
    );
  }
  // A result: fail marker with unresolved authors fails the shared gate itself.
  const rejected = evaluateMergeReviewEvidence({
    headSha: HEAD_SHA,
    classification: routineClassification(),
    trustConfig: INDEPENDENT_TRUST,
    comments: [
      { ...agentIndependentComment(CODEX_REVIEW_APP, { verdict: "FAIL", result: "fail" }), id: 958 },
      independentComment(),
    ],
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    implementerVendors: null,
  });
  assert.equal(rejected.pass, false);
  assert.equal(rejected.evidenceType, "trusted-rejection");
});

test("#953 the captain never merges a head that changes review controls, agent rules or CI workflows", () => {
  for (const ownerMergeFiles of [
    [".github/workflows/ci.yml"],
    [".github/actions/setup/action.yml"],
    [".github/review-evidence-trust.json"],
    ["scripts/merge-on-green.mjs", "scripts/pr-review-evidence.mjs", "AGENTS.md", "CLAUDE.md"],
    ["docs/runbooks/risk-based-development.md"],
  ]) {
    const decision = decide({
      classification: routineClassification({ ownerMergeFiles }),
    });
    assert.equal(decision.merge, false, ownerMergeFiles.join(","));
    assert.match(decision.reason, /owner merges this by hand/);
    assert.match(decision.reason, new RegExp(ownerMergeFiles[0].replaceAll(".", "\\.")));
  }
  // The same otherwise-eligible head merges when it touches none of them.
  assert.equal(decide().merge, true);
  // A classification that does not say which files are owner-merge is a block.
  const unknown = routineClassification();
  delete unknown.ownerMergeFiles;
  assert.equal(decide({ classification: unknown }).merge, false);
});
