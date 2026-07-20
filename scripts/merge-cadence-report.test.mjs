/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyBranch,
  classifyPullRequest,
  evaluateRequiredChecks,
  findPullRequestOverlaps,
  renderReport,
} from "./merge-cadence-report.mjs";

const NOW = new Date("2026-07-19T16:00:00Z");

function successfulChecks() {
  return [
    {
      name: "DCO",
      workflowName: "DCO",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
    {
      name: "quality",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
    {
      name: "build-e2e",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com/the-aie/conference-os-vercel/example-deployment",
    },
  ];
}

function pullRequest(overrides = {}) {
  return {
    number: 105,
    title: "Cadence",
    url: "https://github.com/mrhinkle/conference-os/pull/999",
    createdAt: "2026-07-19T14:00:00Z",
    updatedAt: "2026-07-19T15:00:00Z",
    isDraft: false,
    headRefName: "docs/105-merge-cadence",
    headRefOid: "a".repeat(40),
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    closingIssuesReferences: [{ number: 105 }],
    statusCheckRollup: successfulChecks(),
    files: [],
    ...overrides,
  };
}

test("requires the canonical preview and ignores the deprecated Vercel project", () => {
  const checks = successfulChecks().filter((check) => check.context !== "Vercel");
  checks.push({
    context: "Vercel – conference-os",
    state: "SUCCESS",
    targetUrl: "https://vercel.com/the-aie/conference-os/deprecated-deployment",
  });

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, false);
  assert.deepEqual(result.missing.map(({ key }) => key), ["preview"]);
});

test("classifies an exact-head green pull request as automated-gate ready", () => {
  const result = classifyPullRequest(pullRequest(), NOW);

  assert.equal(result.queue, "automated-ready");
  assert.match(result.reason, /automated exact-head gates/);
});

test("uses an in-progress CheckRun status when GitHub sends an empty conclusion", () => {
  const result = classifyPullRequest(
    pullRequest({
      statusCheckRollup: successfulChecks()
        .filter((check) => check.name !== "build-e2e")
        .map((check) =>
          check.name === "quality"
            ? { ...check, conclusion: "", status: "IN_PROGRESS" }
            : check
        ),
    }),
    NOW
  );

  assert.equal(result.queue, "waiting");
  assert.match(result.reason, /still running/);
});

test("uses the latest same-name run instead of a superseded failure", () => {
  const checks = successfulChecks().filter((check) => check.name !== "quality");
  checks.push(
    {
      name: "quality",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-07-19T15:00:00Z",
    }
  );

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, true);
  assert.equal(result.failed.length, 0);
});

test("does not hide an un-timestamped pending run behind an older success", () => {
  const checks = successfulChecks().filter((check) => check.name !== "quality");
  checks.push(
    {
      name: "quality",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowName: "CI",
      status: "IN_PROGRESS",
      conclusion: "",
    }
  );

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, false);
  assert.equal(result.pending, true);
});

test("ignores a same-name success from an unrelated workflow", () => {
  const checks = successfulChecks().filter((check) => check.name !== "quality");
  checks.push(
    {
      name: "quality",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowName: "Shadow CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-07-19T15:00:00Z",
    }
  );

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, false);
  assert.deepEqual(result.failed.map(({ key }) => key), ["quality"]);
});

test("keeps missing issue mapping and failed checks out of the ready queue", () => {
  const noIssue = classifyPullRequest(
    pullRequest({ closingIssuesReferences: [] }),
    NOW
  );
  const failed = classifyPullRequest(
    pullRequest({
      statusCheckRollup: successfulChecks().map((check) =>
        check.name === "quality" ? { ...check, conclusion: "FAILURE" } : check
      ),
    }),
    NOW
  );

  assert.equal(noIssue.queue, "attention");
  assert.match(noIssue.reason, /closing issue/);
  assert.equal(failed.queue, "attention");
  assert.match(failed.reason, /quality/);
});

test("keeps exact-head review separate from automated readiness", () => {
  const report = renderReport({
    repo: "mrhinkle/conference-os",
    generatedAt: NOW,
    pullRequests: [classifyPullRequest(pullRequest(), NOW)],
    issueMap: new Map([[105, { labels: [] }]]),
    overlaps: [],
    orphanBranches: [],
  });

  assert.match(report, /machine checks passed; it is not approval to merge/);
  assert.match(report, /Vercel Agent Review or the documented independent Codex replacement/);
});

test("reports functional file overlap but ignores claim bookkeeping", () => {
  const overlaps = findPullRequestOverlaps([
    pullRequest({
      number: 1,
      files: [
        { path: "docs/active-work.md" },
        { path: "prisma/schema.prisma" },
      ],
    }),
    pullRequest({
      number: 2,
      files: [
        { path: "docs/active-work.md" },
        { path: "prisma/schema.prisma" },
      ],
    }),
  ]);

  assert.deepEqual(overlaps, [
    { left: 1, right: 2, shared: ["prisma/schema.prisma"] },
  ]);
});

test("only marks a no-PR branch for deletion when main contains its tip", () => {
  const branch = {
    name: "feat/merged",
    protected: false,
    commit: { sha: "a".repeat(40) },
  };
  const result = classifyBranch(
    branch,
    {
      ahead_by: 0,
      behind_by: 4,
      commits: [],
      merge_base_commit: {
        sha: "a".repeat(40),
        commit: { committer: { date: "2026-07-18T00:00:00Z" } },
      },
    },
    NOW
  );

  assert.match(result.disposition, /delete candidate/);
});

test("preserves wip snapshots even when their tip is already in main", () => {
  const result = classifyBranch(
    {
      name: "wip/preservation",
      protected: false,
      commit: { sha: "a".repeat(40) },
    },
    {
      ahead_by: 0,
      behind_by: 1,
      commits: [],
      merge_base_commit: {
        sha: "a".repeat(40),
        commit: { committer: { date: "2026-07-18T00:00:00Z" } },
      },
    },
    NOW
  );

  assert.match(result.disposition, /preservation snapshot/);
});
