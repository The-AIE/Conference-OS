/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  evaluateReviewEvidence,
  requireExpectedHead,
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
    },
  ],
  trustedCommentProviders: [
    {
      appId: 84,
      appSlug: "trusted-comment-reviewer",
      actor: "review-bot[bot]",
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

test("major dependency bump remains owner-gated when evidence is missing", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: MAJOR_BUMP,
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, false);
  assert.match(result.reason, /owner-gated risk/);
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
    classification: TIER_C,
    checks: [providerCheck()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-check");
});

test("accepts fresh exact-head evidence from a configured comment provider", () => {
  const result = evaluateReviewEvidence({
    headSha: HEAD_SHA,
    classification: TIER_C,
    comments: [evidenceComment()],
    ownerLogin: "owner",
    trustConfig: TRUST_CONFIG,
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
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
  assert.deepEqual(trustConfig.trustedCommentProviders, [
    {
      appId: 1144995,
      appSlug: "chatgpt-codex-connector",
      actor: "mrhinkle",
    },
    {
      appId: 811515,
      appSlug: "devin-ai-integration",
      actor: "devin-ai-integration[bot]",
      requireDistinctImplementer: true,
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
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("accepts the Devin connector's observed actor and GitHub App identity", async () => {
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

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("rejects Devin evidence on a pull request Devin authored", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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

test("the connector keeps passing on owner-authored work it did not implement", async () => {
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
  });

  assert.equal(result.pass, true);
  assert.equal(result.evidenceType, "trusted-comment");
});

test("rejects a Devin-shaped comment posted outside the Devin GitHub App", async () => {
  const trustConfig = JSON.parse(await readFile(TRUST_CONFIG_PATH, "utf8"));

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
