/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  providerCapabilitiesCover,
  evaluateOwnerAttestationPrerequisites,
  evaluateReviewEvidence,
  priorReviewedHeads,
  requireExpectedHead,
  implementerVendorsFromCommits,
  implementerVendorsFromCompare,
  PULL_REQUEST_COMMIT_LIMIT,
} from "./pr-review-evidence.mjs";

const HEAD_SHA = "a".repeat(40);
const STALE_SHA = "b".repeat(40);
const TIER_C = {
  risk: "tier-c",
  schema: false,
  tierC: true,
  majorBump: false,
  ownerGated: true,
};
const DELEGATED_TIER_C = {
  ...TIER_C,
  tierCSensitive: false,
  delegated: true,
};
const ROUTINE = {
  risk: "routine",
  schema: false,
  tierC: false,
  majorBump: false,
  ownerGated: false,
};
const MAJOR_BUMP = {
  risk: "major-bump",
  schema: false,
  tierC: false,
  majorBump: true,
  ownerGated: true,
};
const OWNER_REQUIRED = {
  ...MAJOR_BUMP,
  ownerRequired: true,
};
const NEON_REHEARSAL_JOB_NAMES = [
  "Neon COW provision",
  "Neon COW apply",
  "Neon COW rehearse",
  "Neon COW verify",
  "Neon COW cleanup",
];
const TRUST_CONFIG_PATH = new URL(
  "../.github/review-evidence-trust.json",
  import.meta.url
);
const TRUST_CONFIG = {
  trustedCheckProviders: [
    {
      appId: 42,
      appSlug: "trusted-reviewer",
      checkName: "Trusted Agent Review",
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
  trustedCommentProviders: [
    {
      appId: 84,
      appSlug: "trusted-comment-reviewer",
      actor: "review-bot[bot]",
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
  trustedReviewProviders: [
    {
      appId: 811515,
      appSlug: "devin-ai-integration",
      actor: "devin-ai-integration[bot]",
      requireDistinctImplementer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
};

// Mechanism fixture: the pre-#1202 shape, with Devin as a satisfaction-capable
// COMMENT provider. Production config no longer allows this — Codex's round-2
// finding on #1202 was exactly that a Devin structured pass comment greened
// the gate through this channel — so the production-config tests assert the
// opposite. These mechanism tests (self-review rejection, separation,
// carried-head handling) still need SOME comment provider configured with
// requireDistinctImplementer semantics, so they run against this fixture.
const DEVIN_COMMENT_MECHANISM_CONFIG = {
  trustedCheckProviders: [],
  trustedReviewProviders: [
    {
      actor: "coderabbitai[bot]",
      requireDistinctImplementer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
  trustedCommentProviders: [
    {
      appId: 1144995,
      appSlug: "chatgpt-codex-connector",
      actor: "mrhinkle",
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
    {
      appId: 811515,
      appSlug: "devin-ai-integration",
      actor: "devin-ai-integration[bot]",
      requireDistinctImplementer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
};

function providerCheck(overrides = {}) {
  return {
    id: 100,
    name: "Trusted Agent Review",
    head_sha: HEAD_SHA,
    status: "completed",
    conclusion: "success",
    app: { id: 42, slug: "trusted-reviewer" },
    ...overrides,
  };
}

function prerequisiteCheck(name, overrides = {}) {
  return {
    id: 1,
    name,
    head_sha: HEAD_SHA,
    status: "completed",
    conclusion: "success",
    app: { id: 15368, slug: "github-actions" },
    ...overrides,
  };
}

function greenOwnerPrerequisiteChecks({ schema = false } = {}) {
  return [
    prerequisiteCheck("quality", { id: 10 }),
    prerequisiteCheck("build-e2e-required", { id: 11 }),
    prerequisiteCheck("DCO", { id: 12 }),
    ...(schema
      ? NEON_REHEARSAL_JOB_NAMES.map((name, index) =>
          prerequisiteCheck(`Neon schema rehearsal / ${name}`, {
            id: 13 + index,
          })
        )
      : []),
  ];
}

function evidenceComment({
  id = 200,
  marker = "review-evidence:v1",
  headSha = HEAD_SHA,
  actor = "review-bot[bot]",
  association = "NONE",
  app = { id: 84, slug: "trusted-comment-reviewer" },
  result = "pass",
  override = null,
} = {}) {
  const overrideLine = override ? `override: ${override}\n` : "";
  return {
    id,
    user: { login: actor },
    author_association: association,
    performed_via_github_app: app,
    body: `<!-- ${marker}\nhead-sha: ${headSha}\nresult: ${result}\n${overrideLine}-->`,
  };
}

function devinEvidenceComment(overrides = {}) {
  return evidenceComment({
    actor: "devin-ai-integration[bot]",
    app: { id: 811515, slug: "devin-ai-integration" },
    ...overrides,
  });
}

function devinReview(overrides = {}) {
  return {
    id: 300,
    user: { login: "devin-ai-integration[bot]", type: "Bot" },
    performed_via_github_app: {
      id: 811515,
      slug: "devin-ai-integration",
    },
    commit_id: HEAD_SHA,
    state: "APPROVED",
    ...overrides,
  };
}

// Bodies copied from the real pull_request_review_comment payloads on PR #1053.
const DEVIN_BLOCKING_COMMENT_BODY = `<!-- devin-review-comment {"id":"BUG_pr-review-job-real_0001","file_path":"vitest.config.ts","start_line":32,"end_line":32,"side":"RIGHT"} -->

🔴 **Test command now picks up browser tests and script tests it cannot run, breaking the whole test run**

The unit-test runner is told to pick up every file named like a test anywhere in the project.`;

test("rejects trusted evidence tied to a stale SHA", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    checks: [providerCheck({ head_sha: STALE_SHA })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.match(result.reason, /current head SHA/);
});

test("rejects Tier-C work when exact-head evidence is missing", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("major dependency bump is delegated risk and stays pending when evidence is missing (2026-10-05)", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: MAJOR_BUMP,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "pending");
  assert.match(result.reason, /delegated risk/);
  assert.doesNotMatch(result.reason, /authorized by Mark only/);
});

test("schema and control/secrets surfaces are delegated risk when evidence is missing", () => {
  for (const classification of [
    { risk: "schema", schema: true, tierC: false, majorBump: false, ownerGated: true },
    { ...TIER_C, tierCSensitive: true },
  ]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification,
      ownerLogin: "owner",
      trustConfig: TRUST_CONFIG,
    });
    assert.equal(result.pass, false, classification.risk);
    assert.match(result.reason, /delegated risk/, classification.risk);
    assert.match(result.reason, /owner is not required/, classification.risk);
  }
});

test("rejects an untrusted actor even when its body claims PASS", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [evidenceComment({ actor: "attacker" })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
});

test("accepts fresh exact-head evidence from a configured check provider", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-check");
  assert.equal(result.separation, "unenforced");
});

test("accepts fresh exact-head evidence from a configured comment provider", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    comments: [evidenceComment()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
  assert.equal(result.separation, "unenforced");
});

test("trusted-provider PASS satisfies former owner-required risk when its capabilities cover it", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: OWNER_REQUIRED,
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.status, "success");
  assert.equal(result.evidenceType, "trusted-check");
});

test("does not let an older provider PASS mask a newer failure", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    checks: [
      providerCheck({
        id: 100,
        completed_at: "2026-07-26T16:00:00Z",
      }),
      providerCheck({
        id: 101,
        conclusion: "failure",
        completed_at: "2026-07-26T17:00:00Z",
      }),
    ],
    comments: [
      evidenceComment({
        result: "pass",
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
});

test("accepts an explicit owner attestation tied to the current SHA", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "owner-attestation");
});

test("accepts an owner attestation with MEMBER association (org-owned repo)", () => {
  // GitHub reports "MEMBER" for any individual account on an org-owned repo,
  // never "OWNER" — even for an actual Organization Owner. This repo moved
  // from a personal account to The-AIE org on 2026-08-11, which would
  // otherwise make owner-attestation permanently unsatisfiable.
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "MEMBER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "owner-attestation");
});

test("rejects an owner-login-matching comment with an untrusted association", () => {
  // The login match alone is not sufficient — a CONTRIBUTOR/COLLABORATOR/NONE
  // association on a comment claiming to be from the owner login must still
  // be rejected. Guards against widening the association allowlist further
  // than OWNER/MEMBER.
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "CONTRIBUTOR",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.notEqual(result.evidenceType, "owner-attestation");
});

test("surfaces the observed association when an owner-login comment is rejected", () => {
  // 2026-08-11 incident: a comment that looked correct in every way we could
  // see from outside (right login, right head SHA, right marker) still kept
  // failing, and the check's own output gave no clue why — diagnosing it took
  // several rounds of manual log-spelunking. This is the fix: the reason
  // string now names the actual observed association so the next occurrence
  // of this shape is self-diagnosing from the check output alone.
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "CONTRIBUTOR",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.evidenceType, "none");
  assert.match(result.reason, /author_association was "CONTRIBUTOR"/);
});

test("does not report a near-miss when the accepted association was used", () => {
  // No comments at all, or only comments that already passed, must not
  // spuriously claim a near-miss.
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.evidenceType, "none");
  assert.doesNotMatch(result.reason, /author_association/);
});

test("a newer explicit owner rejection supersedes an older owner PASS", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      {
        ...evidenceComment({
          marker: "owner-review-attestation:v1",
          actor: "owner",
          association: "OWNER",
          app: null,
          result: "pass",
        }),
        id: 200,
        created_at: "2026-07-26T16:00:00Z",
      },
      {
        ...evidenceComment({
          marker: "owner-review-attestation:v1",
          actor: "owner",
          association: "OWNER",
          app: null,
          result: "fail",
        }),
        id: 201,
        created_at: "2026-07-26T17:00:00Z",
      },
    ],
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-rejection");
});

test("an owner PASS does not override a current trusted-provider failure", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    checks: [providerCheck({ conclusion: "failure" })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("a pending provider rerun does not negate explicit owner approval", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    checks: [
      providerCheck({
        status: "in_progress",
        conclusion: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "owner-attestation");
});

test("requires authenticated evidence regardless of same-platform metadata", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
});

test("rejects routine work when authenticated exact-head evidence is missing", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.required, true);
  assert.equal(result.evidenceType, "none");
  assert.match(result.reason, /current head SHA/);
});

test("accepts routine work only with authenticated exact-head evidence", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.required, true);
  assert.equal(result.evidenceType, "trusted-check");
});

