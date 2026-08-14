/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Deterministic fixtures for scripts/audit-merges.mjs (#827 / #774E).
 *
 * Inspired by concrete failures preserved in parent #774:
 * - #748: merged with failed quality and failed E2E aggregate
 * - #664: stacked PR merged seconds after CI began; later quality/E2E failed
 * - #642 / #643: exact same head SHA; #643 was a duplicate no-op merge
 *
 * Run: node --test scripts/audit-merges.test.mjs
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  BURST_WINDOW_MS,
  POLICY,
  auditCohort,
  auditOneMerge,
  classifyBranchLag,
  classifyCheckAtMerge,
  classifyPreviewAtMerge,
  classifyRequiredChecksAtMerge,
  classifyReviewEvidence,
  computeGrade,
  detectBurstMerges,
  detectDuplicateHeads,
  evidenceBucket,
  hasDeterministicPolicyViolations,
  isCanonicalVercelPreview,
  parseArguments,
  renderMarkdownReport,
} from "./audit-merges.mjs";

const HEAD_748 = "68b52c99fdd20f8dc8ebd7d83e42608500502283";
const HEAD_664 = "4eee023ce389f948c7c63bb7a9d48ec290a943be";
const HEAD_642_643 = "9d40050670b403a545548cf0a09269e047dec6b2";
const HEAD_CLEAN = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HEAD_BURST_A = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const HEAD_BURST_B = "cccccccccccccccccccccccccccccccccccccccc";

function check(overrides = {}) {
  return {
    name: "quality",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-07-26T23:00:00Z",
    completedAt: "2026-07-26T23:10:00Z",
    ...overrides,
  };
}

function canonicalPreview(overrides = {}) {
  return check({
    name: "Vercel",
    context: "Vercel",
    state: "SUCCESS",
    conclusion: "SUCCESS",
    targetUrl:
      "https://vercel.com/the-aie/conference-os-vercel/example-deployment",
    startedAt: "2026-07-26T23:00:00Z",
    completedAt: "2026-07-26T23:12:00Z",
    ...overrides,
  });
}

/** #748: quality + e2e FAILED and completed before merge. */
function fixture748() {
  const mergedAt = "2026-07-26T23:52:34Z";
  return {
    number: 748,
    title: "fixture: red quality/e2e at merge (#748 shape)",
    url: "https://github.com/mrhinkle/conference-os/pull/748",
    mergedAt,
    headRefOid: HEAD_748,
    mergeCommitOid: "9929bbae3fa58cae07bb2c95c8a91a7b17550d48",
    baseBehindCount: 3,
    prHeadChecks: [
      check({
        name: "DCO",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T23:22:25Z",
        completedAt: "2026-07-26T23:22:30Z",
      }),
      check({
        name: "quality",
        conclusion: "FAILURE",
        startedAt: "2026-07-26T23:22:25Z",
        completedAt: "2026-07-26T23:22:39Z",
      }),
      check({
        name: "build-e2e-required",
        conclusion: "FAILURE",
        startedAt: "2026-07-26T23:22:25Z",
        completedAt: "2026-07-26T23:40:00Z",
      }),
      // Eventual post-merge "success" must not rewrite at-merge red.
      check({
        name: "quality",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T23:53:00Z",
        completedAt: "2026-07-26T23:55:00Z",
      }),
      canonicalPreview({
        state: "FAILURE",
        conclusion: "FAILURE",
        completedAt: "2026-07-26T23:50:00Z",
      }),
    ],
    mainIntegrationChecks: [
      canonicalPreview({
        state: "FAILURE",
        conclusion: "FAILURE",
        startedAt: "2026-07-26T23:53:00Z",
        completedAt: "2026-07-26T23:57:00Z",
      }),
    ],
    onRelease: false,
    review: { present: false, exactHead: false, independent: false },
  };
}

