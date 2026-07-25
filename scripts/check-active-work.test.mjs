/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  CLAIM_RENEWAL_WINDOW_MS,
  isExemptFromActiveWorkGate,
  parseActiveWorkTable,
  parsePullRequestMetadata,
  validateActiveWorkGate,
} from "./check-active-work.mjs";

const NOW = new Date("2026-07-20T12:00:00Z");
const VALID_BODY = `
## Risk and overlap

- Active-work claim: issue-104-active-work-gate
- Isolation: dedicated worktree
`;

function activeWork(rows) {
  return `
# Active work claims

| Claimed at (UTC) | Slug | Scope (files/feature) | Session |
|---|---|---|---|
${rows.join("\n")}
`;
}

const VALID_ROW =
  "| 2026-07-20T00:30Z | issue-104-active-work-gate | #104 CI gate and docs | session:codex-subagent |";

test("accepts the bootstrap PR's exact claim and dedicated worktree attestation", () => {
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([VALID_ROW]),
    now: NOW,
  });

  assert.equal(result.valid, true);
  assert.equal(result.claim?.slug, "issue-104-active-work-gate");
  assert.equal(result.isolation, "dedicated worktree");
});

test("accepts an isolated hosted checkout attestation", () => {
  const result = validateActiveWorkGate({
    body: VALID_BODY.replace("dedicated worktree", "isolated hosted checkout"),
    activeWorkMarkdown: activeWork([VALID_ROW]),
    now: NOW,
  });

  assert.equal(result.valid, true);
  assert.equal(result.isolation, "isolated hosted checkout");
});

test("requires exactly one claim field and one isolation field", () => {
  const missing = parsePullRequestMetadata("## Empty PR body");
  assert.equal(missing.errors.length, 2);

  const duplicate = parsePullRequestMetadata(`${VALID_BODY}${VALID_BODY}`);
  assert.match(duplicate.errors.join("\n"), /more than one.*Active-work claim/i);
  assert.match(duplicate.errors.join("\n"), /more than one.*Isolation/i);
});

test("rejects placeholder and non-exact claim values", () => {
  const placeholder = validateActiveWorkGate({
    body: VALID_BODY.replace(
      "issue-104-active-work-gate",
      "<exact-claim-slug>"
    ),
    activeWorkMarkdown: activeWork([VALID_ROW]),
    now: NOW,
  });
  assert.equal(placeholder.valid, false);
  assert.match(placeholder.errors.join("\n"), /non-placeholder/i);

  const prose = parsePullRequestMetadata(
    VALID_BODY.replace(
      "issue-104-active-work-gate",
      "issue-104-active-work-gate (current)"
    )
  );
  assert.match(prose.errors.join("\n"), /exact non-placeholder/i);
});

test("rejects a missing matching claim row", () => {
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([
      "| 2026-07-20T01:00Z | another-claim | another scope | session:other |",
    ]),
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /does not match a row/i);
});

test("rejects duplicate claim slugs", () => {
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([VALID_ROW, VALID_ROW]),
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /appears 2 times/i);
  assert.match(result.errors.join("\n"), /match exactly one row/i);
});

test("rejects malformed table rows and placeholder cells", () => {
  const malformed = parseActiveWorkTable(
    activeWork([
      "| 2026-07-20T00:30Z | only-three-cells | session:codex |",
      "| not-a-date | <claim-slug> | <scope> | none |",
    ])
  );

  assert.equal(malformed.errors.length, 2);
  assert.match(malformed.errors.join("\n"), /exactly four/i);
  assert.match(malformed.errors.join("\n"), /timestamp must use/i);
  assert.match(malformed.errors.join("\n"), /non-placeholder/i);
});