test("accepts the configured connector's observed actor and GitHub App identity", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  // Devin is deliberately absent here: a trustedCommentProviders entry can
  // GREEN the gate, and Devin is reject-only (#1202, Codex round-2 finding).
  assert.deepEqual(trustConfig.trustedCommentProviders, [
    {
      appId: 1144995,
      appSlug: "chatgpt-codex-connector",
      actor: "mrhinkle",
      vendor: "codex",
      independentReviewer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
    {
      appId: 1236702,
      appSlug: "claude",
      actor: "mrhinkle",
      vendor: "claude",
      independentReviewer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
    {
      appId: 5189740,
      appSlug: "aie-independent-review",
      actor: "aie-independent-review[bot]",
      requireDistinctImplementer: true,
      independentReviewer: true,
      capabilities: ["routine", "tier-c-delegated", "schema"],
    },
  ]);

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      evidenceComment({
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    implementerVendors: ["claude"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("routes schema and delegated Tier-C authorization to Devin's trusted provider", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  const devin = trustConfig.trustedCommentProviders.find(
    (provider) => provider.appSlug === "devin-ai-integration"
  );

  assert.deepEqual(devin?.capabilities, [
    "routine",
    "schema",
    "tier-c-delegated",
  ]);
  assert.equal(devin?.requireDistinctImplementer, true);
});

// Production trust JSON shape — these assertions load the real config so a
// fixture that still puts Devin in trustedReviewProviders cannot hide a
// fail-open regression where Devin is only a commenter and findings no longer
// reject (PR #1202 / rejectOnlyReviewProviders).
test("production trust config: CodeRabbit satisfies reviews; Devin is reject-only", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

  assert.ok(
    (trustConfig.trustedReviewProviders ?? []).some(
      (provider) => normalizeActor(provider.actor) === "coderabbitai[bot]"
    ),
    "coderabbitai[bot] must remain in trustedReviewProviders"
  );
  assert.equal(
    (trustConfig.trustedReviewProviders ?? []).some(
      (provider) =>
        provider.appSlug === "devin-ai-integration" ||
        normalizeActor(provider.actor) === "devin-ai-integration[bot]"
    ),
    false,
    "devin must not be a review-provider satisfier"
  );
  const rejectOnly = (trustConfig.rejectOnlyReviewProviders ?? []).find(
    (provider) => provider.appSlug === "devin-ai-integration"
  );
  assert.ok(rejectOnly, "devin must be listed in rejectOnlyReviewProviders");
  assert.equal(rejectOnly.actor, "devin-ai-integration[bot]");
  assert.equal(rejectOnly.appId, 811515);
  assert.equal(rejectOnly.requireDistinctImplementer, true);
  // Codex round-2 finding on #1202: a trustedCommentProviders entry can GREEN
  // the gate via a structured review-evidence:v1 pass comment. Devin must not
  // appear in ANY satisfaction-capable list — reject-only is its only channel.
  assert.equal(
    (trustConfig.trustedCommentProviders ?? []).some(
      (provider) =>
        provider.appSlug === "devin-ai-integration" ||
        normalizeActor(provider.actor) === "devin-ai-integration[bot]"
    ),
    false,
    "devin must not be a comment-provider satisfier"
  );
});

function normalizeActor(actor) {
  return typeof actor === "string" ? actor.trim().toLowerCase() : "";
}

const REJECT_ONLY_DEVIN_CONFIG = {
  trustedCheckProviders: [],
  trustedReviewProviders: [
    {
      actor: "coderabbitai[bot]",
      requireDistinctImplementer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
  rejectOnlyReviewProviders: [
    {
      appId: 811515,
      appSlug: "devin-ai-integration",
      actor: "devin-ai-integration[bot]",
      requireDistinctImplementer: true,
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
  trustedCommentProviders: [
    {
      appId: 84,
      appSlug: "trusted-comment-reviewer",
      actor: "review-bot[bot]",
      capabilities: ["routine", "schema", "tier-c-delegated"],
    },
  ],
};

test("reject-only provider exact-head inline finding still rejects", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    // A full review-provider approval would otherwise satisfy; the regression
    // is that a reject-only finding must still veto that pass.
    reviews: [
      {
        id: 400,
        user: { login: "coderabbitai[bot]", type: "Bot" },
        commit_id: HEAD_SHA,
        state: "APPROVED",
      },
    ],
    reviewComments: [
      {
        id: 401,
        user: { login: "devin-ai-integration[bot]" },
        performed_via_github_app: {
          id: 811515,
          slug: "devin-ai-integration",
        },
        commit_id: HEAD_SHA,
        body: DEVIN_BLOCKING_COMMENT_BODY,
      },
    ],
    ownerLogin: "mrhinkle",
    trustConfig: REJECT_ONLY_DEVIN_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
  assert.match(result.reason, /trusted provider rejected evidence/);
});

test("reject-only provider approval does not satisfy the gate", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    reviews: [devinReview({ state: "APPROVED" })],
    ownerLogin: "mrhinkle",
    trustConfig: REJECT_ONLY_DEVIN_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
  assert.equal(result.status, "pending");
});

test("production config: a Devin structured pass comment does NOT satisfy the gate", async () => {
  // Codex round-2 finding on #1202: with Devin still in trustedCommentProviders,
  // an authenticated review-evidence:v1 pass produced trusted-comment success —
  // fail-open through the comment channel. Devin is reject-only everywhere now.
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment()],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
  assert.equal(result.status, "pending");
});

test("production config: a Devin exact-head inline finding still rejects past a CodeRabbit approval", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    reviews: [
      {
        id: 700,
        user: { login: "coderabbitai[bot]", type: "Bot" },
        commit_id: HEAD_SHA,
        state: "APPROVED",
      },
    ],
    reviewComments: [
      {
        id: 701,
        user: { login: "devin-ai-integration[bot]" },
        performed_via_github_app: {
          id: 811515,
          slug: "devin-ai-integration",
        },
        commit_id: HEAD_SHA,
        body: DEVIN_BLOCKING_COMMENT_BODY,
      },
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("production config: a CodeRabbit exact-head approval satisfies the gate", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    reviews: [
      {
        id: 702,
        user: { login: "coderabbitai[bot]", type: "Bot" },
        commit_id: HEAD_SHA,
        state: "APPROVED",
      },
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, true);
});

test("accepts an authenticated Devin review at the exact current head", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviews: [devinReview()],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "devin-review");
  assert.equal(result.reviewedHead, undefined);
  assert.equal(result.separation, "distinct");
});

test("maps an authenticated Devin blocking finding to failure", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviewComments: [
      {
        id: 301,
        user: { login: "devin-ai-integration[bot]" },
        performed_via_github_app: {
          id: 811515,
          slug: "devin-ai-integration",
        },
        commit_id: HEAD_SHA,
        body: DEVIN_BLOCKING_COMMENT_BODY.replace("🔴 **", "Finding **"),
      },
    ],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
  assert.match(result.reason, /trusted provider rejected evidence/);
});

test("an authenticated inline finding overrides an approved Devin summary", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviews: [devinReview({ state: "APPROVED" })],
    reviewComments: [
      {
        id: 302,
        user: { login: "devin-ai-integration[bot]" },
        performed_via_github_app: {
          id: 811515,
          slug: "devin-ai-integration",
        },
        commit_id: HEAD_SHA,
        body: "<!-- devin-review-comment {\"id\":\"BUG_real_0002\"} -->\n\nFinding without emoji formatting",
      },
    ],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("accepts a real Devin-shaped review without App metadata on the review path", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviews: [
      devinReview({
        performed_via_github_app: null,
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "devin-review");
});

test("rejects a look-alike review with the Devin login but non-Bot user type", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviews: [
      devinReview({
        user: { login: "devin-ai-integration[bot]", type: "User" },
        performed_via_github_app: null,
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("does not carry an earlier-head Devin review into a gated merge", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    reviews: [
      devinReview({
        commit_id: STALE_SHA,
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [STALE_SHA],
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("rejects Devin evidence on a pull request Devin authored", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [devinEvidenceComment()],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "devin-ai-integration[bot]",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
  assert.match(result.reason, /cannot review its own work/);
});

test("rejects Devin evidence on a head commit Devin authored", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment()],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["devin-ai-integration[bot]"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
});

test("fails closed when a separation-bound provider's implementer is unresolvable", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment()],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: null,
    headCommitActors: [],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
  assert.match(result.reason, /independence from the implementer/);
});

test("a Devin self-review never suppresses independent connector evidence", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      devinEvidenceComment(),
      evidenceComment({
        id: 202,
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "devin-ai-integration[bot]",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("a Devin self-review FAIL never suppresses independent connector evidence", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  // Positive control (Codex round-4 vacuity finding): prove the Devin FAIL is
  // actually parsed and bites on its own — otherwise the assertion below
  // cannot distinguish "correctly outvoted" from "never seen at all".
  const withoutConnector = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ result: "fail" })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "devin-ai-integration[bot]",
    headCommitActors: ["devin-ai-integration[bot]"],
  });
  assert.equal(withoutConnector.pass, false);
  // pass:false alone is ambiguous — an absent comment also fails (pending/
  // none). The self-review evidenceType proves the FAIL was recognized.
  assert.equal(
    withoutConnector.evidenceType,
    "provider-self-review-rejected"
  );

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      devinEvidenceComment({ result: "fail" }),
      evidenceComment({
        id: 202,
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "devin-ai-integration[bot]",
    headCommitActors: ["devin-ai-integration[bot]"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("a Devin self-review FAIL is rejected as self-review when no independent evidence exists", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ result: "fail" })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "devin-ai-integration[bot]",
    headCommitActors: ["devin-ai-integration[bot]"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
  assert.match(result.reason, /cannot review its own work/);
});

test("the connector keeps passing on owner-account work another vendor wrote", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      evidenceComment({
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
    implementerVendors: ["claude"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("rejects a Devin-shaped comment posted outside the Devin GitHub App", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  // Positive control (Codex round-4 vacuity finding): the same comment WITH
  // authentic App metadata is accepted under this fixture, so the rejection
  // below is attributable to the missing App identity, not to the comment
  // channel being closed entirely.
  const authenticated = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment()],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });
  assert.equal(authenticated.pass, true);
  assert.equal(authenticated.evidenceType, "trusted-comment");

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ app: null })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("a current-head FAIL from either trusted provider is a stop", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;

  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      evidenceComment({
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
      devinEvidenceComment({ id: 201, result: "fail" }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("requires a full 40-character current head SHA", () => {
  const result = evaluateReviewEvidence({
    headSha: "abc1234",
    classification: TIER_C,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.match(result.reason, /40-character/);
});

test("refuses to evaluate a head that changed after status invalidation", () => {
  assert.equal(requireExpectedHead(HEAD_SHA, HEAD_SHA), HEAD_SHA);
  assert.throws(
    () => requireExpectedHead(STALE_SHA, HEAD_SHA),
    /head changed after status invalidation/
  );
  assert.throws(
    () => requireExpectedHead(HEAD_SHA, "abc1234"),
    /resolved review head is not a full 40-character SHA/
  );
});

test("#1743: routine owner attestations require green exact-head quality, build-e2e-required, and DCO", () => {
  const result = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    checks: greenOwnerPrerequisiteChecks(),
  });
  assert.equal(result.pass, true);
});

test("#1743: missing, pending, failed, skipped, stale, and spoofed prerequisites fail closed", async (t) => {
  const green = greenOwnerPrerequisiteChecks();
  const replace = (name, replacement) =>
    green.map((check) => (check.name === name ? { ...check, ...replacement } : check));
  const cases = [
    ["missing", green.filter((check) => check.name !== "quality"), /quality=missing/],
    ["pending", replace("quality", { status: "in_progress", conclusion: null }), /quality=in_progress/],
    ["failed", replace("quality", { conclusion: "failure" }), /quality=failure/],
    ["skipped", replace("build-e2e-required", { conclusion: "skipped" }), /build-e2e-required=skipped/],
    ["stale", replace("DCO", { head_sha: STALE_SHA }), /DCO=missing/],
    ["spoofed", replace("quality", { app: { id: 999, slug: "look-alike" } }), /quality=missing/],
  ];

  for (const [name, checks, reason] of cases) {
    await t.test(name, () => {
      const result = evaluateOwnerAttestationPrerequisites({
        headSha: HEAD_SHA,
        classification: ROUTINE,
        checks,
      });
      assert.equal(result.pass, false);
      assert.equal(result.status, "failure");
      assert.match(result.reason, reason);
    });
  }
});

test("#1743: schema-classified owner attestations additionally require a successful Neon rehearsal", () => {
  const classification = {
    ...TIER_C,
    schema: true,
    schemaFiles: ["prisma/schema.prisma"],
  };
  const missing = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification,
    checks: greenOwnerPrerequisiteChecks(),
  });
  const skipped = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification,
    checks: greenOwnerPrerequisiteChecks({ schema: true }).map((check) =>
      check.name.endsWith("Neon COW rehearse")
        ? { ...check, conclusion: "skipped" }
        : check
    ),
  });
  const green = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification,
    checks: greenOwnerPrerequisiteChecks({ schema: true }),
  });
  assert.match(missing.reason, /Neon schema rehearsal=missing/);
  assert.match(skipped.reason, /Neon schema rehearsal \/ Neon COW rehearse=skipped/);
  assert.equal(green.pass, true);
});

test("#1743: a schema gate label without schema paths does not require an impossible skipped rehearsal", () => {
  const result = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification: { ...TIER_C, schema: true, schemaFiles: [] },
    checks: greenOwnerPrerequisiteChecks(),
  });
  assert.equal(result.pass, true);
});

test("#1743: the Neon prerequisite fixture is bound to the reusable workflow job names", async () => {
  const [caller, callee, reviewerWorkflow] = await Promise.all([
    readFile(new URL("../.github/workflows/neon-schema-rehearsal.yml", import.meta.url), "utf8"),
    readFile(new URL("../.github/workflows/neon-rehearsal-cow.yml", import.meta.url), "utf8"),
    readFile(new URL("../.github/workflows/pr-review-evidence.yml", import.meta.url), "utf8"),
  ]);
  assert.match(
    caller,
    /neon-schema-rehearsal:\s*\n\s+name: Neon schema rehearsal[\s\S]*?\n\s+uses:/
  );
  for (const name of NEON_REHEARSAL_JOB_NAMES) {
    assert.match(callee, new RegExp(`\\n\\s+name: ${name.replaceAll(" ", "\\s+")}`));
  }
  assert.match(reviewerWorkflow, /permissions:\s*\n(?:\s+[^\n]+\n)*?\s+checks:\s*read\s*$/m);
});

test("#1743: prefixed Neon subjobs supersede a bare skipped caller check", () => {
  const result = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification: {
      ...TIER_C,
      schema: true,
      schemaFiles: ["prisma/schema.prisma"],
    },
    checks: [
      ...greenOwnerPrerequisiteChecks({ schema: true }),
      prerequisiteCheck("Neon schema rehearsal", {
        id: 99,
        conclusion: "skipped",
      }),
    ],
  });
  assert.equal(result.pass, true);
});

test("#1743: the newest authenticated exact-head check run is authoritative", () => {
  const base = greenOwnerPrerequisiteChecks().filter(
    (check) => check.name !== "quality"
  );
  const recovered = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    checks: [
      ...base,
      prerequisiteCheck("quality", { id: 20, conclusion: "failure" }),
      prerequisiteCheck("quality", { id: 21 }),
    ],
  });
  const regressed = evaluateOwnerAttestationPrerequisites({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    checks: [
      ...base,
      prerequisiteCheck("quality", { id: 30 }),
      prerequisiteCheck("quality", { id: 31, status: "in_progress", conclusion: null }),
    ],
  });
  assert.equal(recovered.pass, true);
  assert.match(regressed.reason, /quality=in_progress/);
});

test("#1743: an early owner PASS cannot satisfy review-evidence", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["cos-agent-lanes[bot]"],
    ownerAttestationPrerequisites: {
      pass: false,
      reason: "quality=missing",
    },
  });
  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-prerequisites-not-green");
});