/** #664: CI started just before merge; finished red after merge. */
function fixture664() {
  const mergedAt = "2026-07-26T11:49:31Z";
  return {
    number: 664,
    title: "fixture: in-flight at merge, later failed (#664 shape)",
    url: "https://github.com/mrhinkle/conference-os/pull/664",
    mergedAt,
    headRefOid: HEAD_664,
    mergeCommitOid: "51b31e7d6c1cbbd5cc5731becd6cc78c788699bd",
    baseBehindCount: 12,
    prHeadChecks: [
      check({
        name: "DCO",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T11:49:20Z",
        completedAt: "2026-07-26T11:49:25Z",
      }),
      check({
        name: "quality",
        conclusion: "FAILURE",
        // Started seconds before merge; finished after.
        startedAt: "2026-07-26T11:49:20Z",
        completedAt: "2026-07-26T12:05:00Z",
      }),
      check({
        name: "build-e2e-required",
        conclusion: "FAILURE",
        startedAt: "2026-07-26T11:49:20Z",
        completedAt: "2026-07-26T12:20:00Z",
      }),
      canonicalPreview({
        state: "SUCCESS",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T11:40:00Z",
        completedAt: "2026-07-26T11:48:00Z",
      }),
    ],
    mainIntegrationChecks: [
      canonicalPreview({
        name: "Vercel – conference-os-vercel",
        state: "SUCCESS",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T11:50:00Z",
        completedAt: "2026-07-26T11:55:00Z",
      }),
    ],
    onRelease: true,
    review: {
      present: true,
      exactHead: true,
      independent: false,
      headSha: HEAD_664,
      source: "owner-review-attestation",
    },
  };
}

/** #642 / #643: identical head SHA, second is duplicate no-op. */
function fixture642() {
  return {
    number: 642,
    title: "fixture: first merge of shared head (#642 shape)",
    mergedAt: "2026-07-25T04:15:18Z",
    headRefOid: HEAD_642_643,
    mergeCommitOid: "70f977e3f9140deefa3e45ec2911925a48e9f8c5",
    baseBehindCount: 0,
    prHeadChecks: [
      check({
        name: "DCO",
        conclusion: "SUCCESS",
        completedAt: "2026-07-25T04:10:00Z",
      }),
      check({
        name: "quality",
        conclusion: "SUCCESS",
        completedAt: "2026-07-25T04:12:00Z",
      }),
      check({
        name: "build-e2e-required",
        conclusion: "SUCCESS",
        completedAt: "2026-07-25T04:14:00Z",
      }),
      canonicalPreview({ completedAt: "2026-07-25T04:13:00Z" }),
    ],
    mainIntegrationChecks: [
      canonicalPreview({
        startedAt: "2026-07-25T04:16:00Z",
        completedAt: "2026-07-25T04:20:00Z",
      }),
    ],
    onRelease: true,
    review: {
      present: true,
      exactHead: true,
      independent: true,
      headSha: HEAD_642_643,
      source: "review-evidence",
    },
  };
}

function fixture643() {
  return {
    number: 643,
    title: "fixture: duplicate head no-op merge (#643 shape)",
    mergedAt: "2026-07-25T04:27:43Z",
    headRefOid: HEAD_642_643, // exact same head as #642
    mergeCommitOid: "8c50803e662588f8773d777d517545fa56f0ca41",
    baseBehindCount: 0,
    prHeadChecks: fixture642().prHeadChecks,
    mainIntegrationChecks: [
      // Canceled main Preview is not an application failure but missing evidence.
      check({
        name: "Vercel",
        context: "Vercel",
        state: "FAILURE",
        conclusion: "CANCELLED",
        targetUrl:
          "https://vercel.com/the-aie/conference-os-vercel/canceled-deploy",
        startedAt: "2026-07-25T04:28:00Z",
        completedAt: "2026-07-25T04:28:30Z",
      }),
    ],
    onRelease: true,
    review: { present: false },
  };
}

function fixtureClean() {
  return {
    number: 750,
    title: "fixture: clean READY merge (positive reference)",
    mergedAt: "2026-07-27T01:00:00Z",
    headRefOid: HEAD_CLEAN,
    mergeCommitOid: "dddddddddddddddddddddddddddddddddddddddd",
    baseBehindCount: 0,
    prHeadChecks: [
      check({ name: "DCO", conclusion: "SUCCESS", completedAt: "2026-07-27T00:50:00Z" }),
      check({
        name: "quality",
        conclusion: "SUCCESS",
        completedAt: "2026-07-27T00:55:00Z",
      }),
      check({
        name: "build-e2e-required",
        conclusion: "SUCCESS",
        completedAt: "2026-07-27T00:58:00Z",
      }),
      canonicalPreview({ completedAt: "2026-07-27T00:57:00Z" }),
    ],
    mainIntegrationChecks: [
      canonicalPreview({
        startedAt: "2026-07-27T01:01:00Z",
        completedAt: "2026-07-27T01:05:00Z",
        // Completed after merge → IN_FLIGHT relative to mergedAt, eventual READY.
      }),
    ],
    onRelease: false,
    review: {
      present: true,
      exactHead: true,
      independent: true,
      headSha: HEAD_CLEAN,
      source: "codex-review-result",
    },
  };
}