test("parses claim rows separated by blank lines, not just the first block", () => {
  const rowA =
    "| 2026-07-20T00:10Z | issue-first-block | first block scope | session:codex |";
  const rowB =
    "| 2026-07-20T00:20Z | issue-second-block | second block scope | session:codex |";
  const rowC =
    "| 2026-07-20T00:30Z | issue-third-block | third block scope | session:codex |";

  const markdown = [
    "# Active work claims",
    "",
    "| Claimed at (UTC) | Slug | Scope (files/feature) | Session |",
    "|---|---|---|---|",
    rowA,
    "",
    rowB,
    "",
    "",
    rowC,
    "",
  ].join("\n");

  const result = parseActiveWorkTable(markdown);

  assert.equal(result.errors.length, 0);
  assert.deepEqual(
    result.claims.map((claim) => claim.slug),
    ["issue-first-block", "issue-second-block", "issue-third-block"]
  );
});

test("rejects an invalid calendar timestamp", () => {
  const result = parseActiveWorkTable(
    activeWork([
      "| 2026-02-30T12:00Z | issue-invalid-date | scope | session:codex |",
    ])
  );

  assert.match(result.errors.join("\n"), /real UTC/i);
});

test("rejects unsupported isolation prose instead of pretending to verify it", () => {
  const result = validateActiveWorkGate({
    body: VALID_BODY.replace("dedicated worktree", "yes, trust me"),
    activeWorkMarkdown: activeWork([VALID_ROW]),
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /Isolation must be exactly/i);
});

test("rejects future-dated claims", () => {
  const futureRow = VALID_ROW.replace("2026-07-20T00:30Z", "2026-07-20T12:01Z");
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([futureRow]),
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /future-dated/i);
});

test("an unrelated stale claim does not block a PR whose own claim is fresh", () => {
  // Regression for the coupling that blocked PR #647: the gate reads
  // docs/active-work.md from the PR's branch, so a forgotten release
  // elsewhere aged past 24h and failed every PR carrying that row.
  const staleOtherRow =
    "| 2026-07-18T00:30Z | issue-999-someone-else | unrelated abandoned work | session:other |";
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([staleOtherRow, VALID_ROW]),
    now: NOW,
  });

  assert.equal(
    result.valid,
    true,
    `expected valid, got errors: ${result.errors.join("; ")}`
  );
  assert.equal(result.claim?.slug, "issue-104-active-work-gate");
});

test("still rejects when the PR's OWN claim is the stale one", () => {
  const staleOwnRow = VALID_ROW.replace("2026-07-20T00:30Z", "2026-07-18T00:30Z");
  const result = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([staleOwnRow]),
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /renewal window/i);
});

test("accepts a claim at the renewal boundary and rejects an older claim", () => {
  const boundary = new Date(NOW.getTime() - CLAIM_RENEWAL_WINDOW_MS);
  const boundaryTimestamp = `${boundary.toISOString().slice(0, 16)}Z`;
  const atBoundary = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([
      VALID_ROW.replace("2026-07-20T00:30Z", boundaryTimestamp),
    ]),
    now: NOW,
  });
  assert.equal(atBoundary.valid, true);

  const stale = validateActiveWorkGate({
    body: VALID_BODY,
    activeWorkMarkdown: activeWork([
      VALID_ROW.replace("2026-07-20T00:30Z", "2026-07-19T11:59Z"),
    ]),
    now: NOW,
  });
  assert.equal(stale.valid, false);
  assert.match(stale.errors.join("\n"), /older than the 24-hour renewal window/i);
});

test("rejects a malformed canonical table header", () => {
  const result = parseActiveWorkTable("| Claimed at | Slug | Scope | Session |\n|---|---|---|---|");
  assert.match(result.errors.join("\n"), /missing its canonical/i);
});

test("exempts dependabot[bot] PRs from the active-work claim/isolation protocol", () => {
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "dependabot[bot]" } }),
    true
  );
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "some-human" } }),
    false
  );
  assert.equal(isExemptFromActiveWorkGate({}), false);
  assert.equal(isExemptFromActiveWorkGate(undefined), false);
});
