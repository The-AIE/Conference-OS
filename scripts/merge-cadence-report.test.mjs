/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  attachWorkflowProvenance,
  classifyBranch,
  classifyPullRequest,
  evaluateRequiredChecks,
  findPullRequestOverlaps,
  renderReport,
} from "./merge-cadence-report.mjs";

const NOW = new Date("2026-07-19T16:00:00Z");
const HEAD_SHA = "a".repeat(40);

function successfulChecks() {
  return [
    {
      name: "DCO",
      workflowPath: ".github/workflows/dco.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
    {
      name: "quality",
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
    {
      name: "build-e2e-required",
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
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
    headRefOid: HEAD_SHA,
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
  checks.push(
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://evil.example/the-aie/conference-os-vercel/fake-deployment",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl: "prefix/the-aie/conference-os-vercel/fake-deployment",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com:444/the-aie/conference-os-vercel/fake-deployment",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://user:pass@vercel.com/the-aie/conference-os-vercel/fake-deployment",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com/the-aie/conference-os-vercel/fake%2Fdeployment",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com/the-aie/conference-os-vercel/fake-deployment?redirect=evil",
    },
    {
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com/the-aie/conference-os-vercel/fake-deployment#spoof",
    }
  );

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
        .filter((check) => check.name !== "build-e2e-required")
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
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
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
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "IN_PROGRESS",
      conclusion: "",
    }
  );

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, false);
  assert.equal(result.pending, true);
});

test("ignores a same-name success from a different workflow path", () => {
  const checks = successfulChecks().filter((check) => check.name !== "quality");
  checks.push(
    {
      name: "quality",
      workflowPath: ".github/workflows/ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: "2026-07-19T14:00:00Z",
    },
    {
      name: "quality",
      workflowPath: ".github/workflows/shadow-ci.yml",
      workflowEvent: "pull_request",
      workflowHeadSha: HEAD_SHA,
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: "2026-07-19T15:00:00Z",
    }
  );

  const result = evaluateRequiredChecks(checks);

  assert.equal(result.success, false);
  assert.deepEqual(result.failed.map(({ key }) => key), ["quality"]);
});

test("attaches immutable workflow provenance only from this repository", () => {
  const pullRequests = [
    pullRequest({
      statusCheckRollup: [
        {
          name: "quality",
          detailsUrl:
            "https://github.com/mrhinkle/conference-os/actions/runs/123/job/456",
        },
        {
          name: "quality",
          detailsUrl: "https://github.com/other/repo/actions/runs/123/job/456",
        },
      ],
    }),
  ];
  const enriched = attachWorkflowProvenance(
    pullRequests,
    "mrhinkle/conference-os",
    new Map([
      [
        "123",
        {
          path: ".github/workflows/ci.yml",
          event: "pull_request",
          head_sha: HEAD_SHA,
        },
      ],
    ]),
    new Map([
      [
        "456",
        {
          id: 456,
          run_id: 123,
          name: "quality",
          status: "completed",
          conclusion: "failure",
          started_at: "2026-07-19T15:00:00Z",
          completed_at: "2026-07-19T15:01:00Z",
        },
      ],
    ])
  );

  assert.equal(
    enriched[0].statusCheckRollup[0].workflowPath,
    ".github/workflows/ci.yml"
  );
  assert.equal(enriched[0].statusCheckRollup[0].workflowHeadSha, HEAD_SHA);
  assert.equal(enriched[0].statusCheckRollup[0].workflowJobId, "456");
  assert.equal(enriched[0].statusCheckRollup[0].conclusion, "FAILURE");
  assert.equal(enriched[0].statusCheckRollup[1].workflowPath, undefined);
  assert.match(
    enriched[0].statusCheckRollup[1].workflowProvenanceError,
    /could not be verified/
  );
});

test("uses the Actions job result instead of a forged check alias", () => {
  const pullRequests = [
    pullRequest({
      statusCheckRollup: [
        {
          name: "quality",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          startedAt: "2026-07-19T16:00:00Z",
          detailsUrl:
            "https://github.com/mrhinkle/conference-os/actions/runs/123/job/456",
        },
      ],
    }),
  ];
  const enriched = attachWorkflowProvenance(
    pullRequests,
    "mrhinkle/conference-os",
    new Map([
      [
        "123",
        {
          path: ".github/workflows/ci.yml",
          event: "pull_request",
          head_sha: HEAD_SHA,
        },
      ],
    ]),
    new Map([
      [
        "456",
        {
          id: 456,
          run_id: 123,
          name: "quality",
          status: "completed",
          conclusion: "failure",
          started_at: "2026-07-19T14:00:00Z",
          completed_at: "2026-07-19T14:01:00Z",
        },
      ],
    ])
  );

  const result = evaluateRequiredChecks(
    [...successfulChecks().filter((check) => check.name !== "quality"), ...enriched[0].statusCheckRollup],
    HEAD_SHA
  );

  assert.equal(result.success, false);
  assert.deepEqual(result.failed.map(({ key }) => key), ["quality"]);
});