function fixtureBurstPair() {
  return [
    {
      number: 900,
      title: "burst A",
      mergedAt: "2026-07-27T02:00:00Z",
      headRefOid: HEAD_BURST_A,
      baseBehindCount: 1,
      prHeadChecks: [
        check({ name: "DCO", conclusion: "SUCCESS", completedAt: "2026-07-27T01:50:00Z" }),
        check({
          name: "quality",
          conclusion: "SUCCESS",
          completedAt: "2026-07-27T01:55:00Z",
        }),
        check({
          name: "build-e2e-required",
          conclusion: "SUCCESS",
          completedAt: "2026-07-27T01:58:00Z",
        }),
      ],
      review: { present: false },
    },
    {
      number: 901,
      title: "burst B",
      mergedAt: "2026-07-27T02:00:45Z", // 45s later
      headRefOid: HEAD_BURST_B,
      baseBehindCount: 2,
      prHeadChecks: [
        check({ name: "DCO", conclusion: "SUCCESS", completedAt: "2026-07-27T01:50:00Z" }),
        check({
          name: "quality",
          conclusion: "SUCCESS",
          completedAt: "2026-07-27T01:55:00Z",
        }),
        check({
          name: "build-e2e-required",
          conclusion: "SUCCESS",
          completedAt: "2026-07-27T01:58:00Z",
        }),
      ],
      review: { present: false },
    },
  ];
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

test("classifies every measured review path and avoidable attestation timing", () => {
  const head = HEAD_CLEAN;
  const base = {
    measured: true,
    present: true,
    exactHead: true,
    headSha: head,
  };
  assert.equal(
    classifyReviewEvidence(
      {
        ...base,
        providerApprovalAtHead: true,
        providerApprovalSubmittedAt: "2026-07-27T00:01:00Z",
        ownerAttestationAtHead: true,
        ownerAttestationCreatedAt: "2026-07-27T00:02:00Z",
      },
      head
    ).reviewPath,
    "trusted-provider-review"
  );
  assert.equal(
    classifyReviewEvidence(
      { ...base, providerEvidenceCommentAtHead: true },
      head
    ).reviewPath,
    "provider-evidence-comment"
  );
  assert.equal(
    classifyReviewEvidence({ ...base, ownerAttestationAtHead: true }, head)
      .reviewPath,
    "owner-attestation"
  );
  assert.equal(
    classifyReviewEvidence({ ...base, reviewEvidenceStatusAtHead: true }, head)
      .reviewPath,
    "status-only"
  );
  assert.equal(
    classifyReviewEvidence({ measured: true }, head).reviewPath,
    "none"
  );

  const avoidable = classifyReviewEvidence(
    {
      ...base,
      providerApprovalAtHead: true,
      providerApprovalSubmittedAt: "2026-07-27T00:02:00Z",
      ownerAttestationAtHead: true,
      ownerAttestationCreatedAt: "2026-07-27T00:01:00Z",
    },
    head
  );
  assert.equal(avoidable.avoidableOwnerAttestation, true);
  assert.equal(avoidable.providerApprovalPrecededAttestation, false);
  assert.equal(
    classifyReviewEvidence(
      {
        ...base,
        providerApprovalAtHead: true,
        ownerAttestationAtHead: true,
      },
      head
    ).providerApprovalPrecededAttestation,
    null
  );
});

test("review-path metrics remain not measured without enrichment data", () => {
  const audit = auditOneMerge({
    number: 1334,
    mergedAt: "2026-07-27T03:00:00Z",
    headRefOid: HEAD_CLEAN,
    review: { present: false },
  });
  assert.equal(audit.review.reviewPath, "unknown");
  assert.equal(audit.review.providerApprovalAtHead, null);
  assert.equal(audit.review.avoidableOwnerAttestation, null);

  const result = auditCohort([
    {
      number: 1334,
      mergedAt: "2026-07-27T03:00:00Z",
      headRefOid: HEAD_CLEAN,
      review: { present: false },
    },
  ]);
  assert.equal(result.summary.reviewMetricsMeasured, 0);
  const md = renderMarkdownReport(result);
  assert.match(md, /\| Review path \| not measured \|/);
  assert.match(md, /\| Avoidable owner attestations \| not measured \|/);
});

test("parseArguments accepts --limit and rejects bad values", () => {
  assert.equal(parseArguments(["--limit", "10"]).limit, 10);
  assert.equal(parseArguments(["-n", "3"]).limit, 3);
  assert.equal(parseArguments(["--strict"]).strict, true);
  assert.throws(() => parseArguments(["--limit", "0"]), /positive integer/);
  assert.throws(() => parseArguments(["--repo", "nonsuch"]), /owner\/name/);
  assert.throws(() => parseArguments(["--unknown"]), /Unknown argument/);
});

test("at-merge uses completion timestamps, not eventual final state (#748)", () => {
  const mergedAt = "2026-07-26T23:52:34Z";
  // Red completed before merge.
  const red = classifyCheckAtMerge(
    check({
      conclusion: "FAILURE",
      completedAt: "2026-07-26T23:22:39Z",
    }),
    mergedAt
  );
  assert.equal(red.atMerge, "FAILURE");
  assert.equal(red.completedAtMerge, true);
  assert.equal(evidenceBucket(red.atMerge), "FAIL");

  // Later green after merge must not be selected when red completed pre-merge
  // (selection is tested via classifyRequiredChecksAtMerge).
  const required = classifyRequiredChecksAtMerge(
    [
      check({
        name: "quality",
        conclusion: "FAILURE",
        completedAt: "2026-07-26T23:22:39Z",
      }),
      check({
        name: "quality",
        conclusion: "SUCCESS",
        startedAt: "2026-07-26T23:53:00Z",
        completedAt: "2026-07-26T23:55:00Z",
      }),
    ],
    mergedAt
  );
  assert.equal(required.quality.atMerge, "FAILURE");
  assert.equal(required.quality.bucket, "FAIL");
  // Eventual on the selected (pre-merge) check is FAILURE, not the later green.
  assert.equal(required.quality.eventual, "FAILURE");
});

test("in-flight at merge with later failure (#664 shape)", () => {
  const mergedAt = "2026-07-26T11:49:31Z";
  const result = classifyCheckAtMerge(
    check({
      conclusion: "FAILURE",
      startedAt: "2026-07-26T11:49:20Z",
      completedAt: "2026-07-26T12:05:00Z",
    }),
    mergedAt
  );
  assert.equal(result.atMerge, "IN_FLIGHT");
  assert.equal(result.eventual, "FAILURE");
  assert.equal(result.laterFailed, true);
  assert.equal(evidenceBucket(result.atMerge), "IN_FLIGHT");
});

test("legacy-missing when check has conclusion but no timestamps", () => {
  const result = classifyCheckAtMerge(
    { name: "quality", conclusion: "SUCCESS" },
    "2026-07-26T12:00:00Z"
  );
  assert.equal(result.atMerge, "LEGACY_MISSING");
  assert.equal(result.eventual, "SUCCESS");
  assert.equal(evidenceBucket(result.atMerge), "LEGACY_MISSING");
});

test("missing check is MISSING", () => {
  const result = classifyCheckAtMerge(null, "2026-07-26T12:00:00Z");
  assert.equal(result.atMerge, "MISSING");
  assert.equal(evidenceBucket(result.atMerge), "MISSING");
});

test("canonical Preview URL rules reject deprecated and spoofed targets", () => {
  assert.equal(
    isCanonicalVercelPreview(
      canonicalPreview({
        targetUrl:
          "https://vercel.com/the-aie/conference-os-vercel/ok-deploy",
      })
    ),
    true
  );
  assert.equal(
    isCanonicalVercelPreview({
      context: "Vercel – conference-os",
      state: "SUCCESS",
      targetUrl: "https://vercel.com/the-aie/conference-os/deprecated",
    }),
    false
  );
  assert.equal(
    isCanonicalVercelPreview({
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://evil.example/the-aie/conference-os-vercel/fake-deployment",
    }),
    false
  );
  assert.equal(
    isCanonicalVercelPreview({
      context: "Vercel",
      state: "SUCCESS",
      targetUrl:
        "https://vercel.com/the-aie/conference-os-vercel/ok?token=secret",
    }),
    false
  );
});

test("Preview roles distinguish PR-head, main integration, and release notes", () => {
  const mergedAt = "2026-07-26T12:00:00Z";
  const prHead = classifyPreviewAtMerge(
    [canonicalPreview({ completedAt: "2026-07-26T11:50:00Z" })],
    mergedAt,
    "pr-head"
  );
  assert.equal(prHead.role, "pr-head");
  assert.equal(prHead.bucket, "READY");
  assert.match(prHead.note, /PR-head Preview/);

  const main = classifyPreviewAtMerge(
    [
      canonicalPreview({
        conclusion: "CANCELLED",
        state: "FAILURE",
        startedAt: "2026-07-26T12:01:00Z",
        completedAt: "2026-07-26T12:02:00Z",
      }),
    ],
    mergedAt,
    "main-integration"
  );
  assert.equal(main.role, "main-integration");
  assert.equal(main.bucket, "IN_FLIGHT");
  assert.match(main.note, /not Production/);

  const release = classifyPreviewAtMerge([], mergedAt, "release-production");
  assert.equal(release.role, "release-production");
  assert.equal(release.bucket, "LEGACY_MISSING");
  assert.match(release.note, /GitHub check APIs/);
});

test("branch lag buckets: fresh / 1-10 / >10 / unknown", () => {
  assert.deepEqual(classifyBranchLag(0), { bucket: "fresh", behind: 0 });
  assert.deepEqual(classifyBranchLag(1), { bucket: "lagged-1-10", behind: 1 });
  assert.deepEqual(classifyBranchLag(10), {
    bucket: "lagged-1-10",
    behind: 10,
  });
  assert.deepEqual(classifyBranchLag(11), {
    bucket: "lagged-gt-10",
    behind: 11,
  });
  assert.deepEqual(classifyBranchLag(null), {
    bucket: "unknown",
    behind: null,
  });
});

test("review evidence requires exact head for independent flag", () => {
  const exact = classifyReviewEvidence(
    {
      present: true,
      exactHead: true,
      independent: true,
      headSha: HEAD_CLEAN,
    },
    HEAD_CLEAN
  );
  assert.equal(exact.exactHead, true);
  assert.equal(exact.independent, true);

  const wrongHead = classifyReviewEvidence(
    {
      present: true,
      exactHead: false,
      independent: true,
      headSha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    },
    HEAD_CLEAN
  );
  assert.equal(wrongHead.exactHead, false);
  assert.equal(wrongHead.independent, false);
});

test("detectDuplicateHeads catches #642/#643 shared SHA", () => {
  const dups = detectDuplicateHeads([fixture642(), fixture643()]);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].headSha, HEAD_642_643);
  assert.deepEqual(dups[0].prs, [642, 643]);
});

