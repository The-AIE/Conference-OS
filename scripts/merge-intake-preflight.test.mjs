/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import { checkOwnerIssueIntake, parseArguments } from "./merge-intake-preflight.mjs";

const owner = "maintainer";
const issue = (number, login = owner, pullRequest = false) => ({
  number, user: { login }, ...(pullRequest ? { pull_request: {} } : {}),
});
const check = (options) => checkOwnerIssueIntake({
  ownerLogin: owner, getIssue: async (number) => issue(number), ...options,
});

test("allows the genuine owner issue before a branch is claimed", async () => {
  assert.equal((await check({ issueNumber: 965 })).eligibleForOwnerIssueGate, true);
});
test("rejects a PR without an issue, including a private ticket alias", async () => {
  for (const prBody of ["", "Refs COSS-21", "Issue #965"]) {
    assert.equal((await check({ prBody })).eligibleForOwnerIssueGate, false);
  }
});
test("accepts Refs for partial work, and deduplicates matching references", async () => {
  const result = await check({ prBody: "Refs #964\nFixes #964" });
  assert.equal(result.eligibleForOwnerIssueGate, true);
  assert.deepEqual(result.issueNumbers, [964]);
});
test("does not accept a cross-repo reference", async () => {
  assert.equal((await check({ prBody: "Refs other/repo#964" })).eligibleForOwnerIssueGate, false);
});
test("does not mistake a PR or outsider issue for owner authorization", async () => {
  for (const getIssue of [
    async (number) => issue(number, "other-agent"),
    async (number) => issue(number, owner, true),
  ]) {
    assert.equal((await check({ issueNumber: 963, getIssue })).eligibleForOwnerIssueGate, false);
  }
});
test("fails closed on an unreadable issue even if another is genuine", async () => {
  const getIssue = async (number) => {
    if (number === 999) throw new Error("unavailable");
    return issue(number);
  };
  assert.equal((await check({ prBody: "Refs #964 and Refs #999", getIssue })).eligibleForOwnerIssueGate, false);
});
test("fails closed on mismatched issue identity and missing owner configuration", async () => {
  assert.equal((await check({ issueNumber: 964, getIssue: async () => issue(965) })).eligibleForOwnerIssueGate, false);
  assert.equal((await check({ issueNumber: 964, ownerLogin: null })).eligibleForOwnerIssueGate, false);
});
test("does not claim merge approval when the issue gate passes", async () => {
  const result = await check({ prBody: "Refs #964" });
  assert.match(result.reason, /other merge checks still required/);
  assert.equal("merge" in result, false);
});


test("requires exactly one valid positive issue or PR number", () => {
  for (const argv of [[], ["--issue", "0"], ["--issue", "0", "--pr", "12"],
    ["--issue", "12", "--pr", "13"], ["--pr", "12", "--pr", "13"],
    ["--issue", "9007199254740992"], ["--pr", "12", "--repo", "bad"]]) {
    assert.throws(() => parseArguments(argv));
  }
  assert.equal(parseArguments(["--issue", "941"]).issueNumber, 941);
  assert.equal(parseArguments(["--pr", "958"]).prNumber, 958);
});