test("#1743: an early owner PASS does not veto an independent provider PASS on routine work", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    checks: [providerCheck()],
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["cos-agent-lanes[bot]"],
    ownerAttestationPrerequisites: { pass: false, reason: "quality=missing" },
  });
  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-check");
});

// #925 regression coverage: an owner-attestation comment can no longer be
// satisfied by a comment posted from the same GitHub account that
// authored/committed the attested head commit — this is exactly the shape
// of the two confirmed real incidents (#922, #927): a comment matching
// `owner-review-attestation:v1`, posted by the same shared owner-credential
// account that pushed the attested commit, immediately claiming a PASS.

test("#925: rejects an owner attestation when the same account authored/committed the attested head (the #922/#927 forgery shape)", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["owner"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-self-push-rejected");
  assert.match(result.reason, /account GitHub also attributes/);
});

test("#925: same-actor rejection is case-insensitive on the account login", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "Owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["OWNER"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-self-push-rejected");
});

test("#925: there is no override — appending arbitrary extra text to try to escape rejection either breaks the required structured-comment format (falls through to the generic missing-evidence path) or is still rejected; it can never produce a PASS (a prose marker would be exactly as forgeable, by the same shared credential, as the pass/fail result itself)", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
        override: "manual-owner-push",
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["owner"],
  });

  // The extra "override:" line is not part of the documented block format,
  // so this comment does not even parse as a valid owner attestation
  // (evidenceType "none") — a structural rejection, not the same-actor
  // rejection path, but the outcome that matters is identical: never pass.
  assert.equal(result.pass, false);
});

