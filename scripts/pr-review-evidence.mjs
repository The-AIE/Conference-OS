/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  resolveEquivalentHeads,
  treeModeIndex,
} from "./pr-review-carryover.mjs";
import {
  classifyPullRequestRisk,
  fetchPullRequestRiskContext,
  FULL_SHA_PATTERN,
} from "./pr-risk-classifier.mjs";

// Prior heads to test for carried-forward evidence, newest first. A pull request
// that has been reviewed at more heads than this is churning enough that the
// oldest reviews are not worth an API round trip.
const CARRYOVER_CANDIDATE_LIMIT = 5;

const GITHUB_ACTIONS_APP = Object.freeze({ id: 15368, slug: "github-actions" });
const OWNER_ATTESTATION_BASE_PREREQUISITES = Object.freeze([
  Object.freeze({ name: "quality", app: GITHUB_ACTIONS_APP }),
  Object.freeze({ name: "build-e2e-required", app: GITHUB_ACTIONS_APP }),
  Object.freeze({ name: "DCO", app: GITHUB_ACTIONS_APP }),
]);
const OWNER_ATTESTATION_SCHEMA_PREREQUISITE = Object.freeze({
  name: "Neon schema rehearsal",
  prefix: "Neon schema rehearsal / ",
  app: GITHUB_ACTIONS_APP,
});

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

function matchingTrustedCheckIdentity(check, provider, acceptedHeads) {
  return (
    check?.name === provider.checkName &&
    Number(check?.app?.id) === Number(provider.appId) &&
    check?.app?.slug === provider.appSlug &&
    acceptedHeads.has(normalize(check?.head_sha))
  );
}