test("detectBurstMerges flags merges within 60 seconds", () => {
  const [a, b] = fixtureBurstPair();
  const bursts = detectBurstMerges([a, b], BURST_WINDOW_MS);
  assert.equal(bursts.length, 1);
  assert.deepEqual(bursts[0].prs, [900, 901]);
  assert.equal(bursts[0].deltaSeconds, 45);

  const far = detectBurstMerges([
    a,
    { ...b, mergedAt: "2026-07-27T02:05:00Z" },
  ]);
  assert.equal(far.length, 0);
});

test("#748 audit records quality/e2e FAIL at merge and policy violations", () => {
  const audit = auditOneMerge(fixture748());
  assert.equal(audit.required.quality.bucket, "FAIL");
  assert.equal(audit.required["build-e2e-required"].bucket, "FAIL");
  assert.equal(audit.previews.prHead.bucket, "FAIL");
  assert.ok(audit.policyViolations.includes(POLICY.QUALITY_RED_AT_MERGE));
  assert.ok(audit.policyViolations.includes(POLICY.E2E_RED_AT_MERGE));
  assert.equal(audit.inFlightAtMerge, false);
});

test("#664 audit records in-flight-at-merge and laterFailed", () => {
  const audit = auditOneMerge(fixture664());
  assert.equal(audit.required.quality.atMerge, "IN_FLIGHT");
  assert.equal(audit.required.quality.laterFailed, true);
  assert.equal(audit.required["build-e2e-required"].atMerge, "IN_FLIGHT");
  assert.equal(audit.inFlightAtMerge, true);
  assert.equal(audit.laterFailed, true);
  // In-flight is not FAIL at merge → no QUALITY_RED_AT_MERGE policy.
  assert.ok(!audit.policyViolations.includes(POLICY.QUALITY_RED_AT_MERGE));
  assert.equal(audit.branchLag.bucket, "lagged-gt-10");
  assert.equal(audit.review.exactHead, true);
});