test("#925: bot-identity lane pushes plus a distinct owner attestation still pass (the proven, standing recipe)", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["cos-agent-lanes[bot]"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "owner-attestation");
});

test("#925: a same-actor rejection does not block an independent trusted-provider PASS for the same head", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["owner"],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-check");
});

test("#925: with no other evidence, a same-actor rejection fails closed with a specific reason (not the generic 'missing evidence' message)", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["owner"],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-self-push-rejected");
  assert.doesNotMatch(result.reason, /^missing trusted-provider evidence/);
});

test("#925: a caller that omits headCommitActors entirely (the default, null) keeps every pre-existing call site's prior behavior unchanged", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "owner-attestation");
});

test("#925: an explicitly empty headCommitActors (GitHub could not resolve the head commit's author/committer to any account) fails closed rather than passing as 'confirmed distinct'", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: [],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "owner-self-push-rejected");
  assert.match(result.reason, /could not resolve/);
});

test("#925: an explicitly empty headCommitActors still lets an independent trusted-provider PASS satisfy the gate", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
      }),
    ],
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: [],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-check");
});

test("absent evidence reports pending, not a failure", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "pending");
  assert.equal(result.required, true);
  assert.match(result.reason, /awaiting/);
});

test("a substantive rejection still reports a failure, not pending", async () => {
  const repoTrustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  for (const scenario of [
    {
      name: "trusted rejection",
      input: { comments: [evidenceComment({ result: "fail" })] },
    },
    {
      name: "owner rejection",
      input: {
        comments: [
          evidenceComment({
            marker: "owner-review-attestation:v1",
            actor: "owner",
            association: "OWNER",
            app: null,
            result: "fail",
          }),
        ],
      },
    },
    {
      name: "provider self-review",
      input: {
        comments: [devinEvidenceComment()],
        ownerLogin: "mrhinkle",
        trustConfig: repoTrustConfig,
        pullRequestAuthor: "devin-ai-integration[bot]",
        headCommitActors: ["devin-ai-integration[bot]"],
      },
    },
    {
      name: "unusable head",
      input: { headSha: "not-a-sha" },
    },
  ]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification: TIER_C,
      ownerLogin: "owner",
      trustConfig: TRUST_CONFIG,
      ...scenario.input,
    });

    assert.equal(result.pass, false, scenario.name);
    assert.equal(result.status, "failure", scenario.name);
  }
});

