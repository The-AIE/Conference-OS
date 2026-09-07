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
  UNSCHEDULED_MILESTONE_KEY,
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
  assert.equal(classifyMilestoneTitle(EXECUTION_MILESTONE_TITLES.M1), "M1");
  assert.equal(classifyMilestoneTitle("M1 — Luma path"), "M1");
  // Legacy in-repo title is not the live closed title; prefix aliasing still maps it.
  assert.equal(classifyMilestoneTitle("M1 — Ticketing path"), "M1");
  assert.equal(classifyMilestoneTitle("M2"), "M2");
  assert.equal(classifyMilestoneTitle("M3 — Later / nice-to-have"), "M3");
  // Substring "launch foundation" is no longer a match — exact titles only.
  assert.equal(
    classifyMilestoneTitle("Launch foundation"),
    UNSCHEDULED_MILESTONE_KEY
  );
  // Not the live "Venus (2.0)" title; unrecognized → UNSCHEDULED (was null).
  assert.equal(
    classifyMilestoneTitle("Milestone 2 — Venus"),
    UNSCHEDULED_MILESTONE_KEY
  );
});

test("classifyMilestoneTitle maps current exact titles and rejects unknowns", () => {
  assert.equal(classifyMilestoneTitle("ATA Launch"), "ATA_LAUNCH");
  assert.equal(
    classifyMilestoneTitle("ATA Launch — 2026-09-15 (duplicate, superseded by #'15')"),
    "ATA_LAUNCH"
  );
  assert.equal(classifyMilestoneTitle("1.0 — General Release"), "GENERAL_RELEASE");
  assert.equal(
    classifyMilestoneTitle("1.1 — Configurable Homepage"),
    "HOMEPAGE_1_1"
  );
  assert.equal(classifyMilestoneTitle("Venus (2.0)"), "VENUS");
  assert.equal(classifyMilestoneTitle("Earth (3.0)"), "EARTH");
  assert.equal(classifyMilestoneTitle("Open Source Release"), "OPEN_SOURCE");
  assert.equal(
    classifyMilestoneTitle("Mercury (shipped 2026-08)"),
    "MERCURY_SHIPPED"
  );
  assert.equal(classifyMilestoneTitle(null), null);
  assert.equal(classifyMilestoneTitle(""), null);
  assert.equal(classifyMilestoneTitle("   "), null);
  assert.equal(
    classifyMilestoneTitle("not-a-real-milestone-9qzx"),
    UNSCHEDULED_MILESTONE_KEY
  );
  assert.equal(classifyMilestoneTitle("ata launch"), UNSCHEDULED_MILESTONE_KEY);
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

test("filterIssuesForFleet keeps ATA Launch active and excludes unrecognized titles", () => {
  const unknown = issue({
    number: 19081,
    milestone: { title: "not-a-real-milestone-9qzx" },
  });
  const ata = issue({
    number: 19082,
    milestone: { title: "ATA Launch" },
  });
  const numbers = (rows) => rows.map((row) => row.number).sort((a, b) => a - b);

  assert.deepEqual(numbers(filterIssuesForFleet([unknown, ata])), [19082]);
  assert.deepEqual(
    numbers(filterIssuesForFleet([unknown, ata], { includeLater: true })),
    [19081, 19082]
  );
});

test("evaluatePreflight blocks unrecognized milestones and still passes ATA Launch", () => {
  const unknown = evaluatePreflight(
    issue({
      number: 19081,
      milestone: { title: "not-a-real-milestone-9qzx" },
    }),
    { openPrs: [], claims: [] }
  );
  assert.equal(unknown.ok, false);
  assert.ok(
    unknown.blockers.includes(
      'Issue #19081 has an unrecognized milestone ("not-a-real-milestone-9qzx") — needs triage before dispatch.'
    )
  );
  assert.equal(unknown.meta.milestoneKey, UNSCHEDULED_MILESTONE_KEY);

  const ata = evaluatePreflight(
    issue({
      number: 19082,
      milestone: { title: "ATA Launch" },
    }),
    { openPrs: [], claims: [] }
  );
  assert.equal(ata.ok, true);
  assert.equal(ata.blockers.length, 0);
  assert.equal(ata.meta.milestoneKey, "ATA_LAUNCH");
});

test("filterIssuesForFleet preserves current-era later-label parking", () => {
  const issues = [
    issue({ number: 11, milestone: { title: "Venus (2.0)" } }),
    issue({
      number: 12,
      milestone: { title: "Venus (2.0)" },
      labels: [{ name: "later" }],
    }),
    issue({ number: 13, milestone: { title: "Earth (3.0)" } }),
    issue({
      number: 14,
      milestone: { title: "Earth (3.0)" },
      labels: [{ name: "later" }],
    }),
    issue({
      number: 15,
      milestone: { title: "Open Source Release" },
      labels: [{ name: "later" }],
    }),
    issue({ number: 16, milestone: { title: "1.1 — Configurable Homepage" } }),
    issue({ number: 17, milestone: { title: "1.0 — General Release" } }),
    issue({ number: 18, milestone: { title: "Mercury (shipped 2026-08)" } }),
    issue({ number: 19, milestone: null }),
  ];
  const active = filterIssuesForFleet(issues);
  assert.deepEqual(
    active.map((row) => row.number).sort((a, b) => a - b),
    [11, 13, 16, 17, 19]
  );
});

test("evaluatePreflight still warns (not blocks) on a missing milestone", () => {
  const result = evaluatePreflight(issue({ number: 20, milestone: null }), {
    openPrs: [],
    claims: [],
  });
  assert.equal(result.ok, true);
  assert.equal(result.meta.milestoneKey, null);
  assert.ok(
    result.warnings.some((warning) => /no M0–M3 milestone/.test(warning))
  );
  assert.equal(result.blockers.length, 0);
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
