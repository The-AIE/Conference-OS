/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  classifyPullRequestRisk,
  fetchPullRequestRiskContext,
  FULL_SHA_PATTERN,
} from "./pr-risk-classifier.mjs";

const execFileAsync = promisify(execFile);

function normalize(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function parseEvidenceBlock(body, marker) {
  if (typeof body !== "string") return null;
  const escapedMarker = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = body.match(
    new RegExp(
      `<!--\\s*${escapedMarker}\\s*\\r?\\nhead-sha:\\s*([0-9a-f]{40})\\s*\\r?\\nresult:\\s*(pass|fail)\\s*\\r?\\n?-->`,
      "i"
    )
  );
  return match
    ? { headSha: match[1].toLowerCase(), result: match[2].toLowerCase() }
    : null;
}

function matchingTrustedCheckIdentity(check, provider, headSha) {
  return (
    check?.name === provider.checkName &&
    Number(check?.app?.id) === Number(provider.appId) &&
    check?.app?.slug === provider.appSlug &&
    normalize(check?.head_sha) === headSha
  );
}

function trustedCommentEvidence(comment, provider, headSha) {
  const evidence = parseEvidenceBlock(comment?.body, "review-evidence:v1");
  return evidence?.headSha === headSha &&
    normalize(comment?.user?.login) === normalize(provider.actor) &&
    Number(comment?.performed_via_github_app?.id) === Number(provider.appId) &&
    comment?.performed_via_github_app?.slug === provider.appSlug
    ? evidence
    : null;
}

function evidenceTimestamp(item) {
  for (const value of [
    item?.completed_at,
    item?.submitted_at,
    item?.updated_at,
    item?.created_at,
  ]) {
    const timestamp = Date.parse(value ?? "");
    if (Number.isFinite(timestamp)) return timestamp;
  }
  const id = Number(item?.id);
  return Number.isFinite(id) ? id : 0;
}

function newest(items) {
  return [...items].sort((left, right) => {
    const timestampDelta =
      evidenceTimestamp(right.item) - evidenceTimestamp(left.item);
    return (
      timestampDelta ||
      Number(right.item?.id ?? 0) - Number(left.item?.id ?? 0)
    );
  })[0];
}

function latestTrustedCheck(checks, provider, headSha) {
  const candidate = newest(
    checks
      .filter((check) => matchingTrustedCheckIdentity(check, provider, headSha))
      .map((item) => ({ item }))
  );
  if (!candidate) return null;
  return {
    ...candidate,
    result:
      normalize(candidate.item?.status) === "completed" &&
      normalize(candidate.item?.conclusion) === "success"
        ? "pass"
        : normalize(candidate.item?.status) === "completed"
          ? "fail"
          : "pending",
  };
}

function latestTrustedComment(comments, provider, headSha) {
  return newest(
    comments.flatMap((item) => {
      const evidence = trustedCommentEvidence(item, provider, headSha);
      return evidence ? [{ item, result: evidence.result }] : [];
    })
  );
}

function ownerAttestationEvidence(comment, ownerLogin, headSha) {
  const evidence = parseEvidenceBlock(
    comment?.body,
    "owner-review-attestation:v1"
  );
  return (
    evidence?.headSha === headSha &&
    normalize(comment?.user?.login) === normalize(ownerLogin) &&
    comment?.author_association === "OWNER"
  )
    ? { item: comment, result: evidence.result }
    : null;
}

export function evaluateReviewEvidence({
  headSha,
  classification,
  checks = [],
  comments = [],
  ownerLogin,
  trustConfig = {},
}) {
  const normalizedHead = normalize(headSha);
  if (!FULL_SHA_PATTERN.test(normalizedHead)) {
    return {
      pass: false,
      required: true,
      evidenceType: "none",
      reason: "current pull-request head is not a full 40-character SHA",
    };
  }
  const ownerGated =
    classification?.ownerGated === true ||
    classification?.schema === true ||
    classification?.tierC === true ||
    classification?.majorBump === true;

  const ownerEvidence = newest([
    ...comments.flatMap((comment) => {
      const evidence = ownerAttestationEvidence(
        comment,
        ownerLogin,
        normalizedHead
      );
      return evidence ? [evidence] : [];
    }),
  ]);
  if (ownerEvidence?.result === "fail") {
    return {
      pass: false,
      required: true,
      evidenceType: "owner-rejection",
      evidenceId: String(ownerEvidence.item.id),
      reason: `owner rejected evidence for ${normalizedHead}`,
    };
  }
  const trustedEvidence = [
    ...(trustConfig.trustedCheckProviders ?? []).map((provider) =>
      latestTrustedCheck(checks, provider, normalizedHead)
    ),
    ...(trustConfig.trustedCommentProviders ?? []).map((provider) =>
      latestTrustedComment(comments, provider, normalizedHead)
    ),
  ].filter(Boolean);
  const trustedRejection = trustedEvidence.find(
    (evidence) => evidence.result === "fail"
  );
  if (trustedRejection) {
    return {
      pass: false,
      required: true,
      evidenceType: "trusted-rejection",
      evidenceId: String(trustedRejection.item.id),
      reason: `trusted provider rejected evidence for ${normalizedHead}`,
    };
  }

  if (ownerEvidence?.result === "pass") {
    return {
      pass: true,
      required: true,
      evidenceType: "owner-attestation",
      evidenceId: String(ownerEvidence.item.id),
      reason: `owner attestation applies to ${normalizedHead}`,
    };
  }

  const trustedCheck = trustedEvidence.find(
    (evidence) =>
      evidence.result === "pass" &&
      "head_sha" in evidence.item
  );
  if (trustedCheck) {
    return {
      pass: true,
      required: true,
      evidenceType: "trusted-check",
      evidenceId: String(trustedCheck.item.id ?? trustedCheck.item.name),
      reason: `trusted provider check passed for ${normalizedHead}`,
    };
  }

  const trustedComment = trustedEvidence.find(
    (evidence) =>
      evidence.result === "pass" &&
      !("head_sha" in evidence.item)
  );
  if (trustedComment) {
    return {
      pass: true,
      required: true,
      evidenceType: "trusted-comment",
      evidenceId: String(trustedComment.item.id),
      reason: `trusted provider evidence passed for ${normalizedHead}`,
    };
  }

  return {
    pass: false,
    required: true,
    evidenceType: "none",
    reason: ownerGated
      ? "missing trusted-provider evidence or explicit owner attestation for the current head SHA; owner-gated risk also requires manual authorization"
      : "missing trusted-provider evidence or explicit owner attestation for the current head SHA",
  };
}

export function requireExpectedHead(currentHead, expectedHead) {
  const normalizedCurrent = normalize(currentHead);
  const normalizedExpected = normalize(expectedHead);
  if (!FULL_SHA_PATTERN.test(normalizedExpected)) {
    throw new Error("resolved review head is not a full 40-character SHA");
  }
  if (!FULL_SHA_PATTERN.test(normalizedCurrent)) {
    throw new Error("current pull-request head is not a full 40-character SHA");
  }
  if (normalizedCurrent !== normalizedExpected) {
    throw new Error(
      `pull-request head changed after status invalidation: expected ${normalizedExpected}, current ${normalizedCurrent}`
    );
  }
  return normalizedCurrent;
}

async function ghJson(args) {
  const { stdout } = await execFileAsync("gh", ["api", ...args], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    env: process.env,
  });
  return JSON.parse(stdout);
}