test("cohort audit: fixtures yield duplicate, burst, and policy signals", () => {
  const records = [
    fixtureClean(),
    fixture748(),
    fixture664(),
    fixture642(),
    fixture643(),
    ...fixtureBurstPair(),
  ];
  const result = auditCohort(records);

  assert.equal(result.count, 7);
  assert.equal(result.duplicates.length, 1);
  assert.deepEqual(result.duplicates[0].prs, [642, 643]);
  assert.ok(result.bursts.some((b) => b.prs.includes(900) && b.prs.includes(901)));

  const pr748 = result.audits.find((a) => a.number === 748);
  assert.ok(pr748.policyViolations.includes(POLICY.QUALITY_RED_AT_MERGE));

  const pr643 = result.audits.find((a) => a.number === 643);
  assert.ok(pr643.policyViolations.includes(POLICY.DUPLICATE_HEAD));
  assert.equal(pr643.previews.mainIntegration.bucket, "IN_FLIGHT");
  // Eventual cancel on main integration.
  assert.equal(pr643.previews.mainIntegration.eventual, "CANCELLED");

  assert.equal(result.summary.qualityGreenAtMerge >= 1, true);
  assert.equal(result.summary.duplicateHeadGroups, 1);
  assert.equal(hasDeterministicPolicyViolations(result), true);

  // Grade is advisory metadata.
  assert.equal(result.grade.advisory, true);
  assert.ok(["A", "B", "C", "D", "F"].includes(result.grade.letter));
  assert.ok(result.grade.score >= 0 && result.grade.score <= 100);
});