test("a passing result reports success", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.status, "success");
});

test("trusted evidence carries forward to a proven-equivalent head", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [evidenceComment({ headSha: STALE_SHA })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [STALE_SHA],
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment-carried");
  assert.equal(result.carriedFrom, STALE_SHA);
  assert.match(result.reason, /reviewed content is unchanged/);
});

test("a carried-forward rejection is still a rejection", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [evidenceComment({ headSha: STALE_SHA, result: "fail" })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [STALE_SHA],
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "failure");
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("a carried PASS cannot override the same provider's current-head FAIL", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        id: 201,
        headSha: STALE_SHA,
        result: "pass",
        updated_at: "2026-07-26T18:00:00Z",
      }),
      evidenceComment({
        id: 202,
        result: "fail",
        updated_at: "2026-07-26T17:00:00Z",
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [STALE_SHA],
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "failure");
  assert.equal(result.evidenceType, "trusted-rejection");
  assert.match(result.reason, /rejected evidence for/);
});

test("a carried check PASS cannot override the same provider's current-head check FAIL", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    checks: [
      providerCheck({
        head_sha: STALE_SHA,
        id: 100,
        completed_at: "2026-07-26T18:00:00Z",
      }),
      providerCheck({
        head_sha: HEAD_SHA,
        id: 101,
        conclusion: "failure",
        completed_at: "2026-07-26T17:00:00Z",
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [STALE_SHA],
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "failure");
  assert.equal(result.evidenceType, "trusted-rejection");
});

test("an empty reviewed-head actor list is treated as unresolved", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ headSha: STALE_SHA })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    equivalentHeads: [STALE_SHA],
    equivalentHeadActors: { [STALE_SHA]: [] },
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
  assert.match(result.reason, /did not resolve to any account/);
});

test("evidence for an unproven head is never carried forward", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [evidenceComment({ headSha: STALE_SHA })],
    checks: [providerCheck({ head_sha: STALE_SHA })],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    equivalentHeads: [],
  });

  assert.equal(result.pass, false);
  assert.equal(result.status, "pending");
  assert.equal(result.evidenceType, "none");
});

test("a malformed equivalent head cannot smuggle in stale evidence", () => {
  for (const equivalentHeads of [["not-a-sha"], [STALE_SHA.slice(0, 39)], [""]]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification: TIER_C,
      comments: [evidenceComment({ headSha: STALE_SHA })],
      ownerLogin: "owner",
      trustConfig: TRUST_CONFIG,
      equivalentHeads,
    });

    assert.equal(result.pass, false);
  }
});

test("carried evidence is judged against the head it actually reviewed", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  // Devin implemented and reviewed STALE_SHA, then a different identity rebased
  // it into HEAD_SHA. Devin looks distinct from the *current* implementer, so
  // only the reviewed head's authorship exposes the self-review.
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ headSha: STALE_SHA })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    equivalentHeads: [STALE_SHA],
    equivalentHeadActors: { [STALE_SHA]: ["devin-ai-integration[bot]"] },
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
});

test("carried evidence needs the reviewed head's authorship resolved", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ headSha: STALE_SHA })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    equivalentHeads: [STALE_SHA],
    equivalentHeadActors: {},
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "provider-self-review-rejected");
  assert.match(result.reason, /did not resolve to any account/);
});

test("carried evidence from a genuinely distinct provider still passes", async () => {
  const trustConfig = DEVIN_COMMENT_MECHANISM_CONFIG;
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [devinEvidenceComment({ headSha: STALE_SHA })],
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "cos-agent-lanes[bot]",
    headCommitActors: ["cos-agent-lanes[bot]"],
    equivalentHeads: [STALE_SHA],
    equivalentHeadActors: { [STALE_SHA]: ["cos-agent-lanes[bot]"] },
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment-carried");
});

test("an owner attestation is never carried across heads", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [
      evidenceComment({
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
        headSha: STALE_SHA,
      }),
    ],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
    headCommitActors: ["cos-agent-lanes[bot]"],
    equivalentHeads: [STALE_SHA],
  });

  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("carryover candidates come only from identities the gate would honor", () => {
  const candidates = priorReviewedHeads({
    comments: [
      evidenceComment({ id: 1, headSha: STALE_SHA }),
      evidenceComment({ id: 2, headSha: "c".repeat(40), actor: "attacker" }),
      evidenceComment({
        id: 3,
        marker: "owner-review-attestation:v1",
        actor: "owner",
        association: "OWNER",
        app: null,
        headSha: "d".repeat(40),
      }),
      evidenceComment({ id: 4, headSha: HEAD_SHA }),
    ],
    checks: [providerCheck({ head_sha: "e".repeat(40) })],
    headSha: HEAD_SHA,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.deepEqual(candidates.sort(), [
    "d".repeat(40),
    "e".repeat(40),
    STALE_SHA,
  ].sort());
});

test("an unrelated check run cannot spend a carryover candidate slot", () => {
  const candidates = priorReviewedHeads({
    comments: [],
    checks: [
      { name: "quality", head_sha: "c".repeat(40), app: { id: 15368, slug: "github-actions" } },
      { ...providerCheck({ head_sha: "d".repeat(40) }), app: { id: 999, slug: "impostor" } },
      { ...providerCheck({ head_sha: "e".repeat(40) }), name: "some other check" },
      providerCheck({ head_sha: STALE_SHA }),
    ],
    headSha: HEAD_SHA,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.deepEqual(candidates, [STALE_SHA]);
});

test("carryover candidates are bounded", () => {
  const candidates = priorReviewedHeads({
    comments: Array.from({ length: 12 }, (_unused, index) =>
      evidenceComment({
        id: 300 + index,
        headSha: index.toString(16).padStart(40, "0"),
      })
    ),
    headSha: HEAD_SHA,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(candidates.length, 5);
});

// #2139: the independent reviewer App (Mac Mini, two-vendor review) is a
// routine-only, separation-bound trusted comment provider.
function independentReviewComment(overrides = {}) {
  return evidenceComment({
    actor: "aie-independent-review[bot]",
    app: { id: 5189740, slug: "aie-independent-review" },
    ...overrides,
  });
}

test("#2139 independent reviewer App evidence satisfies a routine head", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [independentReviewComment()],
    ownerLogin: "mrhinkle",
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["aie-agent-lanes-grok[bot]"],
    trustConfig,
  });
  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
  assert.deepEqual(result.capabilities, ["routine", "tier-c-delegated", "schema"]);
});

test("#2139 independent reviewer App fail result rejects the head", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [independentReviewComment({ result: "fail" })],
    ownerLogin: "mrhinkle",
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["aie-agent-lanes-grok[bot]"],
    trustConfig,
  });
  assert.equal(result.pass, false);
  assert.equal(result.status, "failure");
});

test("#2139 independent reviewer App evidence clears former owner-required risk", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: OWNER_REQUIRED,
    comments: [independentReviewComment()],
    ownerLogin: "mrhinkle",
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["aie-agent-lanes-grok[bot]"],
    trustConfig,
  });
  assert.equal(result.pass, true);
  assert.equal(result.authorizedBy, "provider");
});