function trustedCommentEvidence(comment, provider, acceptedHeads) {
  const evidence = parseEvidenceBlock(comment?.body, "review-evidence:v1");
  return evidence &&
    acceptedHeads.has(evidence.headSha) &&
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

function newestCheckRun(checks) {
  return [...checks].sort((left, right) => {
    const leftId = Number(left?.id);
    const rightId = Number(right?.id);
    if (
      Number.isFinite(leftId) &&
      Number.isFinite(rightId) &&
      leftId !== rightId
    ) {
      return rightId - leftId;
    }
    for (const field of [
      "started_at",
      "created_at",
      "completed_at",
      "updated_at",
    ]) {
      const leftTimestamp = Date.parse(left?.[field] ?? "");
      const rightTimestamp = Date.parse(right?.[field] ?? "");
      if (
        Number.isFinite(leftTimestamp) &&
        Number.isFinite(rightTimestamp) &&
        leftTimestamp !== rightTimestamp
      ) {
        return rightTimestamp - leftTimestamp;
      }
    }
    return 0;
  })[0];
}

export function evaluateOwnerAttestationPrerequisites({
  headSha,
  classification,
  checks = [],
}) {
  const normalizedHead = normalize(headSha);
  if (!FULL_SHA_PATTERN.test(normalizedHead)) {
    return {
      pass: false,
      status: "failure",
      reason:
        "owner-attestation prerequisite evaluation requires a full exact-head SHA",
    };
  }

  const prerequisites = [
    ...OWNER_ATTESTATION_BASE_PREREQUISITES,
    ...(Array.isArray(classification?.schemaFiles) &&
    classification.schemaFiles.length > 0
      ? [OWNER_ATTESTATION_SCHEMA_PREREQUISITE]
      : []),
  ];
  const blockers = prerequisites.flatMap((prerequisite) => {
    let matching = checks.filter(
      (check) =>
        (check?.name === prerequisite.name ||
          (prerequisite.prefix && check?.name?.startsWith(prerequisite.prefix))) &&
        normalize(check?.head_sha) === normalizedHead &&
        Number(check?.app?.id) === prerequisite.app.id &&
        check?.app?.slug === prerequisite.app.slug
    );
    if (
      prerequisite.prefix &&
      matching.some((check) => check.name?.startsWith(prerequisite.prefix))
    ) {
      matching = matching.filter((check) =>
        check.name?.startsWith(prerequisite.prefix)
      );
    }
    if (matching.length === 0) return [`${prerequisite.name}=missing`];
    const latestByName = new Map();
    for (const check of matching) {
      const current = latestByName.get(check.name);
      latestByName.set(check.name, newestCheckRun([current, check].filter(Boolean)));
    }
    return [...latestByName.values()].flatMap((latest) => {
      const status = normalize(latest.status);
      const conclusion = normalize(latest.conclusion);
      if (status !== "completed") {
        return [`${latest.name}=${status || "pending"}`];
      }
      return conclusion === "success"
        ? []
        : [`${latest.name}=${conclusion || "unknown"}`];
    });
  });

  return blockers.length > 0
    ? {
        pass: false,
        status: "failure",
        reason: `owner attestation cannot apply to ${normalizedHead}: exact-head prerequisites are not green (${blockers.join(", ")})`,
      }
    : {
        pass: true,
        status: "success",
        reason: `owner-attestation prerequisites are green for ${normalizedHead}`,
      };
}

function latestTrustedCheck(checks, provider, acceptedHeads, headSha) {
  function candidateFrom(pool) {
    const candidate = newest(pool.map((item) => ({ item })));
    if (!candidate) return null;
    return {
      ...candidate,
      provider,
      reviewedHead: normalize(candidate.item?.head_sha),
      result:
        normalize(candidate.item?.status) === "completed" &&
        normalize(candidate.item?.conclusion) === "success"
          ? "pass"
          : normalize(candidate.item?.status) === "completed"
            ? "fail"
            : "pending",
    };
  }

  const exactHead = new Set(
    [headSha].filter((sha) => FULL_SHA_PATTERN.test(sha))
  );
  const current = checks.filter((check) =>
    matchingTrustedCheckIdentity(check, provider, exactHead)
  );
  if (current.length > 0) {
    return candidateFrom(current);
  }
  const carried = checks.filter((check) =>
    matchingTrustedCheckIdentity(check, provider, acceptedHeads)
  );
  return candidateFrom(carried);
}

function latestTrustedComment(comments, provider, acceptedHeads, headSha) {
  function candidatesFor(headSet) {
    return comments.flatMap((item) => {
      const evidence = trustedCommentEvidence(item, provider, headSet);
      return evidence
        ? [{ item, result: evidence.result, reviewedHead: evidence.headSha }]
        : [];
    });
  }

  const exactHead = new Set(
    [headSha].filter((sha) => FULL_SHA_PATTERN.test(sha))
  );
  const current = candidatesFor(exactHead);
  const candidates =
    current.length > 0 ? current : candidatesFor(acceptedHeads);
  const candidate = newest(candidates);
  return candidate ? { ...candidate, provider } : null;
}

function latestTrustedDevinReview(
  reviews,
  reviewComments,
  provider,
  headSha
) {
  const exactHead = new Set(
    [headSha].filter((sha) => FULL_SHA_PATTERN.test(sha))
  );
  // GitHub's pull-request review payloads for Devin Review currently carry
  // `performed_via_github_app: null`, so the review path authenticates the
  // configured `[bot]` login together with GitHub's `user.type: "Bot"`.
  // Ordinary users cannot claim that `[bot]` login. Inline comments retain the
  // stronger App id/slug check because GitHub populates it on that endpoint.
  const authenticatedReview = (review) =>
    exactHead.has(normalize(review?.commit_id)) &&
    normalize(review?.user?.login) === normalize(provider.actor) &&
    review?.user?.type === "Bot";
  const authenticatedComment = (comment) =>
    exactHead.has(normalize(comment?.commit_id)) &&
    normalize(comment?.user?.login) === normalize(provider.actor) &&
    Number(comment?.performed_via_github_app?.id) === Number(provider.appId) &&
    comment?.performed_via_github_app?.slug === provider.appSlug;
  const blockingComment = reviewComments.find(
    (comment) => authenticatedComment(comment)
  );
  if (blockingComment) {
    return {
      item: blockingComment,
      result: "fail",
      reviewedHead: headSha,
      provider,
      source: "devin-review",
    };
  }
  const candidates = reviews
    .filter(authenticatedReview)
    .flatMap((review) => {
      const state = normalize(review?.state);
      if (state === "approved" || state === "changes_requested") {
        return [
          {
            item: review,
            result: state === "approved" ? "pass" : "fail",
            reviewedHead: headSha,
            provider,
            source: "devin-review",
          },
        ];
      }
      return [];
    });
  return newest(candidates);
}

// A provider configured with `requireDistinctImplementer` may only review work
// it did not produce. Independence is measured against authenticated GitHub
// fields — the pull request's author account and the accounts GitHub attributes
// the head commit to — never against PR prose. Providers without the flag keep
// their prior behavior: the ChatGPT Codex Connector comments under the owner's
// own account, which is also the account most head commits resolve to, so this
// comparison cannot express its independence and must not be applied to it.
//
// Carried evidence is measured against the implementers of the head it actually
// reviewed as well as the current one. Otherwise a separation-bound provider
// could implement head A, review head A, and have a *different* identity rebase
// A into head B: at B the provider looks distinct from the current implementer,
// and its own self-review of A would carry forward.
//
// A provider configured with `vendor` is an agent that reviews under an account
// it shares with the work it reviews (both the Claude and the ChatGPT Codex
// apps comment as the owner), so a login comparison cannot tell reviewer from
// implementer. Its independence is measured by vendor instead: every commit in
// the pull request must name who wrote it in an `Agent-Vendor` trailer, and
// none may name this provider's vendor. A commit with no trailer leaves the
// implementer unresolved, which never satisfies the gate.
function implementerSeparation(
  provider,
  {
    pullRequestAuthor,
    headCommitActors,
    reviewedHeadActors,
    implementerVendors,
    // `undefined` when the evidence is for the exact current head. For carried
    // evidence: the vendors that wrote the head the provider actually
    // reviewed, or `null` when that history could not be resolved.
    reviewedHeadVendors,
    result,
  }
) {
  if (typeof provider?.vendor === "string" && provider.vendor.length > 0) {
    const vendor = normalize(provider.vendor);
    const resolved = (vendors) =>
      Array.isArray(vendors) && vendors.length > 0
        ? vendors.map(normalize)
        : null;
    const current = resolved(implementerVendors);
    if (reviewedHeadVendors === undefined) {
      if (!current) return "unresolved";
      return current.includes(vendor) ? "self" : "distinct";
    }
    // Carried evidence is judged against who wrote the head it was posted on.
    // The trailers of the current head can be rewritten without changing the
    // reviewed content, so they alone must never turn a review of the
    // provider's own work into an independent PASS, or an independent FAIL into
    // a self-review that no longer counts.
    const historical = resolved(reviewedHeadVendors);
    if (!historical) return "unresolved";
    if (historical.includes(vendor)) return "self";
    if (result === "fail") return "distinct";
    // A carried PASS must also be independent of the current head's authors.
    if (!current) return "unresolved";
    return current.includes(vendor) ? "self" : "distinct";
  }
  if (provider?.requireDistinctImplementer !== true) return "unenforced";
  // `null` means the caller could not resolve who produced the reviewed head, so
  // independence from that implementer cannot be proven.
  if (reviewedHeadActors === null) return "unresolved";
  const implementers = [
    pullRequestAuthor,
    ...(headCommitActors ?? []),
    ...(reviewedHeadActors ?? []),
  ]
    .filter((login) => typeof login === "string" && login.length > 0)
    .map(normalize);
  if (implementers.length === 0) return "unresolved";
  return implementers.includes(normalize(provider.actor)) ? "self" : "distinct";
}

const AGENT_VENDOR_TRAILER = /^Agent-Vendor:[ \t]+([a-z0-9][a-z0-9._-]{0,31})[ \t]*$/gim;
const TRAILER_LINE = /^(?:[A-Za-z0-9][A-Za-z0-9-]*:[ \t]+\S.*|[ \t]+\S.*)$/;
const AUTHOR_CREDIT_TRAILER = /^(?:Co-authored-by|Patch-Author):[ \t]+(.+)$/gim;
const CREDITED_AGENT_VENDORS = ["claude", "codex", "grok", "cursor", "devin", "gemini"];
// GitHub lists at most this many commits for a pull request. A longer history
// cannot be read in full, so its implementers are unresolved.
export const PULL_REQUEST_COMMIT_LIMIT = 250;

/**
 * Vendors that wrote a pull request, from the `Agent-Vendor` trailer of each
 * commit GitHub lists for it. Returns `null` when any commit names no vendor,
 * or when the list is missing, empty or truncated. A commit may carry several
 * trailers, for example when one agent applies another's patch. An agent named
 * in a `Co-authored-by` or `Patch-Author` line is counted as an author too.
 *
 * Only the commit message's final paragraph can be its trailer block, and only
 * when every line of it is a trailer, so an `Agent-Vendor` line quoted in the
 * body or among prose names nobody. Credits are read from
 * the whole message, because a credit can only add a vendor.
 *
 * One kind of commit is skipped: a merge whose committer is `web-flow` and
 * whose author is a GitHub App. An App can only produce that through the
 * update-branch API, which refuses a conflicting merge, so the commit adds no
 * content of its own. A `web-flow` merge authored by a user account may be a
 * conflict resolution written in the web editor, so it must carry a trailer
 * like any other commit.
 *
 * The trailer is written by the commit's author, so this is defense in depth
 * between cooperating agents, not a cryptographic identity boundary.
 */
export function implementerVendorsFromCommits(commits) {
  if (!Array.isArray(commits) || commits.length === 0) return null;
  if (commits.length >= PULL_REQUEST_COMMIT_LIMIT) return null;
  const vendors = new Set();
  for (const commit of commits) {
    const parents = Array.isArray(commit?.parents) ? commit.parents.length : 0;
    if (
      parents > 1 &&
      normalize(commit?.committer?.login) === "web-flow" &&
      commit?.author?.type === "Bot"
    ) {
      continue;
    }
    const message = String(commit?.commit?.message ?? "");
    const lastParagraph = message.trimEnd().split(/\r?\n[ \t]*\r?\n/).at(-1) ?? "";
    // Stricter than git: the paragraph is a trailer block only when every line
    // is a `Token: value` trailer or the indented continuation of one. A
    // paragraph that mixes prose with a quoted trailer names nobody.
    const trailerBlock = lastParagraph
      .split(/\r?\n/)
      .every((line) => TRAILER_LINE.test(line))
      ? lastParagraph
      : "";
    const found = [...trailerBlock.matchAll(AGENT_VENDOR_TRAILER)].map((match) =>
      normalize(match[1])
    );
    if (found.length === 0) return null;
    for (const vendor of found) vendors.add(vendor);
    // A credit line names a second author. When it names a known agent, that
    // agent also wrote this commit and may not review it. Credits only add
    // vendors: they never stand in for a missing Agent-Vendor trailer.
    for (const credit of message.matchAll(AUTHOR_CREDIT_TRAILER)) {
      const name = normalize(credit[1]);
      for (const vendor of CREDITED_AGENT_VENDORS) {
        if (new RegExp(`(^|[^a-z0-9])${vendor}([^a-z0-9]|$)`).test(name)) {
          vendors.add(vendor);
        }
      }
    }
  }
  return vendors.size > 0 ? [...vendors].sort() : null;
}

/**
 * The vendors that wrote a prior head, from GitHub's `base...sha` comparison.
 * Returns `null` unless the comparison lists every commit and ends at `sha`,
 * so a truncated or mismatched payload leaves that history unresolved.
 */
export function implementerVendorsFromCompare(compare, sha) {
  const commits = compare?.commits;
  if (!Array.isArray(commits) || commits.length === 0) return null;
  if (Number(compare?.total_commits) !== commits.length) return null;
  if (normalize(commits.at(-1)?.sha) !== normalize(sha)) return null;
  return implementerVendorsFromCommits(commits);
}

// GitHub's author_association is "OWNER" only when the commenter's account
// *is* the repository's owner — true while this repo lived under Mark's
// personal account, structurally impossible now that it's under The-AIE
// organization. On an org-owned repo an individual gets "MEMBER" regardless
// of their org role, including an actual Organization Owner (confirmed via
// GET /orgs/The-AIE/memberships/mrhinkle → role: "admin", GitHub's API name
// for the Owner role) — 2026-08-11, the day of the repo transfer, when this
// hard-coded "OWNER"-only check made every future owner-attestation
// permanently unsatisfiable. The real identity boundary here is the exact
// login match below (comment.user.login === ownerLogin, bound to Mark's
// OAuth-authenticated GitHub account) — author_association is defense in
// depth on top of that, not the primary check, so widening it to also
// accept "MEMBER" does not weaken who can attest, only which repo-ownership
// shape they're allowed to attest under.
const OWNER_ATTESTATION_ASSOCIATIONS = new Set(["OWNER", "MEMBER"]);

function ownerAttestationEvidence(comment, ownerLogin, headSha) {
  const evidence = parseEvidenceBlock(
    comment?.body,
    "owner-review-attestation:v1"
  );
  return (
    evidence?.headSha === headSha &&
    normalize(comment?.user?.login) === normalize(ownerLogin) &&
    OWNER_ATTESTATION_ASSOCIATIONS.has(comment?.author_association)
  )
    ? { item: comment, result: evidence.result }
    : null;
}

// Debugging aid for exactly the shape of incident that motivated it
// (2026-08-11): a comment whose login and head-sha both match, tagged with
// the right marker, still evaluates to `evidenceType: "none"` with no way to
// tell why from the check's own output — the previous incident took several
// rounds of log-spelunking to even learn the observed association value.
// Finds the newest owner-login-matching, correctly-marked, correct-head
// comment regardless of whether it passed, and reports the one field that
// decided the outcome: the association GitHub actually reported for it.
// `null` when no such near-miss exists (the ordinary "nobody has attested
// yet" case, not worth explaining).
function describeOwnerAttestationNearMiss(comments, ownerLogin, headSha) {
  const candidates = comments
    .filter((comment) => {
      const evidence = parseEvidenceBlock(
        comment?.body,
        "owner-review-attestation:v1"
      );
      return (
        evidence?.headSha === headSha &&
        normalize(comment?.user?.login) === normalize(ownerLogin)
      );
    })
    .sort((left, right) => evidenceTimestamp(right) - evidenceTimestamp(left));
  const nearest = candidates[0];
  if (!nearest || OWNER_ATTESTATION_ASSOCIATIONS.has(nearest.author_association)) {
    return null;
  }
  return `a comment from ${normalize(nearest.user?.login)} matching this head SHA exists (id ${nearest.id}) but its author_association was "${nearest.author_association}", not one of: ${[...OWNER_ATTESTATION_ASSOCIATIONS].join(", ")}`;
}

// #2139: a provider's declared capabilities bound what it may authorize. A
// routine-only reviewer's pass must not turn the status green on a schema or
// delegated Tier-C head; merge-on-green already enforced this at merge time,
// but the status itself must not report a false green. A provider with no
// capabilities list keeps its historical, unrestricted behaviour.
export function providerCapabilitiesCover(provider, classification) {
  const caps = provider?.capabilities;
  if (caps === undefined || caps === null) return true;
  if (!Array.isArray(caps)) return false;
  const required = [];
  if (classification?.schema === true) required.push("schema");
  if (classification?.tierC === true) required.push("tier-c-delegated");
  // A major-version bump is delegated risk (2026-10-05): the same
  // tier-c-delegated capability authorizes it.
  if (classification?.majorBump === true && !required.includes("tier-c-delegated")) {
    required.push("tier-c-delegated");
  }
  if (required.length === 0) {
    if (classification?.risk !== "routine") return false;
    required.push("routine");
  }
  return required.every((capability) => caps.includes(capability));
}

export function evaluateReviewEvidence({
  headSha,
  classification,
  checks = [],
  comments = [],
  reviews = [],
  reviewComments = [],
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
  // Prior head SHAs whose reviewed content the caller has *proven* identical to
  // the current head, and under which the base branch has not moved — see
  // `scripts/pr-review-carryover.mjs` for the rule and its limits. Trusted
  // provider evidence recorded against one of these heads still describes the
  // current head, so a clean rebase no longer discards a review. The default
  // (empty) keeps strict exact-head behavior for every existing caller.
  //
  // This deliberately does not extend to the owner-attestation path: that
  // path's #925 same-actor check is evaluated against the *current* head's
  // commit identity, and carrying an attestation across heads would compare an
  // attestation to commit identities it was never checked against.
  equivalentHeads = [],
  // `{ [sha]: string[] }` — the GitHub-resolved author/committer logins of each
  // equivalent head, so a separation-bound provider's independence is checked
  // against the implementer of the head it actually reviewed. A head missing
  // from this map resolves to `null` (unresolved) and cannot carry that
  // provider's evidence.
  equivalentHeadActors = {},
  // Vendors named by the `Agent-Vendor` trailers of every commit in the pull
  // request (see `implementerVendorsFromCommits`). `null` means they could not
  // be resolved, and a vendor-bound provider then proves no independence.
  implementerVendors = null,
  // `{ [sha]: string[] | null }` — the same vendors resolved for each
  // equivalent head from the commits it carried when it was reviewed (see
  // `implementerVendorsFromCompare`). A vendor-bound provider's carried
  // evidence is judged against this history; a head missing from the map is
  // unresolved.
  equivalentHeadVendors = {},
  // The trusted-base CLI computes this from authenticated GitHub Actions
  // check runs on the exact current head. `null` preserves historical behavior
  // for pure-function callers that do not wire this signal.
  ownerAttestationPrerequisites = null,
}) {
  const normalizedHead = normalize(headSha);
  if (!FULL_SHA_PATTERN.test(normalizedHead)) {
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "none",
      reason: "current pull-request head is not a full 40-character SHA",
    };
  }
  const acceptedHeads = new Set([
    normalizedHead,
    ...equivalentHeads
      .map(normalize)
      .filter((sha) => FULL_SHA_PATTERN.test(sha)),
  ]);
  const carriedFrom = (evidence) =>
    evidence.reviewedHead && evidence.reviewedHead !== normalizedHead
      ? evidence.reviewedHead
      : null;
  const ownerGated =
    classification?.ownerGated === true ||
    classification?.schema === true ||
    classification?.tierC === true ||
    classification?.majorBump === true;
  // The owner is out of the review loop. Control/agent-rule
  // files, secrets/billing, and schema/migrations no longer require the owner:
  // every head is cleared by a trusted provider whose capabilities cover the
  // classification (`schema` for schema heads, `tier-c-delegated` for Tier-C
  // and major bumps, `routine` otherwise). The classifier's ownerRequired /
  // tierCSensitive flags remain informational.
  const ownerRequired = false;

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
      status: "failure",
      required: true,
      evidenceType: "owner-rejection",
      evidenceId: String(ownerEvidence.item.id),
      reason: `owner rejected evidence for ${normalizedHead}`,
    };
  }
  // rejectOnlyReviewProviders use the same exact-head review/inline-comment
  // path as trustedReviewProviders, but only FAIL outcomes enter evaluation.
  // Their APPROVED/pass never satisfies the gate (owner intent: Devin findings
  // still block; Devin verdicts never green the status).
  const rejectOnlyReviewEvidence = (
    trustConfig.rejectOnlyReviewProviders ?? []
  ).map((provider) => {
    const evidence = latestTrustedDevinReview(
      reviews,
      reviewComments,
      provider,
      normalizedHead
    );
    return evidence?.result === "fail" ? evidence : null;
  });
  const trustedEvidence = [
    ...(trustConfig.trustedCheckProviders ?? []).map((provider) =>
      latestTrustedCheck(checks, provider, acceptedHeads, normalizedHead)
    ),
    ...(trustConfig.trustedCommentProviders ?? []).map((provider) =>
      latestTrustedComment(comments, provider, acceptedHeads, normalizedHead)
    ),
    ...(trustConfig.trustedReviewProviders ?? []).map((provider) =>
      latestTrustedDevinReview(
        reviews,
        reviewComments,
        provider,
        normalizedHead
      )
    ),
    ...rejectOnlyReviewEvidence,
  ]
    .filter(Boolean)
    .map((evidence) => {
      const reviewedHead = normalize(evidence.reviewedHead);
      const carried = reviewedHead && reviewedHead !== normalizedHead;
      return {
        ...evidence,
        separation: implementerSeparation(evidence.provider, {
          pullRequestAuthor,
          headCommitActors,
          implementerVendors,
          result: evidence.result,
          reviewedHeadVendors: carried
            ? (equivalentHeadVendors?.[reviewedHead] ?? null)
            : undefined,
          reviewedHeadActors: carried
            ? Array.isArray(equivalentHeadActors?.[reviewedHead]) &&
                equivalentHeadActors[reviewedHead].length > 0
              ? equivalentHeadActors[reviewedHead]
              : null
            : [],
        }),
      };
    });
  const independent = (evidence) =>
    evidence.separation === "unenforced" || evidence.separation === "distinct";
  // A FAIL from a vendor-bound provider fails closed when authorship cannot be
  // resolved, on the exact head or carried: it is ignored only when the
  // commits prove the reviewer wrote the work. Otherwise an untagged commit or
  // a failed commit-list read would let another reviewer's PASS outvote it.
  const vendorFailUnresolved = (evidence) =>
    evidence.result === "fail" &&
    evidence.separation === "unresolved" &&
    typeof evidence.provider?.vendor === "string" &&
    evidence.provider.vendor.length > 0;
  const trustedRejection = trustedEvidence.find(
    (evidence) =>
      evidence.result === "fail" &&
      (independent(evidence) || vendorFailUnresolved(evidence))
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
    const carried = carriedFrom(trustedRejection);
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "trusted-rejection",
      evidenceId: String(trustedRejection.item.id),
      reason: carried
        ? `trusted provider rejected ${carried}, whose reviewed content is unchanged at ${normalizedHead}`
        : `trusted provider rejected evidence for ${normalizedHead}`,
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
  let ownerPrerequisitesRejected = false;
  if (ownerEvidence?.result === "pass") {
    if (headCommitActors === null) {
      // Caller did not wire commit-identity data at all; unchanged prior
      // behavior for every pre-existing call site of this pure function.
      if (ownerAttestationPrerequisites?.pass === false) {
        ownerPrerequisitesRejected = true;
      } else {
        return {
          pass: true,
          status: "success",
          required: true,
          evidenceType: "owner-attestation",
          evidenceId: String(ownerEvidence.item.id),
          capabilities: null,
          authorizedBy: "owner",
          reason: `owner attestation applies to ${normalizedHead}`,
        };
      }
    } else {
      const commenterLogin = normalize(ownerEvidence.item?.user?.login);
      const normalizedActors = headCommitActors.map(normalize);
      const selfPushed = normalizedActors.includes(commenterLogin);
      const unresolved = normalizedActors.length === 0;
      if (!selfPushed && !unresolved) {
        if (ownerAttestationPrerequisites?.pass === false) {
          ownerPrerequisitesRejected = true;
        } else {
          return {
            pass: true,
            status: "success",
            required: true,
            evidenceType: "owner-attestation",
            evidenceId: String(ownerEvidence.item.id),
            capabilities: null,
            authorizedBy: "owner",
            reason: `owner attestation applies to ${normalizedHead}`,
          };
        }
      } else {
        ownerSelfPushRejected = true;
        ownerSelfPushUnresolved = unresolved;
      }
    }
  }

  const trustedCheck = trustedEvidence.find(
    (evidence) =>
      evidence.result === "pass" &&
      independent(evidence) &&
      providerCapabilitiesCover(evidence.provider, classification) &&
      "head_sha" in evidence.item
  );
  if (trustedCheck && !ownerRequired) {
    const carried = carriedFrom(trustedCheck);
    return {
      pass: true,
      status: "success",
      required: true,
      evidenceType: carried ? "trusted-check-carried" : "trusted-check",
      evidenceId: String(trustedCheck.item.id ?? trustedCheck.item.name),
      capabilities: trustedCheck.provider?.capabilities ?? null,
      authorizedBy: "provider",
      separation: trustedCheck.separation,
      carriedFrom: carried ?? undefined,
      reason: carried
        ? `trusted provider check passed ${carried}, whose reviewed content is unchanged at ${normalizedHead}`
        : `trusted provider check passed for ${normalizedHead}`,
    };
  }

  const trustedComment = trustedEvidence.find(
    (evidence) =>
      evidence.result === "pass" &&
      independent(evidence) &&
      providerCapabilitiesCover(evidence.provider, classification) &&
      !("head_sha" in evidence.item)
  );
  if (trustedComment && !ownerRequired) {
    const carried = carriedFrom(trustedComment);
    return {
      pass: true,
      status: "success",
      required: true,
      evidenceType: carried
        ? `${trustedComment.source ?? "trusted-comment"}-carried`
        : trustedComment.source ?? "trusted-comment",
      evidenceId: String(trustedComment.item.id),
      capabilities: trustedComment.provider?.capabilities ?? null,
      authorizedBy: "provider",
      separation: trustedComment.separation,
      carriedFrom: carried ?? undefined,
      reason: carried
        ? `trusted provider evidence passed ${carried}, whose reviewed content is unchanged at ${normalizedHead}`
        : `trusted provider evidence passed for ${normalizedHead}`,
    };
  }

  if (selfReview) {
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "provider-self-review-rejected",
      evidenceId: String(selfReview.item.id),
      separation: selfReview.separation,
      reason:
        selfReview.separation === "unresolved"
          ? `evidence for ${normalizedHead} from ${normalize(selfReview.provider.actor)} cannot be trusted: the pull-request author, the current head commit, or the head this evidence actually reviewed did not resolve to any account, so this provider's independence from the implementer cannot be confirmed`
          : `evidence for ${normalizedHead} was posted by ${normalize(selfReview.provider.actor)}, the account that authored this pull request or its head commit — a provider cannot review its own work`,
    };
  }

  if (ownerSelfPushRejected) {
    const ownerOnlyReason = ownerRequired
      ? ""
      : "; a trusted-provider review for this exact head SHA still satisfies the gate";
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "owner-self-push-rejected",
      evidenceId: String(ownerEvidence.item.id),
      reason: ownerSelfPushUnresolved
        ? `owner attestation for ${normalizedHead} cannot be trusted: GitHub could not resolve the current head commit's author/committer to any account, so this attestation's independence from whoever pushed it cannot be confirmed (#925)${ownerOnlyReason}`
        : `owner attestation for ${normalizedHead} was posted by ${normalize(ownerEvidence.item?.user?.login)}, an account GitHub also attributes this head commit to (author or committer) — a worker cannot attest its own push under the shared owner credential (#925)${ownerOnlyReason}`,
    };
  }

  if (ownerPrerequisitesRejected) {
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "owner-prerequisites-not-green",
      evidenceId: String(ownerEvidence.item.id),
      reason: ownerAttestationPrerequisites.reason,
    };
  }

  // Absent evidence is the normal opening state of every pull request, not a
  // fault: nobody has reviewed this head yet. Reporting it as `pending` rather
  // than `failure` still blocks merge under branch protection, while keeping a
  // red mark on this context meaningful — a red `review-evidence` now means a
  // reviewer said no, or evidence could not be trusted. Before this split, 95
  // of the last 100 failed workflow runs on the repository were this state.
  const nearMiss = describeOwnerAttestationNearMiss(
    comments,
    ownerLogin,
    normalizedHead
  );
  const baseReason = ownerGated
    ? ownerRequired
      ? "awaiting explicit owner attestation for the current head SHA; owner-gated risk is authorized by Mark only (trusted-provider review does not satisfy agent-rule/control-plane, secrets/billing, or schema/migration gates — see docs/runbooks/merge-cadence.md)"
      : "awaiting trusted-provider evidence or an owner attestation for the current head SHA; delegated risk (schema, Tier-C including the former sensitive carve-outs, or a major-version bump) requires a provider review whose capabilities cover it (schema / tier-c-delegated); the owner is not required — see docs/runbooks/merge-cadence.md"
    : "awaiting trusted-provider evidence or explicit owner attestation for the current head SHA";
  return {
    pass: false,
    status: "pending",
    required: true,
    evidenceType: "none",
    reason: nearMiss ? `${baseReason} — ${nearMiss}` : baseReason,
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
    // `pending` (nobody has reviewed this head yet) is reported separately from
    // `failure` (a reviewer said no, or evidence could not be trusted). Both
    // block merge; only one deserves a red mark.
    `status=${result.status}`,
    `evidence_type=${result.evidenceType}`,
    `carried_from=${result.carriedFrom ?? ""}`,
    `reason=${reason}`,
  ];
}