test("computeGrade is advisory and bounded", () => {
  const perfect = computeGrade({
    total: 10,
    qualityGreenRate: 1,
    e2eGreenAtMerge: 10,
    e2eObserved: 10,
    prHeadPreview: { READY: 10 },
    mainIntegrationPreview: { READY: 10 },
    releaseProduction: { READY: 10 },
    inFlightAtMerge: 0,
    laterFailed: 0,
    exactHeadReview: 10,
    independentReview: 10,
    formalApprovals: 0,
    burstPrCount: 0,
    duplicateHeadPrs: 0,
    branchLag: { fresh: 10 },
  });
  assert.equal(perfect.letter, "A");
  assert.equal(perfect.advisory, true);

  const terrible = computeGrade({
    total: 10,
    qualityGreenRate: 0,
    e2eGreenAtMerge: 0,
    e2eObserved: 10,
    prHeadPreview: { FAIL: 10 },
    mainIntegrationPreview: { CANCEL: 10 },
    releaseProduction: { MISSING: 10 },
    inFlightAtMerge: 10,
    laterFailed: 10,
    exactHeadReview: 0,
    independentReview: 0,
    formalApprovals: 0,
    burstPrCount: 10,
    duplicateHeadPrs: 10,
    branchLag: { "lagged-gt-10": 10 },
  });
  assert.ok(terrible.score < 60);
  assert.equal(terrible.letter, "F");
});

test("renderMarkdownReport distinguishes preview topology and omits secrets", () => {
  const result = auditCohort([
    fixture748(),
    fixture664(),
    fixture642(),
    fixture643(),
  ]);
  result.generatedAt = new Date("2026-07-27T12:00:00Z");
  const md = renderMarkdownReport(result, { repo: "mrhinkle/conference-os" });

  assert.match(md, /Advisory grade/);
  assert.match(md, /PR-head Preview/);
  assert.match(md, /Main integration Preview/);
  assert.match(md, /Release \/ Production/);
  assert.match(md, /not\*\* Production/);
  assert.match(md, /#748/);
  assert.match(md, /quality-red-at-merge|duplicate-head/);
  assert.match(md, /At-merge state/);
  // No credential-looking material.
  assert.doesNotMatch(md, /ghp_[A-Za-z0-9]+/);
  assert.doesNotMatch(md, /sk_live_/);
  assert.doesNotMatch(md, /DATABASE_URL=/);
  assert.doesNotMatch(md, /\?token=/);
});

test("cohort with only clean merges has no policy violations", () => {
  const result = auditCohort([fixtureClean()]);
  assert.equal(hasDeterministicPolicyViolations(result), false);
  assert.equal(result.summary.policyViolationCount, 0);
  const audit = result.audits[0];
  assert.equal(audit.required.quality.bucket, "READY");
  assert.equal(audit.previews.prHead.bucket, "READY");
  // Main preview completed after merge → IN_FLIGHT at merge clock.
  assert.equal(audit.previews.mainIntegration.bucket, "IN_FLIGHT");
  assert.equal(audit.previews.mainIntegration.eventual, "SUCCESS");
});
