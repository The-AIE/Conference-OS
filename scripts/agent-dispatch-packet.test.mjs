/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { buildPacketForIssue } from "./agent-dispatch-packet.mjs";
import { EXECUTION_MILESTONE_TITLES } from "./agent-harness-lib.mjs";

const NOW = new Date("2026-08-02T20:00:00Z");

function claimedPr(number, slug) {
  return {
    number,
    title: `Work lane ${number}`,
    body: `- Active-work claim: ${slug}\n- Isolation: dedicated worktree`,
    headRefName: `feat/lane-${number}`,
    createdAt: "2026-08-02T18:00:00Z",
    updatedAt: "2026-08-02T19:30:00Z",
    url: `https://github.com/mrhinkle/conference-os/pull/${number}`,
  };
}

test("dispatch packet uses live open-PR-body claims for collision and cap warnings", () => {
  const result = buildPacketForIssue(
    999,
    {},
    {
      now: NOW,
      fetchIssue: () => ({
        number: 999,
        title: "Build the next lane",
        state: "OPEN",
        body: "Acceptance criteria",
        labels: [],
        milestone: { title: EXECUTION_MILESTONE_TITLES.M2 },
        url: "https://github.com/mrhinkle/conference-os/issues/999",
      }),
      fetchOpenPrs: () => [
        claimedPr(1201, "issue-999-existing"),
        claimedPr(1202, "another-live-lane"),
        claimedPr(1203, "third-live-lane"),
      ],
    }
  );

  assert.equal(result.ready, true);
  assert.match(result.markdown, /may already claim #999/i);
  assert.match(result.markdown, /soft cap 3/i);
  assert.doesNotMatch(result.markdown, /docs\/active-work\.md on `main`/);
});