test("#2139 independent reviewer App cannot review a head it authored", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [independentReviewComment()],
    ownerLogin: "mrhinkle",
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["aie-independent-review[bot]"],
    trustConfig,
  });
  assert.equal(result.pass, false);
});

test("#2139 a look-alike comment without the App's identity is not evidence", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  for (const comment of [
    independentReviewComment({ app: null }),
    independentReviewComment({ app: { id: 5189740, slug: "other-app" } }),
    independentReviewComment({ actor: "aie-independent-review" }),
    independentReviewComment({ app: { id: 1, slug: "aie-independent-review" } }),
  ]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification: ROUTINE,
      comments: [comment],
      ownerLogin: "mrhinkle",
      pullRequestAuthor: "mrhinkle",
      headCommitActors: ["aie-agent-lanes-grok[bot]"],
      trustConfig,
    });
    assert.equal(result.pass, false);
  }
});

test("#2139 stale-head App evidence is not recognized as evidence for this head", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [independentReviewComment({ headSha: STALE_SHA })],
    ownerLogin: "mrhinkle",
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["aie-agent-lanes-grok[bot]"],
    equivalentHeads: [],
    trustConfig,
  });
  assert.equal(result.pass, false);
  assert.equal(result.evidenceType, "none");
});

test("Current policy: independent reviewer App clears delegated Tier-C, major bumps, schema and sensitive heads", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const SCHEMA = { risk: "schema", schema: true, tierC: false, majorBump: false, ownerGated: true };
  for (const classification of [DELEGATED_TIER_C, MAJOR_BUMP, SCHEMA, { ...TIER_C, tierCSensitive: true }]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification,
      comments: [independentReviewComment()],
      ownerLogin: "mrhinkle",
      pullRequestAuthor: "mrhinkle",
      headCommitActors: ["aie-agent-lanes-grok[bot]"],
      trustConfig,
    });
    assert.equal(result.pass, true, classification.risk);
    assert.equal(result.authorizedBy, "provider", classification.risk);
  }
});

test("#2139 a routine-only provider cannot green a schema or delegated Tier-C head", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  for (const provider of trustConfig.trustedCommentProviders) {
    if (provider.appSlug === "aie-independent-review") provider.capabilities = ["routine"];
  }
  const SCHEMA = { risk: "schema", schema: true, tierC: false, majorBump: false, ownerGated: true };
  for (const classification of [SCHEMA, DELEGATED_TIER_C, MAJOR_BUMP]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification,
      comments: [independentReviewComment()],
      ownerLogin: "mrhinkle",
      pullRequestAuthor: "mrhinkle",
      headCommitActors: ["aie-agent-lanes-grok[bot]"],
      trustConfig,
    });
    assert.equal(result.pass, false, classification.risk);
    assert.notEqual(result.status, "success", classification.risk);
  }
});

test("#2139 a provider whose capabilities cover the risk still passes it", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: DELEGATED_TIER_C,
    comments: [
      evidenceComment({
        actor: "mrhinkle",
        association: "OWNER",
        app: { id: 1144995, slug: "chatgpt-codex-connector" },
      }),
    ],
    ownerLogin: "mrhinkle",
    trustConfig,
    implementerVendors: ["claude"],
  });
  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("#2139 providerCapabilitiesCover maps classifications to required capabilities", () => {
  const routineOnly = { capabilities: ["routine"] };
  const all = { capabilities: ["routine", "schema", "tier-c-delegated"] };
  assert.equal(providerCapabilitiesCover(routineOnly, ROUTINE), true);
  assert.equal(providerCapabilitiesCover(routineOnly, { ...ROUTINE, schema: true }), false);
  assert.equal(providerCapabilitiesCover(routineOnly, DELEGATED_TIER_C), false);
  assert.equal(providerCapabilitiesCover(routineOnly, { risk: "unknown" }), false);
  assert.equal(providerCapabilitiesCover(all, DELEGATED_TIER_C), true);
  assert.equal(providerCapabilitiesCover({}, DELEGATED_TIER_C), true);
  assert.equal(providerCapabilitiesCover({ capabilities: "routine" }, ROUTINE), false);
});

// Two-agent review lane: Claude and Codex both comment as the owner through
// their own GitHub Apps, so independence is by vendor, not by account.
const CODEX_APP = { id: 1144995, slug: "chatgpt-codex-connector" };
const CLAUDE_APP = { id: 1236702, slug: "claude" };
const agentReview = (app, overrides = {}) =>
  evidenceComment({ actor: "mrhinkle", association: "OWNER", app, ...overrides });
const commit = (message, extra = {}) => ({
  sha: "c".repeat(40),
  parents: [{ sha: "p".repeat(40) }],
  commit: { message },
  ...extra,
});

for (const [name, app, vendors, expected, reason] of [
  ["Codex reviews Claude's work", CODEX_APP, ["claude"], true, null],
  ["Claude reviews Codex's work", CLAUDE_APP, ["codex"], true, null],
  ["Codex reviews its own work", CODEX_APP, ["codex"], false, /own work|cannot be trusted|distinct/i],
  ["Claude reviews its own work", CLAUDE_APP, ["claude"], false, /own work|cannot be trusted|distinct/i],
  ["Codex reviews work both vendors wrote", CODEX_APP, ["claude", "codex"], false, /./],
  ["Claude reviews work both vendors wrote", CLAUDE_APP, ["claude", "codex"], false, /./],
  ["a commit names no vendor", CODEX_APP, null, false, /./],
  ["no vendor was resolved", CLAUDE_APP, [], false, /./],
]) {
  test(`two-agent lane: ${name}`, async () => {
    const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
    for (const classification of [ROUTINE, DELEGATED_TIER_C]) {
      const result = evaluateReviewEvidence({
        headSha: HEAD_SHA,
        classification,
        comments: [agentReview(app)],
        ownerLogin: "mrhinkle",
        trustConfig,
        pullRequestAuthor: "mrhinkle",
        headCommitActors: ["claude"],
        implementerVendors: vendors,
      });
      assert.equal(result.pass, expected, result.reason);
      if (expected) {
        assert.equal(result.evidenceType, "trusted-comment");
        assert.equal(result.separation, "distinct");
      } else {
        assert.match(result.reason, reason);
      }
    }
  });
}

test("two-agent lane: the caller omitting vendors never passes a vendor-bound reviewer", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  for (const app of [CODEX_APP, CLAUDE_APP]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification: ROUTINE,
      comments: [agentReview(app)],
      ownerLogin: "mrhinkle",
      trustConfig,
    });
    assert.equal(result.pass, false);
  }
});

test("two-agent lane: the other vendor's FAIL blocks, and a self FAIL or PASS is ignored", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const args = {
    headSha: HEAD_SHA,
    classification: ROUTINE,
    ownerLogin: "mrhinkle",
    trustConfig,
    implementerVendors: ["claude"],
  };
  const rejected = evaluateReviewEvidence({
    ...args,
    comments: [agentReview(CODEX_APP, { result: "fail" }), agentReview(CLAUDE_APP, { id: 201 })],
  });
  assert.equal(rejected.pass, false);
  assert.equal(rejected.status, "failure");

  const selfFailIgnored = evaluateReviewEvidence({
    ...args,
    comments: [agentReview(CODEX_APP), agentReview(CLAUDE_APP, { id: 201, result: "fail" })],
  });
  assert.equal(selfFailIgnored.pass, true, selfFailIgnored.reason);
});

test("two-agent lane: a comment from the wrong App cannot borrow a vendor", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  for (const app of [null, { id: 1, slug: "claude" }, { id: 1236702, slug: "other" }]) {
    const result = evaluateReviewEvidence({
      headSha: HEAD_SHA,
      classification: ROUTINE,
      comments: [agentReview(app)],
      ownerLogin: "mrhinkle",
      trustConfig,
      implementerVendors: ["codex"],
    });
    assert.equal(result.pass, false);
  }
});

