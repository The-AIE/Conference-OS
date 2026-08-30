/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  CLAIM_RENEWAL_WINDOW_MS,
  collectLivePullRequestClaims,
  fetchOpenPullRequests,
  isExemptFromActiveWorkGate,
  latestClaimSignal,
  parsePullRequestMetadata,
  validateGitHubClaimGate,
} from "./check-active-work.mjs";

const NOW = new Date("2026-07-20T12:00:00Z");
const VALID_BODY = `
## Risk and overlap

- Active-work claim: issue-775-active-work-gate
- Isolation: dedicated worktree
`;

function pullRequest({
  number = 775,
  body = VALID_BODY,
  createdAt = "2026-07-20T10:00:00Z",
  updatedAt = "2026-07-20T11:30:00Z",
} = {}) {
  return {
    number,
    body,
    created_at: createdAt,
    updated_at: updatedAt,
    html_url: `https://github.com/mrhinkle/conference-os/pull/${number}`,
    user: { login: "some-human" },
  };
}

function validate(target, others = [], now = NOW) {
  return validateGitHubClaimGate({
    pullRequestNumber: target.number,
    openPullRequests: [target, ...others],
    now,
  });
}

test("a PR with a valid GitHub-native claim passes", () => {
  const result = validate(pullRequest());

  assert.equal(result.valid, true);
  assert.equal(result.claim?.slug, "issue-775-active-work-gate");
  assert.equal(result.claim?.pullRequestNumber, 775);
  assert.equal(result.isolation, "dedicated worktree");
});

test("collects current claims from gh camelCase pull request fields", () => {
  const claims = collectLivePullRequestClaims(
    [
      {
        number: 812,
        body: VALID_BODY.replace(
          "issue-775-active-work-gate",
          "issue-812-live-claim"
        ),
        createdAt: "2026-07-20T10:00:00Z",
        updatedAt: "2026-07-20T11:30:00Z",
        url: "https://github.com/mrhinkle/conference-os/pull/812",
      },
    ],
    NOW
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0].slug, "issue-812-live-claim");
  assert.equal(claims[0].pullRequestNumber, 812);
  assert.equal(claims[0].url, "https://github.com/mrhinkle/conference-os/pull/812");
});

test("a PR with no claim fails the quality gate", () => {
  const result = validate(
    pullRequest({
      body: `
## Risk and overlap

- Isolation: dedicated worktree
`,
    })
  );

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /exactly one "- Active-work claim:"/i);
});

test("a PR with no isolation attestation fails the quality gate", () => {
  const result = validate(
    pullRequest({
      body: `
## Risk and overlap

- Active-work claim: issue-1739-active-work-body-gate
`,
    })
  );

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /exactly one "- Isolation:"/i);
});

test("#1739: the CI active-work step is blocking", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8"
  );
  const step = workflow.match(
    /- name: Active-work isolation gate\n(?<body>[\s\S]*?)\n\s+- run: npm ci/
  )?.groups?.body;

  assert.ok(step, "CI must contain the active-work isolation step");
  assert.match(step, /run: node scripts\/check-active-work\.mjs/);
  assert.doesNotMatch(step, /continue-on-error\s*:\s*true/);
});

test("a stale GitHub-native claim is treated as absent and fails", () => {
  const result = validate(
    pullRequest({
      createdAt: "2026-07-18T11:59:00Z",
      updatedAt: "2026-07-19T11:59:00Z",
    })
  );

  assert.equal(result.valid, false);
  assert.equal(result.claim, null);
  assert.match(result.errors.join("\n"), /older than the 24-hour renewal window/i);
  assert.match(result.errors.join("\n"), /treated as absent/i);
});

test("a fresher PR update renews an older claim without a claim commit", () => {
  const target = pullRequest({
    createdAt: "2026-07-18T10:00:00Z",
    updatedAt: "2026-07-20T11:45:00Z",
  });
  const result = validate(target);

  assert.equal(result.valid, true);
  assert.equal(
    latestClaimSignal(target)?.toISOString(),
    "2026-07-20T11:45:00.000Z"
  );
});