// Candidate prior heads are read only from evidence blocks posted by an identity
// the trust config or the owner gate would actually honor. Any account can write
// a SHA into a comment; sourcing candidates from arbitrary comments would let a
// stranger spend this job's API budget on comparisons that can never satisfy the
// gate anyway.
export function priorReviewedHeads({
  comments,
  checks = [],
  headSha,
  ownerLogin,
  trustConfig = {},
  limit = CARRYOVER_CANDIDATE_LIMIT,
}) {
  const normalizedHead = normalize(headSha);
  const trustedActors = new Set(
    [
      ...(trustConfig.trustedCommentProviders ?? []).map(
        (provider) => provider.actor
      ),
      ownerLogin,
    ]
      .filter((actor) => typeof actor === "string" && actor.length > 0)
      .map(normalize)
  );
  const candidates = [];
  for (const comment of [...comments].sort(
    (left, right) => evidenceTimestamp(right) - evidenceTimestamp(left)
  )) {
    if (!trustedActors.has(normalize(comment?.user?.login))) continue;
    for (const marker of [
      "review-evidence:v1",
      "owner-review-attestation:v1",
    ]) {
      const evidence = parseEvidenceBlock(comment?.body, marker);
      if (evidence && evidence.headSha !== normalizedHead) {
        candidates.push(evidence.headSha);
      }
    }
  }
  // Check-sourced candidates are filtered by configured provider identity for the
  // same reason: an unrelated check run's head SHA would otherwise consume one of
  // the bounded candidate slots ahead of a genuine prior review.
  for (const provider of trustConfig.trustedCheckProviders ?? []) {
    for (const check of checks) {
      const sha = normalize(check?.head_sha);
      if (
        check?.name === provider.checkName &&
        Number(check?.app?.id) === Number(provider.appId) &&
        check?.app?.slug === provider.appSlug &&
        FULL_SHA_PATTERN.test(sha) &&
        sha !== normalizedHead
      ) {
        candidates.push(sha);
      }
    }
  }
  return [...new Set(candidates)].slice(0, limit);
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

  const [pullRequest, riskContext, comments, reviews, reviewComments, trustConfig] =
    await Promise.all([
      ghJson([`repos/${args.repo}/pulls/${args.pullNumber}`]),
      fetchPullRequestRiskContext(args.repo, args.pullNumber, args.expectedHead),
      ghPages(
        `repos/${args.repo}/issues/${args.pullNumber}/comments?per_page=100`
      ),
      ghPages(
        `repos/${args.repo}/pulls/${args.pullNumber}/reviews?per_page=100`
      ),
      ghPages(
        `repos/${args.repo}/pulls/${args.pullNumber}/comments?per_page=100`
      ),
      readFile(args.trustConfig, "utf8").then(JSON.parse),
    ]);
  const headSha = requireExpectedHead(
    pullRequest?.head?.sha,
    args.expectedHead
  );
  const [checks, headCommit, pullRequestCommits] = await Promise.all([
    ghPages(
      `repos/${args.repo}/commits/${headSha}/check-runs?per_page=100`
    ).then((pages) => pages.flatMap((page) => page.check_runs ?? [page])),
    ghJson([`repos/${args.repo}/commits/${headSha}`]),
    ghPages(
      `repos/${args.repo}/pulls/${args.pullNumber}/commits?per_page=100`
    ).catch(() => null),
  ]);
  // The list must end at the head this run evaluates. A push between the two
  // reads leaves the implementers unresolved rather than describing another head.
  const implementerVendors =
    normalize(pullRequestCommits?.at(-1)?.sha) === headSha
      ? implementerVendorsFromCommits(pullRequestCommits)
      : null;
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
  const ownerAttestationPrerequisites = evaluateOwnerAttestationPrerequisites({
    headSha,
    classification,
    checks,
  });
  const { equivalentHeads, decisions } = await resolveEquivalentHeads({
    baseRef: pullRequest?.base?.ref ?? null,
    headSha,
    candidateShas: priorReviewedHeads({
      comments,
      checks,
      headSha,
      ownerLogin: args.owner,
      trustConfig,
    }),
    fetchCompare: (basish, headish) =>
      ghJson([
        `repos/${args.repo}/compare/${basish}...${headish}`,
      ]).catch(() => null),
    // The compare payload carries no file modes, so equivalence is proven against
    // each head's git tree as well. A truncated tree yields null and blocks
    // carryover rather than comparing an incomplete path set.
    fetchTreeIndex: (sha) =>
      ghJson([`repos/${args.repo}/git/trees/${sha}?recursive=1`])
        .then(treeModeIndex)
        .catch(() => null),
  });
  // Who produced each head whose review may carry forward — the same
  // GitHub-resolved author/committer accounts used for the current head, so a
  // separation-bound provider cannot inherit a review of its own work.
  const equivalentHeadActors = Object.fromEntries(
    await Promise.all(
      equivalentHeads.map(async (sha) => {
        const commit = await ghJson([`repos/${args.repo}/commits/${sha}`]).catch(
          () => null
        );
        if (!commit) return [sha, null];
        const actors = [commit?.author?.login, commit?.committer?.login].filter(
          (login) => typeof login === "string" && login.length > 0
        );
        return [sha, actors.length > 0 ? actors : null];
      })
    )
  );
  // Which vendors wrote each of those heads, read from the commits the head
  // carried when it was reviewed rather than from the current head's trailers.
  const equivalentHeadVendors = Object.fromEntries(
    await Promise.all(
      equivalentHeads.map(async (sha) => [
        sha,
        implementerVendorsFromCompare(
          await ghJson([
            `repos/${args.repo}/compare/${pullRequest?.base?.ref}...${sha}`,
          ]).catch(() => null),
          sha
        ),
      ])
    )
  );
  const result = evaluateReviewEvidence({
    headSha,
    classification,
    checks,
    comments,
    reviews,
    reviewComments,
    ownerLogin: args.owner,
    trustConfig,
    headCommitActors,
    pullRequestAuthor: pullRequest?.user?.login ?? null,
    equivalentHeads,
    equivalentHeadActors,
    equivalentHeadVendors,
    implementerVendors,
    ownerAttestationPrerequisites,
  });

  if (args.githubOutput) {
    await appendFile(
      args.githubOutput,
      `${githubOutputLines({ headSha, classification, result }).join("\n")}\n`
    );
  }
  process.stdout.write(
    `${JSON.stringify({ headSha, classification, carryover: decisions, ...result })}\n`
  );
  // Only a substantive failure fails this job. `pending` — nobody has reviewed
  // the current head yet — is published as a pending commit status, which blocks
  // merge just as effectively without reporting a fault.
  if (result.status === "failure") process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`PR review evidence failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
