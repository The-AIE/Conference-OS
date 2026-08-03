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
    provider,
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
  const candidate = newest(
    comments.flatMap((item) => {
      const evidence = trustedCommentEvidence(item, provider, headSha);
      return evidence ? [{ item, result: evidence.result }] : [];
    })
  );
  return candidate ? { ...candidate, provider } : null;
}

// A provider configured with `requireDistinctImplementer` may only review work
// it did not produce. Independence is measured against authenticated GitHub
// fields — the pull request's author account and the accounts GitHub attributes
// the head commit to — never against PR prose. Providers without the flag keep
// their prior behavior: the ChatGPT Codex Connector comments under the owner's
// own account, which is also the account most head commits resolve to, so this
// comparison cannot express its independence and must not be applied to it.
function implementerSeparation(
  provider,
  { pullRequestAuthor, headCommitActors }
) {
  if (provider?.requireDistinctImplementer !== true) return "unenforced";
  const implementers = [pullRequestAuthor, ...(headCommitActors ?? [])]
    .filter((login) => typeof login === "string" && login.length > 0)
    .map(normalize);
  if (implementers.length === 0) return "unresolved";
  return implementers.includes(normalize(provider.actor)) ? "self" : "distinct";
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
  // GitHub-resolved account logins for the current head commit's
  // `.author.login` and `.committer.login` — the accounts GitHub itself
  // attributes the commit to via verified email, not a raw git push-event
  // actor (GitHub does not expose "who ran `git push`" for a given commit;
  // this is the closest signal available to a `pull_request_target`
  // workflow, and it is defense-in-depth, not a cryptographic identity
  // boundary — see #925, the "Same-actor rejection" subsection in
  // `docs/runbooks/merge-cadence.md`, and follow-up #977 (commit-signing
  // verification, tracked separately). Used only to detect a same-actor
  // self-attestation on the owner-attestation path.
  //
  // `null` (the default) means the caller did not wire this signal at all
  // and the same-actor check does not apply — every pre-existing caller of
  // this function omits it and keeps its prior behavior unchanged. Passing
  // an actual array — including an empty one — means the caller DID look
  // this up and is reporting what it found. An empty array is therefore
  // treated as "identity could not be resolved," not "confirmed distinct,"
  // and fails closed on the owner-attestation-pass path: an unresolvable
  // head commit cannot prove the attester is a different actor from
  // whoever pushed it.
  headCommitActors = null,
  // Authenticated `pull_request.user.login`. Combined with `headCommitActors`
  // it identifies who produced the reviewed work, for providers that must be
  // distinct from the implementer. `null` means the caller did not resolve it.
  pullRequestAuthor = null,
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
  ]
    .filter(Boolean)
    .map((evidence) => ({
      ...evidence,
      separation: implementerSeparation(evidence.provider, {
        pullRequestAuthor,
        headCommitActors,
      }),
    }));
  const independent = (evidence) =>
    evidence.separation === "unenforced" || evidence.separation === "distinct";
  const trustedRejection = trustedEvidence.find(
    (evidence) => evidence.result === "fail" && independent(evidence)
  );
  // A result from a separation-bound provider on its own work is not
  // evidence, regardless of whether that result says PASS or FAIL. It never
  // satisfies or vetoes the gate, and it never suppresses evidence from a
  // genuinely independent provider — it is only reported when nothing else
  // resolved the head, so the failure names the real reason.
  const selfReview = trustedEvidence.find(
    (evidence) =>
      (evidence.result === "pass" || evidence.result === "fail") &&
      !independent(evidence)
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

  // #925: a worker dispatched under the shared owner credential can author
  // and commit a change, then post its own owner-attestation comment about
  // that exact commit — the identity checks above (login + OWNER
  // association) cannot tell that apart from a genuine independent review,
  // because on this repo both are the same GitHub account. Reject that shape
  // with no bypass: a prose marker inside the comment body would be exactly
  // as forgeable, by the exact same shared credential, as the pass/fail
  // result itself, so it would not close the gap #925 exists to close (see
  // the "no self-serve override" note in `docs/runbooks/merge-cadence.md`
  // for why this was deliberately not made configurable). This does not
  // affect the bot-identity lane recipe (STATE.md): lanes push as
  // `cos-agent-lanes[bot]`, which never matches `ownerLogin`.
  let ownerSelfPushRejected = false;
  let ownerSelfPushUnresolved = false;
  if (ownerEvidence?.result === "pass") {
    if (headCommitActors === null) {
      // Caller did not wire commit-identity data at all; unchanged prior
      // behavior for every pre-existing call site of this pure function.
      return {
        pass: true,
        required: true,
        evidenceType: "owner-attestation",
        evidenceId: String(ownerEvidence.item.id),
        reason: `owner attestation applies to ${normalizedHead}`,
      };
    }
    const commenterLogin = normalize(ownerEvidence.item?.user?.login);
    const normalizedActors = headCommitActors.map(normalize);
    const selfPushed = normalizedActors.includes(commenterLogin);
    const unresolved = normalizedActors.length === 0;
    if (!selfPushed && !unresolved) {
      return {
        pass: true,
        required: true,
        evidenceType: "owner-attestation",
        evidenceId: String(ownerEvidence.item.id),
        reason: `owner attestation applies to ${normalizedHead}`,
      };
    }
    ownerSelfPushRejected = true;
    ownerSelfPushUnresolved = unresolved;
  }

  const trustedCheck = trustedEvidence.find(
    (evidence) =>
      evidence.result === "pass" &&
      independent(evidence) &&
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
      independent(evidence) &&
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

  if (selfReview) {
    return {
      pass: false,
      required: true,
      evidenceType: "provider-self-review-rejected",
      evidenceId: String(selfReview.item.id),
      reason:
        selfReview.separation === "unresolved"
          ? `evidence for ${normalizedHead} from ${normalize(selfReview.provider.actor)} cannot be trusted: neither the pull-request author nor the head commit resolved to any account, so this provider's independence from the implementer cannot be confirmed`
          : `evidence for ${normalizedHead} was posted by ${normalize(selfReview.provider.actor)}, the account that authored this pull request or its head commit — a provider cannot review its own work`,
    };
  }

  if (ownerSelfPushRejected) {
    return {
      pass: false,
      required: true,
      evidenceType: "owner-self-push-rejected",
      evidenceId: String(ownerEvidence.item.id),
      reason: ownerSelfPushUnresolved
        ? `owner attestation for ${normalizedHead} cannot be trusted: GitHub could not resolve the current head commit's author/committer to any account, so this attestation's independence from whoever pushed it cannot be confirmed (#925); a trusted-provider review for this exact head SHA still satisfies the gate`
        : `owner attestation for ${normalizedHead} was posted by ${normalize(ownerEvidence.item?.user?.login)}, an account GitHub also attributes this head commit to (author or committer) — a worker cannot attest its own push under the shared owner credential (#925); a trusted-provider review for this exact head SHA still satisfies the gate`,
    };
  }

  return {
    pass: false,
    required: true,
    evidenceType: "none",
    reason: ownerGated
      ? "missing trusted-provider evidence or explicit owner attestation for the current head SHA; owner-gated risk also requires manual authorization (Claude for schema and auth/consent/security-surface Tier-C, per delegation; Mark for major-version bumps and any secrets/billing-surface Tier-C — see docs/runbooks/merge-cadence.md)"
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
  const [checks, headCommit] = await Promise.all([
    (trustConfig.trustedCheckProviders ?? []).length > 0
      ? ghPages(
          `repos/${args.repo}/commits/${headSha}/check-runs?per_page=100`
        ).then((pages) => pages.flatMap((page) => page.check_runs ?? [page]))
      : [],
    ghJson([`repos/${args.repo}/commits/${headSha}`]),
  ]);
  // GitHub resolves `.author.login` / `.committer.login` on a commit object
  // by matching the raw git author/committer email to a verified GitHub
  // account email; it is null when no account matches. This is the account
  // GitHub itself attributes the commit to, not a literal push-event actor
  // (GitHub does not expose "who ran `git push`" per commit to this API) —
  // see #925 for why this is the signal used for the same-actor check.
  const headCommitActors = [
    headCommit?.author?.login,
    headCommit?.committer?.login,
  ].filter((login) => typeof login === "string" && login.length > 0);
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
    headCommitActors,
    pullRequestAuthor: pullRequest?.user?.login ?? null,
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
