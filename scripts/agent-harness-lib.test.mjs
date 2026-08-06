/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyMilestoneTitle,
  estimateIssueSize,
  evaluatePreflight,
  filterIssuesForFleet,
  buildDispatchPacket,
  isTierCIssue,
  isLaterIssue,
  EXECUTION_MILESTONE_TITLES,
} from "./agent-harness-lib.mjs";

const issue = (overrides = {}) => ({
  number: 100,
  title: "Example",
  state: "OPEN",
  body: "",
  labels: [],
  milestone: null,
  ...overrides,
});

test("classifyMilestoneTitle maps M0–M3 titles and prefixes", () => {
  assert.equal(classifyMilestoneTitle(EXECUTION_MILESTONE_TITLES.M0), "M0");
  assert.equal(classifyMilestoneTitle("M1 — Ticketing path"), "M1");
  assert.equal(classifyMilestoneTitle("M2"), "M2");
  assert.equal(classifyMilestoneTitle("M3 — Later / nice-to-have"), "M3");
  assert.equal(classifyMilestoneTitle("Launch foundation"), "M0");
  assert.equal(classifyMilestoneTitle("Milestone 2 — Venus"), null);
});

test("estimateIssueSize prefers size:* labels and EPIC titles", () => {
  assert.equal(
    estimateIssueSize(issue({ labels: [{ name: "size:S" }] })),
    "S"
  );
  assert.equal(
    estimateIssueSize(issue({ title: "Build X (EPIC)" })),
    "L"
  );
  assert.equal(
    estimateIssueSize(issue({ title: "Fix header overlap", labels: [{ name: "bug" }] })),
    "S"
  );
  assert.equal(estimateIssueSize(issue({ title: "Ordinary feature" })), "M");
});

test("isTierCIssue flags owner-gate-tierc and ticketing integration", () => {
  assert.equal(
    isTierCIssue(
      issue({
        title: "Something",
        labels: [{ name: "owner-gate-tierc" }],
      })
    ),
    true
  );
  assert.equal(
    isTierCIssue(
      issue({
        title: "Ticket Tailor webhook ingest (Tier C)",
        labels: [{ name: "integration" }],
      })
    ),
    true
  );
  assert.equal(
    isTierCIssue(issue({ title: "Add FAQ page", labels: [{ name: "ux" }] })),
    false
  );
});

test("isLaterIssue uses later label or M3 milestone", () => {
  assert.equal(
    isLaterIssue(issue({ labels: [{ name: "later" }] })),
    true
  );
  assert.equal(
    isLaterIssue(
      issue({ milestone: { title: EXECUTION_MILESTONE_TITLES.M3 } })
    ),
    true
  );
  assert.equal(
    isLaterIssue(
      issue({ milestone: { title: EXECUTION_MILESTONE_TITLES.M0 } })
    ),
    false
  );
});

test("filterIssuesForFleet defaults to active fleet without M3", () => {
  const issues = [
    issue({
      number: 1,
      milestone: { title: EXECUTION_MILESTONE_TITLES.M0 },
    }),
    issue({
      number: 2,
      milestone: { title: EXECUTION_MILESTONE_TITLES.M3 },
    }),
    issue({
      number: 3,
      labels: [{ name: "status-report" }],
    }),
    issue({ number: 4, milestone: null }),
  ];
  const active = filterIssuesForFleet(issues);
  assert.deepEqual(
    active.map((i) => i.number).sort((a, b) => a - b),
    [1, 4]
  );

  const m0 = filterIssuesForFleet(issues, { milestone: "M0" });
  assert.deepEqual(
    m0.map((i) => i.number),
    [1]
  );

  const all = filterIssuesForFleet(issues, { milestone: "all" });
  assert.equal(all.length, 4);
});

test("evaluatePreflight blocks later and agent-claimed", () => {
  const later = evaluatePreflight(
    issue({
      number: 67,
      labels: [{ name: "later" }],
      milestone: { title: EXECUTION_MILESTONE_TITLES.M3 },
    })
  );
  assert.equal(later.ok, false);
  assert.ok(later.blockers.some((b) => /parked|M3/i.test(b)));

  const claimed = evaluatePreflight(
    issue({
      number: 10,
      labels: [{ name: "agent-claimed" }],
      milestone: { title: EXECUTION_MILESTONE_TITLES.M0 },
    })
  );
  assert.equal(claimed.ok, false);
  assert.ok(claimed.blockers.some((b) => /agent-claimed/.test(b)));
});

test("evaluatePreflight blocks open PRs targeting the issue", () => {
  const result = evaluatePreflight(
    issue({
      number: 641,
      milestone: { title: EXECUTION_MILESTONE_TITLES.M0 },
    }),
    {
      openPrs: [
        {
          number: 900,
          title: "fix e2e crawl #641",
          body: "",
          headRefName: "feat/issue-641",
        },
      ],
    }
  );
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((b) => /Open PR/.test(b)));
});

test("evaluatePreflight passes a clean M0 issue", () => {
  const result = evaluatePreflight(
    issue({
      number: 662,
      title: "Add a public FAQ page",
      milestone: { title: EXECUTION_MILESTONE_TITLES.M2 },
      labels: [{ name: "enhancement" }, { name: "ux" }],
    }),
    { openPrs: [], claims: [] }
  );
  assert.equal(result.ok, true);
  assert.equal(result.meta.size, "S");
  assert.equal(result.meta.milestoneKey, "M2");
});

test("buildDispatchPacket includes contract and return format", () => {
  const iss = issue({
    number: 662,
    title: "Add a public FAQ page",
    body: "Ship a FAQ under About.",
    milestone: { title: EXECUTION_MILESTONE_TITLES.M2 },
    labels: [{ name: "ux" }],
  });
  const pre = evaluatePreflight(iss, { openPrs: [], claims: [] });
  const md = buildDispatchPacket(iss, pre);
  assert.match(md, /Dispatch packet — #662/);
  assert.match(md, /PASS\|FAIL/);
  assert.match(md, /Ship a FAQ/);
  assert.match(md, /One issue → one worktree/);
  assert.match(md, /Active-work claim:/);
  assert.match(md, /npm run typecheck:ci/);
  assert.doesNotMatch(md, /Claim scope in `docs\/active-work\.md`/);
  assert.doesNotMatch(md, /npx tsc --noEmit/);
});
