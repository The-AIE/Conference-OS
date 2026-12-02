/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MIRROR_LABEL,
  findMirrorIssue,
  withoutMirrorIssue,
  parseStatusArgs,
  countByMilestone,
  main,
  render,
} from "./generate-status.mjs";

import {
  EXECUTION_MILESTONE_TITLES,
  LAUNCH_MILESTONE_TITLE_PATTERN_ENV,
} from "./agent-harness-lib.mjs";

const savedLaunchPattern = process.env[LAUNCH_MILESTONE_TITLE_PATTERN_ENV];
delete process.env[LAUNCH_MILESTONE_TITLE_PATTERN_ENV];
process.on("exit", () => {
  if (savedLaunchPattern === undefined) {
    delete process.env[LAUNCH_MILESTONE_TITLE_PATTERN_ENV];
  } else {
    process.env[LAUNCH_MILESTONE_TITLE_PATTERN_ENV] = savedLaunchPattern;
  }
});

const labeled = (number) => ({
  number,
  labels: [{ name: MIRROR_LABEL }],
});

test("importing the module does not execute the generator", () => {
  // The direct-execution guard is what makes this file testable at all: without
  // it, importing would shell out to `gh` and fail in any offline runner.
  assert.equal(typeof findMirrorIssue, "function");
});

test("--summary prints without a destination and appends when one exists", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "generate-status-publish-"));
  const summaryPath = join(fixtureDir, "summary.md");
  const stdout = [];
  let published;
  const originalWrite = process.stdout.write;
  const originalSummary = process.env.GITHUB_STEP_SUMMARY;
  const ghRunner = (args) => {
    if (args[0] === "label" && args[1] === "create") return "";
    if ((args[0] === "issue" || args[0] === "pr") && args[1] === "list") return "[]";
    if (args[0] === "issue" && args[1] === "create") {
      const bodyPath = args[args.indexOf("--body-file") + 1];
      published = { args, body: readFileSync(bodyPath, "utf8") };
      return "https://example.invalid/issues/1\n";
    }
    throw new Error(`unexpected gh invocation: ${args.join(" ")}`);
  };

  try {
    process.stdout.write = (chunk) => { stdout.push(String(chunk)); return true; };
    delete process.env.GITHUB_STEP_SUMMARY;
    main(["--summary"], { ghRunner });
    assert.match(stdout.join(""), /# ConferenceOS status/);

    process.env.GITHUB_STEP_SUMMARY = summaryPath;
    main(["--summary", "--publish"], { ghRunner });
    const summary = readFileSync(summaryPath, "utf8");
    assert.match(summary, /# ConferenceOS status/);
    assert.equal(published.body, summary);
    assert.deepEqual(published.args.slice(0, 2), ["issue", "create"]);
    assert.ok(published.args.includes("--body-file"));
  } finally {
    process.stdout.write = originalWrite;
    if (originalSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = originalSummary;
    rmSync(fixtureDir, { recursive: true, force: true });
  }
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

test("parseStatusArgs accepts milestone filters", () => {
  assert.deepEqual(parseStatusArgs([]), {
    milestone: null,
    includeLater: false,
    publish: false,
    summary: false,
  });
  assert.equal(parseStatusArgs(["--milestone", "m0"]).milestone, "M0");
  assert.equal(parseStatusArgs(["--milestone", "launch"]).milestone, "LAUNCH");
  assert.throws(() => parseStatusArgs(["--milestone", "ATA_LAUNCH"]), /M0/);
  assert.equal(
    parseStatusArgs(["--milestone", "HOMEPAGE_1_1"]).milestone,
    "HOMEPAGE_1_1"
  );
  assert.equal(parseStatusArgs(["--milestone", "venus"]).milestone, "VENUS");
  assert.equal(parseStatusArgs(["--milestone", "unscheduled"]).milestone, "UNSCHEDULED");
  assert.equal(parseStatusArgs(["--include-later"]).includeLater, true);
  assert.equal(parseStatusArgs(["--publish"]).publish, true);
  assert.throws(() => parseStatusArgs(["--write"]), /Unknown argument: --write/);
  assert.throws(() => parseStatusArgs(["--milestone", "nope"]), /M0/);
  assert.throws(() => parseStatusArgs(["--bogus"]), /Unknown/);
});

test("countByMilestone tallies execution milestones", () => {
  const counts = countByMilestone([
    { milestone: { title: EXECUTION_MILESTONE_TITLES.M0 } },
    { milestone: { title: EXECUTION_MILESTONE_TITLES.M0 } },
    { milestone: { title: EXECUTION_MILESTONE_TITLES.M3 } },
    { milestone: null },
    { milestone: { title: "Launch" } },
    { milestone: { title: "ATA Launch" } },
    { milestone: { title: "Venus (2.0)" } },
    { milestone: { title: "not-a-real-milestone-9qzx" } },
    { milestone: { title: "Mercury (shipped 2026-08)" } },
  ]);
  assert.equal(counts.M0, 2);
  assert.equal(counts.M3, 1);
  assert.equal(counts.unassigned, 1);
  assert.equal(counts.M1, 0);
  assert.equal(counts.LAUNCH, 1);
  assert.equal(counts.VENUS, 1);
  assert.equal(counts.MERCURY_SHIPPED, 1);
  assert.equal(counts.unscheduled, 2);
  assert.equal(counts.GENERAL_RELEASE, 0);
  assert.equal(counts.HOMEPAGE_1_1, 0);
  assert.equal(counts.EARTH, 0);
  assert.equal(counts.OPEN_SOURCE, 0);
});

test("renders live claims from open PR bodies", () => {
  const output = render({
    issues: [],
    allIssues: [],
    prs: [],
    merged: [],
    claims: [
      {
        slug: "issue-812-live-claim",
        pullRequestNumber: 812,
        signal: new Date("2026-08-02T20:00:00Z"),
        url: "https://github.com/The-AIE/Conference-OS/pull/812",
      },
    ],
    filterNote: null,
  });
  assert.match(output, /In-flight claims \(open PR bodies\)/);
  assert.match(output, /issue-812-live-claim/);
  assert.match(output, /pull\/812/);
  assert.doesNotMatch(output, /In-flight claims \(docs\/active-work\.md\)/);
});

test("renders legacy milestone routing wording that points to its definitions", () => {
  const output = render({
    issues: [],
    allIssues: [],
    prs: [],
    merged: [],
    claims: [],
    filterNote: null,
  });

  assert.match(
    output,
    /Read `docs\/MILESTONES\.md` — legacy M0–M3 routing aliases and current release milestones\./
  );
  assert.match(output, /## Legacy execution filters \(M0–M3\)/);
});