test("fails closed when a newer Actions check has unresolved provenance", () => {
  const checks = successfulChecks().filter((check) => check.name !== "quality");
  const enriched = attachWorkflowProvenance(
    [
      pullRequest({
        statusCheckRollup: [
          {
            name: "quality",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            startedAt: "2026-07-19T14:00:00Z",
            detailsUrl:
              "https://github.com/mrhinkle/conference-os/actions/runs/123/job/456",
          },
          {
            name: "quality",
            status: "COMPLETED",
            conclusion: "FAILURE",
            startedAt: "2026-07-19T15:00:00Z",
            detailsUrl:
              "https://github.com/mrhinkle/conference-os/actions/runs/789/job/999",
          },
        ],
      }),
    ],
    "mrhinkle/conference-os",
    new Map([
      [
        "123",
        {
          path: ".github/workflows/ci.yml",
          event: "pull_request",
          head_sha: HEAD_SHA,
        },
      ],
    ]),
    new Map([
      [
        "456",
        {
          id: 456,
          run_id: 123,
          name: "quality",
          status: "completed",
          conclusion: "success",
          started_at: "2026-07-19T14:00:00Z",
          completed_at: "2026-07-19T14:01:00Z",
        },
      ],
    ])
  );

  const result = evaluateRequiredChecks(
    [...checks, ...enriched[0].statusCheckRollup],
    HEAD_SHA
  );

  assert.equal(result.success, false);
  assert.deepEqual(result.failed.map(({ key }) => key), ["actionsProvenance"]);
});

test("fails closed on required checks with missing Actions provenance fields", () => {
  const cases = [
    {
      label: "missing details URL",
      newerCheck: { detailsUrl: undefined },
    },
    { label: "missing workflow path", run: { path: undefined } },
    { label: "missing workflow event", run: { event: undefined } },
    { label: "missing workflow head", run: { head_sha: undefined } },
    { label: "missing job name", job: { name: undefined } },
  ];

  for (const testCase of cases) {
    const newerCheck = {
      name: "quality",
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: "2026-07-19T15:00:00Z",
      detailsUrl:
        "https://github.com/mrhinkle/conference-os/actions/runs/789/job/999",
      ...testCase.newerCheck,
    };
    const enriched = attachWorkflowProvenance(
      [pullRequest({ statusCheckRollup: [newerCheck] })],
      "mrhinkle/conference-os",
      new Map([
        [
          "789",
          {
            path: ".github/workflows/ci.yml",
            event: "pull_request",
            head_sha: HEAD_SHA,
            ...testCase.run,
          },
        ],
      ]),
      new Map([
        [
          "999",
          {
            id: 999,
            run_id: 789,
            name: "quality",
            status: "completed",
            conclusion: "failure",
            started_at: "2026-07-19T15:00:00Z",
            completed_at: "2026-07-19T15:01:00Z",
            ...testCase.job,
          },
        ],
      ])
    );
    const result = evaluateRequiredChecks(
      [...successfulChecks(), ...enriched[0].statusCheckRollup],
      HEAD_SHA
    );

    assert.equal(result.success, false, testCase.label);
    assert.deepEqual(
      result.failed.map(({ key }) => key),
      ["actionsProvenance"],
      testCase.label
    );
  }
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
  assert.match(report, /exact merge commit reaches READY as the `main` integration Preview/);
  assert.match(report, /Production changes only when `release` is deliberately advanced/);
  assert.match(report, /exact promoted SHA must reach READY in Production/);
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

test("preserves the Production release branch when main contains its tip", () => {
  const result = classifyBranch(
    {
      name: "release",
      protected: false,
      commit: { sha: "a".repeat(40) },
    },
    {
      ahead_by: 0,
      behind_by: 99,
      commits: [],
      merge_base_commit: {
        sha: "a".repeat(40),
        commit: { committer: { date: "2026-07-27T00:00:00Z" } },
      },
    },
    NOW
  );

  assert.equal(result.disposition, "keep: protected/persistent branch");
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