test("the 24-hour boundary is live and one millisecond older is expired", () => {
  const boundary = new Date(NOW.getTime() - CLAIM_RENEWAL_WINDOW_MS);
  const atBoundary = validate(
    pullRequest({
      createdAt: boundary.toISOString(),
      updatedAt: boundary.toISOString(),
    })
  );
  assert.equal(atBoundary.valid, true);

  const expired = new Date(boundary.getTime() - 1);
  const older = validate(
    pullRequest({
      createdAt: expired.toISOString(),
      updatedAt: expired.toISOString(),
    })
  );
  assert.equal(older.valid, false);
  assert.match(older.errors.join("\n"), /renewal window/i);
});

test("duplicate live claim slugs across open PRs fail", () => {
  const target = pullRequest();
  const duplicate = pullRequest({ number: 776 });
  const result = validate(target, [duplicate]);

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /duplicated across open PRs #775, #776/i);
});

test("an expired duplicate claim is absent and does not block fresh work", () => {
  const target = pullRequest();
  const expiredDuplicate = pullRequest({
    number: 776,
    createdAt: "2026-07-18T10:00:00Z",
    updatedAt: "2026-07-19T11:59:00Z",
  });
  const result = validate(target, [expiredDuplicate]);

  assert.equal(result.valid, true);
});

test("the target PR must be visible in the open-PR API response", () => {
  const result = validateGitHubClaimGate({
    pullRequestNumber: 775,
    openPullRequests: [pullRequest({ number: 776 })],
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /not visible.*open pull request API/i);
});

test("metadata still requires exactly one claim and supported isolation", () => {
  const duplicate = parsePullRequestMetadata(`${VALID_BODY}${VALID_BODY}`);
  assert.match(duplicate.errors.join("\n"), /more than one.*Active-work claim/i);
  assert.match(duplicate.errors.join("\n"), /more than one.*Isolation/i);

  const placeholder = parsePullRequestMetadata(
    VALID_BODY.replace("issue-775-active-work-gate", "<exact-claim-slug>")
  );
  assert.match(placeholder.errors.join("\n"), /non-placeholder/i);

  const unsupported = parsePullRequestMetadata(
    VALID_BODY.replace("dedicated worktree", "yes, trust me")
  );
  assert.match(unsupported.errors.join("\n"), /Isolation must be exactly/i);
});

test("an isolated hosted checkout remains an accepted attestation", () => {
  const result = validate(
    pullRequest({
      body: VALID_BODY.replace(
        "dedicated worktree",
        "isolated hosted checkout"
      ),
    })
  );

  assert.equal(result.valid, true);
  assert.equal(result.isolation, "isolated hosted checkout");
});

test("fetchOpenPullRequests authenticates and paginates GitHub REST results", async () => {
  const requests = [];
  const firstPage = Array.from({ length: 100 }, (_, index) =>
    pullRequest({ number: index + 1 })
  );
  const secondPage = [pullRequest({ number: 101 })];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => (requests.length === 1 ? firstPage : secondPage),
    };
  };

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl,
  });

  assert.equal(result.length, 101);
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /state=open/);
  assert.match(requests[0].url, /per_page=100/);
  assert.match(requests[1].url, /page=2/);
  assert.equal(requests[0].options.headers.Authorization, "Bearer test-token");
});

test("fetchOpenPullRequests fails closed without an API token", async () => {
  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "",
      fetchImpl: async () => {
        throw new Error("must not fetch");
      },
    }),
    /GITHUB_TOKEN or GH_TOKEN is required/i
  );
});

test("dependabot remains exempt from the claim and isolation protocol", () => {
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "dependabot[bot]" } }),
    true
  );
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "some-human" } }),
    false
  );
  assert.equal(isExemptFromActiveWorkGate(undefined), false);
});