test("implementerVendorsFromCommits reads every commit and fails closed", () => {
  const claude = commit("feat: a\n\nSigned-off-by: Claude <noreply@anthropic.com>\nAgent-Vendor: claude");
  const codex = commit("fix: b\n\nAgent-Vendor: Codex\nSigned-off-by: X <x@example.test>");
  assert.deepEqual(implementerVendorsFromCommits([claude]), ["claude"]);
  assert.deepEqual(implementerVendorsFromCommits([claude, codex]), ["claude", "codex"]);
  // One agent applying the other's patch records both.
  assert.deepEqual(
    implementerVendorsFromCommits([commit("fix: c\n\nAgent-Vendor: claude\nAgent-Vendor: codex")]),
    ["claude", "codex"]
  );
  // Any commit without a trailer leaves the whole pull request unresolved.
  assert.equal(implementerVendorsFromCommits([claude, commit("fix: untagged")]), null);
  assert.equal(implementerVendorsFromCommits([commit("Agent-Vendor: not a valid vendor!")]), null);
  assert.equal(implementerVendorsFromCommits([commit("mentions Agent-Vendor: claude inline")]), null);
  assert.equal(implementerVendorsFromCommits([]), null);
  assert.equal(implementerVendorsFromCommits(null), null);
  assert.equal(
    implementerVendorsFromCommits(Array.from({ length: PULL_REQUEST_COMMIT_LIMIT }, () => claude)),
    null
  );
});

test("implementerVendorsFromCommits skips only GitHub's own update-branch merges", () => {
  const claude = commit("feat: a\n\nAgent-Vendor: claude");
  const two = [{ sha: "1".repeat(40) }, { sha: "2".repeat(40) }];
  const githubMerge = commit("Merge branch 'main' into feat/x", {
    parents: two,
    author: { login: "aie-merge-captain[bot]", type: "Bot" },
    committer: { login: "web-flow" },
  });
  // A person can resolve a conflict in the web editor, which also commits as
  // web-flow and can carry new content. That merge must name its vendor.
  for (const author of [{ login: "mrhinkle", type: "User" }, null, undefined]) {
    const webResolution = commit("Merge branch 'main' into feat/x", {
      parents: two,
      author,
      committer: { login: "web-flow" },
    });
    assert.equal(implementerVendorsFromCommits([claude, webResolution]), null);
  }
  assert.deepEqual(
    implementerVendorsFromCommits([
      claude,
      commit("Merge branch 'main' into feat/x\n\nAgent-Vendor: codex", {
        parents: two,
        author: { login: "mrhinkle", type: "User" },
        committer: { login: "web-flow" },
      }),
    ]),
    ["claude", "codex"]
  );
  assert.deepEqual(implementerVendorsFromCommits([claude, githubMerge]), ["claude"]);
  // A hand-made merge can carry conflict resolutions, so it must name its vendor.
  const handMerge = commit("Merge branch 'main' into feat/x", {
    parents: two,
    committer: { login: "mrhinkle" },
  });
  assert.equal(implementerVendorsFromCommits([claude, handMerge]), null);
  // web-flow as committer of an ordinary commit (a web edit) is not skipped.
  assert.equal(
    implementerVendorsFromCommits([claude, commit("docs: web edit", { committer: { login: "web-flow" } })]),
    null
  );
  // Only merges were listed: nothing names an implementer.
  assert.equal(implementerVendorsFromCommits([githubMerge]), null);
});

test("implementerVendorsFromCommits counts a credited agent as an author", () => {
  const applied = commit(
    "fix: apply patch\n\nCo-authored-by: Codex <codex@example.test>\nSigned-off-by: Claude <noreply@anthropic.com>\nAgent-Vendor: claude"
  );
  assert.deepEqual(implementerVendorsFromCommits([applied]), ["claude", "codex"]);
  assert.deepEqual(
    implementerVendorsFromCommits([commit("fix: x\n\nPatch-Author: Codex\nAgent-Vendor: claude")]),
    ["claude", "codex"]
  );
  assert.deepEqual(
    implementerVendorsFromCommits([
      commit("fix: x\n\nCo-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>\nAgent-Vendor: codex"),
    ]),
    ["claude", "codex"]
  );
  // A person or a bot account in a credit line adds no vendor.
  assert.deepEqual(
    implementerVendorsFromCommits([
      commit("fix: x\n\nCo-authored-by: Mark Hinkle <m@example.test>\nCo-authored-by: Claudette Codexson <c@example.test>\nAgent-Vendor: claude"),
    ]),
    ["claude"]
  );
  // A credit never replaces the required trailer.
  assert.equal(
    implementerVendorsFromCommits([commit("fix: x\n\nCo-authored-by: Codex <codex@example.test>")]),
    null
  );
});

test("two-agent lane: a reviewer credited on the patch cannot pass it", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const vendors = implementerVendorsFromCommits([
    commit("fix: apply patch\n\nPatch-Author: Codex\nAgent-Vendor: claude"),
  ]);
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: ROUTINE,
    comments: [agentReview(CODEX_APP)],
    ownerLogin: "mrhinkle",
    trustConfig,
    implementerVendors: vendors,
  });
  assert.equal(result.pass, false);
});

test("implementerVendorsFromCommits reads Agent-Vendor only from the final trailer block", () => {
  // The body quotes the trailer as an example. The real trailer block names no vendor.
  const quoted = commit(
    "docs: explain commit attribution\n\nExample:\nAgent-Vendor: claude\n\nThe example above illustrates the format.\n\nSigned-off-by: Writer <writer@example.test>"
  );
  assert.equal(implementerVendorsFromCommits([quoted]), null);
  // The same body with a real trailer resolves to the real one only.
  const real = commit(
    "docs: explain commit attribution\n\nExample:\nAgent-Vendor: claude\n\nSigned-off-by: Writer <writer@example.test>\nAgent-Vendor: codex\n"
  );
  assert.deepEqual(implementerVendorsFromCommits([real]), ["codex"]);
  // Windows line endings and trailing blank lines do not hide the block.
  assert.deepEqual(
    implementerVendorsFromCommits([commit("fix: x\r\n\r\nSigned-off-by: W <w@example.test>\r\nAgent-Vendor: claude\r\n\r\n")]),
    ["claude"]
  );
  // A final paragraph that mixes prose with a quoted trailer is not a trailer block.
  for (const message of [
    "docs: x\n\nSigned-off-by: W <w@example.test>\n\nThe line below is an example:\nAgent-Vendor: claude\nDo not use it for attribution.",
    "docs: x\n\nThe line below is an example:\nAgent-Vendor: claude",
    "docs: x\n\nAgent-Vendor: claude\nand some prose after it",
    "Agent-Vendor: claude\nsubject-only message with prose",
  ]) {
    assert.equal(implementerVendorsFromCommits([commit(message)]), null, message);
  }
  // A folded trailer value is still part of the block.
  assert.deepEqual(
    implementerVendorsFromCommits([
      commit("fix: x\n\nReviewed-by: A Long Name\n  <a@example.test>\nAgent-Vendor: codex"),
    ]),
    ["codex"]
  );
  // A credit in an earlier paragraph still adds its vendor.
  assert.deepEqual(
    implementerVendorsFromCommits([
      commit("fix: x\n\nCo-authored-by: Codex <c@example.test>\n\nSigned-off-by: W <w@example.test>\nAgent-Vendor: claude"),
    ]),
    ["claude", "codex"]
  );
});