async function ghPages(endpoint) {
  const pages = await ghJson(["--paginate", "--slurp", endpoint]);
  return pages.flat();
}

function githubOutputLines({ headSha, classification, result }) {
  const reason = result.reason.replace(/[\r\n]+/g, " ").slice(0, 140);
  return [
    `head_sha=${headSha}`,
    `risk=${classification.risk}`,
    `required=${result.required}`,
    `result=${result.pass ? "pass" : "fail"}`,
    `evidence_type=${result.evidenceType}`,
    `reason=${reason}`,
  ];
}

async function main(argv) {
  const args = {
    repo: null,
    pullNumber: null,
    owner: null,
    expectedHead: null,
    trustConfig: ".github/review-evidence-trust.json",
    githubOutput: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--repo") args.repo = argv[++index];
    else if (value === "--pr") args.pullNumber = argv[++index];
    else if (value === "--owner") args.owner = argv[++index];
    else if (value === "--expected-head") args.expectedHead = argv[++index];
    else if (value === "--trust-config") args.trustConfig = argv[++index];
    else if (value === "--github-output") args.githubOutput = argv[++index];
    else throw new Error(`unknown argument: ${value}`);
  }

  if (!args.repo || !args.pullNumber || !args.owner || !args.expectedHead) {
    throw new Error("--repo, --pr, --owner, and --expected-head are required");
  }

  const [pullRequest, riskContext, comments, trustConfig] =
    await Promise.all([
      ghJson([`repos/${args.repo}/pulls/${args.pullNumber}`]),
      fetchPullRequestRiskContext(args.repo, args.pullNumber),
      ghPages(
        `repos/${args.repo}/issues/${args.pullNumber}/comments?per_page=100`
      ),
      readFile(args.trustConfig, "utf8").then(JSON.parse),
    ]);
  const headSha = requireExpectedHead(
    pullRequest?.head?.sha,
    args.expectedHead
  );
  const checks =
    (trustConfig.trustedCheckProviders ?? []).length > 0
      ? await ghPages(
          `repos/${args.repo}/commits/${headSha}/check-runs?per_page=100`
        ).then((pages) => pages.flatMap((page) => page.check_runs ?? [page]))
      : [];
  const classification = classifyPullRequestRisk(
    riskContext.files,
    riskContext
  );
  const result = evaluateReviewEvidence({
    headSha,
    classification,
    checks,
    comments,
    ownerLogin: args.owner,
    trustConfig,
  });

  if (args.githubOutput) {
    await appendFile(
      args.githubOutput,
      `${githubOutputLines({ headSha, classification, result }).join("\n")}\n`
    );
  }
  process.stdout.write(
    `${JSON.stringify({ headSha, classification, ...result })}\n`
  );
  if (!result.pass) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`PR review evidence failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