// Carried evidence: the review was posted on an earlier head whose content is
// unchanged. Its independence is judged against who wrote that earlier head,
// because rewriting commit trailers changes the head without changing content.
const carriedArgs = async (overrides = {}) => ({
  headSha: HEAD_SHA,
  classification: ROUTINE,
  ownerLogin: "mrhinkle",
  trustConfig: JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8")),
  pullRequestAuthor: "mrhinkle",
  headCommitActors: ["claude"],
  equivalentHeads: [STALE_SHA],
  equivalentHeadActors: { [STALE_SHA]: ["claude"] },
  ...overrides,
});

test("two-agent lane: a carried PASS counts only when both the reviewed and the current head are another vendor's", async () => {
  const comments = [agentReview(CODEX_APP, { headSha: STALE_SHA })];
  for (const [historical, current, expected] of [
    [["claude"], ["claude"], true],
    // The reviewer wrote the head it passed; retagging the commits afterwards
    // must not turn that into an independent review.
    [["codex"], ["claude"], false],
    [["claude", "codex"], ["claude"], false],
    [["claude"], ["codex"], false],
    [["claude"], null, false],
    [null, ["claude"], false],
    [[], ["claude"], false],
    [undefined, ["claude"], false],
  ]) {
    const result = evaluateReviewEvidence(
      await carriedArgs({
        comments,
        implementerVendors: current,
        equivalentHeadVendors:
          historical === undefined ? {} : { [STALE_SHA]: historical },
      })
    );
    assert.equal(
      result.pass,
      expected,
      `${JSON.stringify(historical)} -> ${JSON.stringify(current)}: ${result.reason}`
    );
    if (expected) {
      assert.equal(result.evidenceType, "trusted-comment-carried");
      assert.equal(result.carriedFrom, STALE_SHA);
    }
  }
});

test("two-agent lane: a carried FAIL keeps blocking when the current head's trailers are rewritten", async () => {
  // Codex failed Claude's head. The same content is pushed again with trailers
  // that name Codex, and Claude then passes it on the new head.
  const comments = [
    agentReview(CODEX_APP, { headSha: STALE_SHA, result: "fail" }),
    agentReview(CLAUDE_APP, { id: 201 }),
  ];
  for (const current of [["codex"], ["claude"], ["claude", "codex"], null]) {
    const result = evaluateReviewEvidence(
      await carriedArgs({
        comments,
        implementerVendors: current,
        equivalentHeadVendors: { [STALE_SHA]: ["claude"] },
      })
    );
    assert.equal(result.pass, false, JSON.stringify(current));
    assert.equal(result.evidenceType, "trusted-rejection", JSON.stringify(current));
    assert.match(result.reason, new RegExp(STALE_SHA));
  }
});

test("two-agent lane: a carried FAIL with unresolved history fails closed", async () => {
  const comments = [
    agentReview(CODEX_APP, { headSha: STALE_SHA, result: "fail" }),
    agentReview(CLAUDE_APP, { id: 201 }),
  ];
  for (const equivalentHeadVendors of [{}, { [STALE_SHA]: null }, { [STALE_SHA]: [] }]) {
    const result = evaluateReviewEvidence(
      await carriedArgs({
        comments,
        implementerVendors: ["codex"],
        equivalentHeadVendors,
      })
    );
    assert.equal(result.pass, false);
    assert.equal(result.evidenceType, "trusted-rejection");
  }
});

test("two-agent lane: a carried FAIL on the reviewer's own earlier work is still not evidence", async () => {
  // Codex wrote the earlier head and failed it itself. Claude's exact-head PASS
  // is a genuine review of Codex's work.
  const result = evaluateReviewEvidence(
    await carriedArgs({
      comments: [
        agentReview(CODEX_APP, { headSha: STALE_SHA, result: "fail" }),
        agentReview(CLAUDE_APP, { id: 201 }),
      ],
      implementerVendors: ["codex"],
      equivalentHeadVendors: { [STALE_SHA]: ["codex"] },
    })
  );
  assert.equal(result.pass, true, result.reason);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("two-agent lane: an exact-head verdict replaces the same reviewer's carried one", async () => {
  const result = evaluateReviewEvidence(
    await carriedArgs({
      comments: [
        agentReview(CODEX_APP, { headSha: STALE_SHA, result: "fail" }),
        agentReview(CODEX_APP, { id: 202 }),
      ],
      implementerVendors: ["claude"],
      equivalentHeadVendors: { [STALE_SHA]: ["claude"] },
    })
  );
  assert.equal(result.pass, true, result.reason);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("implementerVendorsFromCompare resolves a prior head only from a complete comparison that ends at it", () => {
  const tagged = (sha, vendor) =>
    commit(`fix: x\n\nSigned-off-by: W <w@example.test>\nAgent-Vendor: ${vendor}`, { sha });
  const commits = [tagged("d".repeat(40), "claude"), tagged(STALE_SHA, "codex")];
  assert.deepEqual(
    implementerVendorsFromCompare({ total_commits: 2, commits }, STALE_SHA),
    ["claude", "codex"]
  );
  // Truncated, mismatched, empty or missing payloads leave history unresolved.
  assert.equal(implementerVendorsFromCompare({ total_commits: 3, commits }, STALE_SHA), null);
  assert.equal(implementerVendorsFromCompare({ commits }, STALE_SHA), null);
  assert.equal(implementerVendorsFromCompare({ total_commits: 2, commits }, HEAD_SHA), null);
  assert.equal(implementerVendorsFromCompare({ total_commits: 0, commits: [] }, STALE_SHA), null);
  assert.equal(implementerVendorsFromCompare(null, STALE_SHA), null);
  // An untagged commit anywhere in the range leaves it unresolved.
  assert.equal(
    implementerVendorsFromCompare(
      { total_commits: 2, commits: [commit("fix: y", { sha: "d".repeat(40) }), commits[1]] },
      STALE_SHA
    ),
    null
  );
});

test("two-agent lane: an exact-head FAIL blocks when the authors cannot be resolved", async () => {
  // An untagged commit or a failed commit-list read leaves the vendors
  // unresolved. The Mac mini reviewer does not read trailers, so its PASS must
  // not outvote an agent reviewer's standing FAIL.
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));
  const args = {
    headSha: HEAD_SHA,
    classification: ROUTINE,
    ownerLogin: "mrhinkle",
    trustConfig,
    pullRequestAuthor: "mrhinkle",
    headCommitActors: ["mrhinkle"],
  };
  for (const app of [CODEX_APP, CLAUDE_APP]) {
    for (const implementerVendors of [null, [], undefined]) {
      const result = evaluateReviewEvidence({
        ...args,
        implementerVendors,
        comments: [
          agentReview(app, { result: "fail" }),
          independentReviewComment({ id: 201 }),
        ],
      });
      assert.equal(result.pass, false, JSON.stringify(implementerVendors));
      assert.equal(result.evidenceType, "trusted-rejection");
    }
  }
  // Without the FAIL, the Mac mini PASS still satisfies the same head.
  const alone = evaluateReviewEvidence({
    ...args,
    implementerVendors: null,
    comments: [independentReviewComment({ id: 201 })],
  });
  assert.equal(alone.pass, true, alone.reason);
  // A FAIL the commits prove is the reviewer's own work is still set aside.
  const self = evaluateReviewEvidence({
    ...args,
    implementerVendors: ["codex"],
    comments: [
      agentReview(CODEX_APP, { result: "fail" }),
      independentReviewComment({ id: 201 }),
    ],
  });
  assert.equal(self.pass, true, self.reason);
});
