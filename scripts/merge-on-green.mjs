/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  resolveEquivalentHeads,
  treeModeIndex,
} from "./pr-review-carryover.mjs";
import {
  evaluateOwnerAttestationPrerequisites,
  evaluateReviewEvidence,
  priorReviewedHeads,
  implementerVendorsFromCommits,
  implementerVendorsFromCompare,
} from "./pr-review-evidence.mjs";
import {
  classifyPullRequestRisk,
  fetchPullRequestRiskContext,
} from "./pr-risk-classifier.mjs";

const execFileAsync = promisify(execFile);

const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

// Merging is only attempted once every gate a merge captain reads by hand is
// green. These names must all be present and successful on the head commit;
// a check that has not reported yet is not a pass, so an absent name blocks.
export const REQUIRED_CHECK_NAMES = [
  "DCO",
  "quality",
  "dependencies",
  "secrets",
  "build-e2e-required",
  "Agent quality sensors (spec todo + test integrity)",
];

// The machine review gate. It is a plain commit status published by the
// evaluator workflow. `main` protection requires it today, but protection is
// configuration an admin can change without touching this repository, so an
// unattended captain verifies it directly instead of trusting the merge API to
// refuse. See docs/runbooks/merge-cadence.md.
export const REVIEW_EVIDENCE_CONTEXT = "review-evidence";

export const ROUTINE_LABEL = "routine";
export const OWNER_GATE_LABEL_PREFIX = "owner-gate";

export const MANIFEST_PATH = "package.json";

// The attester is a person, not the GitHub repository owner. After the
// 2026-08-11 transfer to The-AIE, `repo.split("/")[0]` is the org login and
// would silently lock out every genuine owner attestation from `mrhinkle`.
// The required-check workflow already encodes that attester as OWNER_LOGIN;
// merge-on-green reads the same value instead of re-deriving it from the
// repo name. Keep the regex tight: a missing or unparseable assignment must
// fail closed, not fall back to the org login.
export const REQUIRED_CHECK_WORKFLOW_PATH = new URL(
  "../.github/workflows/pr-review-evidence.yml",
  import.meta.url
);

const MERGEABLE_STATES = new Set(["clean", "unstable"]);

// Every source the shared evaluator reads. The status job reads pull-request
// reviews and inline review comments; the captain has to read them too, or a
// review provider's approval is invisible here and the captain reports
// "awaiting evidence" on a head whose status is green.
export function reviewEvidenceEndpoints(repo, pullNumber) {
  return {
    comments: `repos/${repo}/issues/${pullNumber}/comments?per_page=100`,
    reviews: `repos/${repo}/pulls/${pullNumber}/reviews?per_page=100`,
    reviewComments: `repos/${repo}/pulls/${pullNumber}/comments?per_page=100`,
  };
}

export function evaluateMergeReviewEvidence(args) {
  const checks = Array.isArray(args.checks) ? args.checks : [];
  const evidence = evaluateReviewEvidence({
    ...args,
    checks,
    ownerAttestationPrerequisites: evaluateOwnerAttestationPrerequisites({
      headSha: args.headSha,
      classification: args.classification,
      checks,
    }),
  });
  // Keep the shared gate intact. This additional merge-only evaluation must
  // authenticate an independent reviewer through the same evaluator and policy,
  // without another provider, owner attestation, or carried head satisfying it.
  // Any comment provider marked `independentReviewer` in the trust file may
  // supply it, so one reviewer being offline does not stop the queue. Each must
  // still be proven distinct from the implementer, by account or by vendor.
  // Each independent reviewer is evaluated on its own, so one reviewer's
  // incomplete or self-authored comment cannot hide another's valid review. A
  // `result: fail` marker already fails the shared gate above. A reviewer whose
  // marker says pass but whose verdict line says anything else has not passed
  // the head either, and another reviewer's PASS must not outvote it.
  const independentReviewers = (args.trustConfig?.trustedCommentProviders ?? [])
    .filter((provider) => provider.independentReviewer === true)
    .map((provider) => {
      const independent = evaluateReviewEvidence({
        ...args,
        checks: [],
        reviews: [],
        reviewComments: [],
        ownerLogin: null,
        equivalentHeads: [],
        equivalentHeadActors: {},
        trustConfig: { trustedCommentProviders: [provider] },
      });
      const comment = (args.comments ?? []).find(
        (item) => String(item.id) === independent.evidenceId
      );
      // The existing publisher includes a verdict per reviewer. Every explicit
      // verdict must pass; a pass marker alone does not establish that verdict.
      const verdicts = [
        ...String(comment?.body ?? "").matchAll(/^\s*VERDICT:\s*([^\r\n]*)/gim),
      ];
      const eligible =
        independent.pass === true &&
        independent.evidenceType === "trusted-comment" &&
        independent.separation === "distinct";
      const allPass = verdicts.every((match) => normalize(match[1]) === "pass");
      // A reviewer whose independence could not be resolved (an untagged
      // commit, an unreadable commit list) has not been shown to have written
      // the work, so its contrary verdict still holds the head.
      const unresolved =
        independent.evidenceType === "provider-self-review-rejected" &&
        independent.separation === "unresolved";
      return {
        pass: eligible && verdicts.length > 0 && allPass,
        // A review of the reviewer's own work is not evidence either way, so
        // only a proven self-review's contrary verdict is set aside.
        objects: (eligible || unresolved) && verdicts.length > 0 && !allPass,
      };
    });
  const independentPass =
    independentReviewers.some((reviewer) => reviewer.pass) &&
    !independentReviewers.some((reviewer) => reviewer.objects);
  return {
    ...evidence,
    independentReview: {
      pass: independentPass,
      headSha: normalize(args.headSha),
    },
  };
}

export function ownerLoginFromRequiredCheckWorkflow(workflowText) {
  const match = /^\s*OWNER_LOGIN:\s*([A-Za-z0-9-]+)\s*$/m.exec(
    String(workflowText ?? "")
  );
  if (!match) {
    throw new Error(
      "required-check workflow is missing OWNER_LOGIN; owner attestation cannot be evaluated"
    );
  }
  return match[1];
}

// A major dependency bump is owner-gated, but the shared classifier can only
// infer one from the `owner-gate-major-bump` label, which a triage actor can
// remove. The captain derives it from the manifests at the two pinned SHAs
// instead, so no label edit can turn a major bump routine.
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function majorOf(range) {
  const match = /^[^\d]*(\d+)\./.exec(String(range ?? "").trim());
  return match ? match[1] : null;
}

// `null` for either manifest means "could not be read or parsed", which callers
// treat as unproven rather than safe.
export function manifestMajorBumps(baseManifest, headManifest) {
  if (!baseManifest || !headManifest) return null;
  const bumps = [];
  for (const section of DEPENDENCY_SECTIONS) {
    const before = baseManifest[section] ?? {};
    const after = headManifest[section] ?? {};
    for (const name of Object.keys(after)) {
      if (!(name in before) || before[name] === after[name]) continue;
      const [from, to] = [majorOf(before[name]), majorOf(after[name])];
      // An unparseable range that changed is not provably minor either.
      if (from === null || to === null || from !== to) {
        bumps.push(`${name} ${before[name]} -> ${after[name]}`);
      }
    }
  }
  return bumps;
}

const WORKFLOW_DIR = ".github/workflows";
const WORKFLOW_SUFFIXES = [".yml", ".yaml"];

function isWorkflowPath(path) {
  const lower = normalize(path);
  return (
    lower.startsWith(`${WORKFLOW_DIR}/`) &&
    WORKFLOW_SUFFIXES.some((suffix) => lower.endsWith(suffix))
  );
}

function parseActionRef(uses) {
  const at = uses.lastIndexOf("@");
  if (at <= 0) return null;
  const coordinate = uses.slice(0, at).trim();
  const ref = uses.slice(at + 1).trim();
  if (coordinate.startsWith("./") || coordinate.startsWith("docker://")) {
    return null;
  }
  if (coordinate.length === 0 || ref.length === 0) return null;
  return { coordinate, ref };
}

function parseWorkflowActionRefs(content) {
  const refs = [];
  if (typeof content !== "string") return refs;
  for (const match of content.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) {
    const uses = match[1].replace(/^["']|["']$/g, "");
    const parsed = parseActionRef(uses);
    if (parsed) refs.push(parsed);
  }
  return refs;
}

function actionMajorCategory(ref) {
  if (FULL_SHA_PATTERN.test(ref)) return "sha";
  const match = /^v?(\d+)(?:[.\-_]|$)/.exec(ref);
  if (match) return Number(match[1]);
  return "mutable";
}

// `null` when any changed workflow file could not be read. A workflow that pins
// every action to a full 40-character SHA is treated as immutable; a change to
// a different SHA is not a semver major. Any change to/from a branch or any
// change of semver major is owner-gated because the shared classifier cannot
// derive action severity from labels alone.
export function workflowMajorBumps(workflowFiles) {
  if (!Array.isArray(workflowFiles)) return null;
  const bumps = [];
  for (const { filename, baseContent, headContent } of workflowFiles) {
    if (typeof baseContent !== "string" || typeof headContent !== "string") {
      return null;
    }
    const baseActions = new Map();
    for (const { coordinate, ref } of parseWorkflowActionRefs(baseContent)) {
      baseActions.set(coordinate, ref);
    }
    const headActions = new Map();
    for (const { coordinate, ref } of parseWorkflowActionRefs(headContent)) {
      headActions.set(coordinate, ref);
    }
    for (const [coordinate, headRef] of headActions) {
      const baseRef = baseActions.get(coordinate);
      if (baseRef === headRef) continue;
      const baseMajor =
        baseRef === undefined ? undefined : actionMajorCategory(baseRef);
      const headMajor = actionMajorCategory(headRef);
      // A pinned SHA is considered immutable and may follow any previous ref.
      if (headMajor === "sha") continue;
      if (baseMajor === undefined) {
        if (headMajor === "mutable") {
          bumps.push(`${filename}: ${coordinate}@${headRef} (new mutable action)`);
        }
        continue;
      }
      if (typeof headMajor === "number") {
        if (
          baseMajor === "sha" ||
          baseMajor === "mutable" ||
          baseMajor !== headMajor
        ) {
          bumps.push(`${filename}: ${coordinate} ${baseRef} -> ${headRef}`);
        }
        continue;
      }
      bumps.push(`${filename}: ${coordinate} ${baseRef} -> ${headRef}`);
    }
  }
  return bumps;
}

async function fileContentAt(repo, sha, path) {
  try {
    const blob = await ghJson(`repos/${repo}/contents/${path}?ref=${sha}`);
    if (normalize(blob?.encoding) !== "base64") return null;
    return Buffer.from(blob.content, "base64").toString("utf8");
  } catch {
    return null;
  }
}

async function workflowMajorBumpsBetween(repo, baseSha, headSha, files, fileStatuses) {
  if (!files) return null;
  const changedWorkflows = files.filter(isWorkflowPath).map((filename) => ({
    filename,
    status: fileStatuses?.get?.(filename) ?? null,
  }));
  if (changedWorkflows.length === 0) return [];
  const loaded = await Promise.all(
    changedWorkflows.map(async ({ filename, status }) => {
      const [baseContent, headContent] = await Promise.all([
        fileContentAt(repo, baseSha, filename),
        fileContentAt(repo, headSha, filename),
      ]);
      const baseMissing = baseContent === null;
      const headMissing = headContent === null;
      if (baseMissing && headMissing) return null;
      if (
        status &&
        status !== "added" &&
        status !== "removed" &&
        (baseMissing || headMissing)
      ) {
        return null;
      }
      return {
        filename,
        baseContent: baseContent ?? "",
        headContent: headContent ?? "",
      };
    })
  );
  if (loaded.some((entry) => entry === null)) return null;
  return workflowMajorBumps(loaded);
}

// Branch protection treats a skipped or neutral job as satisfying a required
// check, and `scripts/audit-merges.mjs` follows the same rule, so the general
// scan does too. The explicitly required names above are held to `success`:
// a lane that path-filters or conditionally skips itself has not actually
// verified anything, and an unattended captain must not accept that.
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const REQUIRED_CONCLUSIONS = new Set(["success"]);

// GitHub keeps every check run ever created for a commit, including runs a rerun
// superseded and runs cancelled when a workflow was replaced. Protection
// evaluates only the latest run per check identity; reading all of them would
// let a stale `cancelled` duplicate block the queue forever.
//
// Identity is the reporting App plus the name, not the name alone: two Apps may
// publish the same name, and collapsing them would let one App's success hide
// the other's failure. Ordering is total and deterministic — `started_at` has
// only second resolution, so equal timestamps are broken by check-suite id and
// then by run id, never by the order the API happened to return.
function latestByCheckIdentity(checkRuns) {
  const latest = new Map();
  for (const check of checkRuns) {
    const name = check?.name;
    if (typeof name !== "string" || name.length === 0) continue;
    const key = `${Number(check?.app?.id ?? 0)}\t${name}`;
    const previous = latest.get(key);
    if (!previous || compareCheckRuns(check, previous) > 0) {
      latest.set(key, check);
    }
    // Two runs of one check whose ordering keys are all equal are
    // indistinguishable, so the more pessimistic one wins rather than whichever
    // the API listed last.
    else if (
      compareCheckRuns(check, previous) === 0 &&
      !isPassing(check) &&
      isPassing(previous)
    ) {
      latest.set(key, check);
    }
  }
  return [...latest.values()];
}

function isPassing(check) {
  return (
    normalize(check?.status) === "completed" &&
    PASSING_CONCLUSIONS.has(normalize(check?.conclusion))
  );
}

function compareCheckRuns(left, right) {
  const keys = [
    (check) => Date.parse(check?.started_at ?? "") || 0,
    (check) => Number(check?.check_suite?.id ?? 0),
    (check) => Number(check?.id ?? 0),
  ];
  for (const key of keys) {
    const difference = key(left) - key(right);
    if (difference !== 0) return difference;
  }
  return 0;
}

function normalize(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function labelNames(pullRequest) {
  return (pullRequest?.labels ?? [])
    .map((label) => normalize(typeof label === "string" ? label : label?.name))
    .filter((name) => name.length > 0);
}

function block(reason) {
  return { merge: false, reason };
}

// Accounts GitHub reports as belonging to this repository's people. A
// CONTRIBUTOR has only had an earlier pull request merged; NONE, FIRST_TIMER
// and FIRST_TIME_CONTRIBUTOR have no relationship to the repository at all.
export const TRUSTED_AUTHOR_ASSOCIATIONS = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

// MEMBER and COLLABORATOR do not imply write access (an org member or a
// read-only collaborator can still open a pull request from an existing
// branch), so a human author also needs one of these repository roles, read
// from the collaborators permission endpoint at merge time.
export const MERGEABLE_AUTHOR_PERMISSIONS = new Set(["admin", "maintain", "write"]);

// The owner's own agent apps. Owner direction (2026-11-12): unattended merges
// are for the owner's agents working on issues the owner filed; anyone else's
// pull request, including another installed app (Dependabot, Devin, any other
// integration), an org member, or a collaborator, is merged by a person.
// `user.type: "Bot"` alone is not enough: any app installed on the repository
// can open a same-repository pull request, including one that acts on
// outsiders' issues or comments.
export const TRUSTED_BOT_LOGINS = new Set([
  "cos-agent-lanes[bot]",
  "aie-agent-lanes-grok[bot]",
  "aie-agent-lanes-mini[bot]",
]);

// Closing keywords GitHub recognizes, plus `Refs`, followed by a same-repository
// issue number. A cross-repository reference (`owner/repo#12`) never counts.
const LINKED_ISSUE_PATTERN =
  /(?:^|[^\w/#-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\s*:?\s+#(\d+)\b/gi;

// Upper bound on linked issues read per pull request, so a body listing
// hundreds of numbers cannot spend the token's quota.
export const MAX_LINKED_ISSUES = 10;

/**
 * Issue numbers a pull request body links with Closes/Fixes/Resolves/Refs.
 * @param {string | null | undefined} body
 * @returns {number[]}
 */
export function linkedIssueNumbers(body) {
  if (typeof body !== "string" || !body) return [];
  const numbers = [];
  for (const match of body.matchAll(LINKED_ISSUE_PATTERN)) {
    const number = Number(match[1]);
    if (Number.isSafeInteger(number) && number > 0 && !numbers.includes(number)) {
      numbers.push(number);
    }
    if (numbers.length >= MAX_LINKED_ISSUES) break;
  }
  return numbers;
}

/**
 * Block unless the pull request links an issue the owner opened.
 * `linkedIssues` is null when the issues could not be read.
 *
 * @param {Array<{ number: number, author: string | null, isPullRequest: boolean }> | null} linkedIssues
 * @param {string | null} ownerLogin
 */
export function ownerIssueGate(linkedIssues, ownerLogin) {
  const owner = normalize(ownerLogin);
  if (!owner) {
    return block("owner login could not be read; linked issues cannot be checked");
  }
  if (!Array.isArray(linkedIssues)) {
    return block("linked issues could not be read");
  }
  const owned = linkedIssues.filter(
    (issue) => issue && issue.isPullRequest !== true && normalize(issue.author) === owner
  );
  if (owned.length === 0) {
    return block(
      `not linked to an issue ${owner} opened (Closes/Fixes/Resolves/Refs #N in the body); merged by hand`
    );
  }
  return null;
}

// Public-repository boundary (#2238). Returns a block, or null when the head
// lives in this repository and its author may have it merged unattended.
// main() calls it twice: first with `requirePermission: false`, straight after
// reading the pull request, so a fork or outsider is refused before any other
// request; then with the author's permission once a same-repository human
// has passed the identity checks.
export function authorGate(
  pullRequest,
  authorPermission = null,
  { requirePermission = true, ownerLogin = null } = {}
) {
  const baseRepository = normalize(pullRequest?.base?.repo?.full_name);
  const headRepository = normalize(pullRequest?.head?.repo?.full_name);
  if (!baseRepository || !headRepository) {
    return block(
      "head or base repository could not be read (a deleted fork reports none)"
    );
  }
  // A fork's `pull_request` runs use the fork's own workflow files, so its
  // required checks can be made to pass by name and prove nothing.
  if (headRepository !== baseRepository) {
    return block(
      `head branch is in ${headRepository}, not ${baseRepository}; pull requests from forks never merge unattended`
    );
  }
  const login = normalize(pullRequest?.user?.login);
  if (pullRequest?.user?.type === "Bot") {
    return TRUSTED_BOT_LOGINS.has(login)
      ? null
      : block(`app ${login || "unknown"} is not on the trusted bot list`);
  }
  const association =
    typeof pullRequest?.author_association === "string"
      ? pullRequest.author_association.trim().toUpperCase()
      : "";
  if (!TRUSTED_AUTHOR_ASSOCIATIONS.has(association)) {
    return block(
      `author ${login || "unknown"} (${association || "no association"}) is not an owner, member, collaborator, or trusted app`
    );
  }
  const owner = normalize(ownerLogin);
  if (!owner) {
    return block("owner login could not be read; a person's pull request cannot be matched to the owner");
  }
  if (login !== owner) {
    return block(
      `author ${login || "unknown"} is not the owner (${owner}) or one of the owner's agent apps; merged by hand`
    );
  }
  if (!requirePermission) return null;
  if (!MERGEABLE_AUTHOR_PERMISSIONS.has(normalize(authorPermission))) {
    return block(
      `author ${login} has ${authorPermission ? `${normalize(authorPermission)} permission` : "no readable permission"}, not write or higher`
    );
  }
  return null;
}

// A pure decision over authenticated GitHub state. Every unknown is a block:
// this runs unattended, so "I could not tell" and "no" must behave the same.
export function decideMerge({
  pullRequest,
  statuses = [],
  checkRuns = [],
  baseRef = "main",
  // Risk recomputed from the pull request's own changed files at merge time.
  // Labels are mutable by anyone with triage rights and are applied
  // asynchronously, so they cannot be the authorization boundary on their own:
  // removing `owner-gate-*` must not make a schema or Tier-C change mergeable.
  classification = null,
  // The base branch tip the caller read, and the base...head comparison that
  // proves the head already contains it. `main` protection now requires
  // branches to be up to date, which is the native race control; this check is
  // the captain's own proof of the same property, since protection is
  // admin-editable configuration and the whole decision must be verifiable from
  // the two pinned SHAs.
  baseSha = null,
  baseComparison = null,
  // Skip ONLY the "head does not contain the current base tip" refusal.
  // A missing base SHA and every later gate still block. Returning merge:true
  // with this set is not authorization to merge a stale head: main() merges
  // only the decision taken with this flag left false, and uses the true
  // result to request a branch update for a routine pull request.
  ignoreStaleBase = false,
  // `null` when the pull request touches `package.json` and the manifests at the
  // two pinned SHAs could not be compared; an array of the major bumps found
  // otherwise. Absent manifest changes, an empty array.
  majorBumps = null,
  // Same contract for GitHub Actions version bumps in changed workflow files.
  // `null` means a workflow file could not be read; `[]` means nothing changed
  // or every `uses:` pin stayed on the same immutable SHA or semver major.
  workflowMajorBumps = [],
  // Review evidence is evaluated by the trusted default-branch evaluator, not
  // by reading the `review-evidence` commit status (any commit status can be
  // posted by any actor with write access). `null` means evidence could not be
  // evaluated, which is as much of a block as a fail.
  evidence = null,
  // The PR author's repository role (`admin`, `maintain`, `write`, ...), read
  // from repos/{repo}/collaborators/{login}/permission. Ignored for apps.
  authorPermission = null,
  // The owner's GitHub login (OWNER_LOGIN in pr-review-evidence.yml).
  ownerLogin = null,
  // Issues the body links (linkedIssueNumbers), each with its author and
  // whether it is really a pull request. `null` means they could not be read.
  linkedIssues = null,
}) {
  const headSha = normalize(pullRequest?.head?.sha);
  if (!FULL_SHA_PATTERN.test(headSha)) {
    return block("head SHA is not a full 40-character SHA");
  }
  if (normalize(pullRequest?.state) !== "open") return block("not open");
  if (pullRequest?.draft === true) return block("draft");
  if (normalize(pullRequest?.base?.ref) !== normalize(baseRef)) {
    return block(`does not target ${baseRef}`);
  }

  const authorBlock = authorGate(pullRequest, authorPermission, { ownerLogin });
  if (authorBlock) return authorBlock;

  const issueBlock = ownerIssueGate(linkedIssues, ownerLogin);
  if (issueBlock) return issueBlock;

  if (!classification) {
    return block("risk could not be recomputed from the changed files");
  }
  // #953: the owner merges changes to the review and merge controls, the
  // agent rule files and every CI workflow by hand. Review evidence is still
  // required on these heads by branch protection; this captain just never
  // merges them, whatever evidence they carry.
  if (!Array.isArray(classification.ownerMergeFiles)) {
    return block("owner-merge files could not be recomputed from the changed files");
  }
  if (classification.ownerMergeFiles.length > 0) {
    const shown = classification.ownerMergeFiles.slice(0, 3).join(", ");
    const more = classification.ownerMergeFiles.length - 3;
    return block(
      `the owner merges this by hand: it changes review controls, agent rules or CI workflows (${shown}${more > 0 ? `, and ${more} more` : ""})`
    );
  }
  if (majorBumps === null) {
    return block(
      `dependency severity could not be proven from ${MANIFEST_PATH} at the pinned SHAs`
    );
  }
  if (workflowMajorBumps === null) {
    return block(
      "workflow action severity could not be proven from changed workflow files at the pinned SHAs"
    );
  }
  // Owner gate carve-outs (Mark, 2026-10-05): a major dependency or workflow
  // action bump is no longer owner-gated. It is delegated risk: it merges only
  // on exact-head evidence from an independent provider with the
  // tier-c-delegated capability (enforced below), never on routine evidence.
  const majorBumpDetected =
    majorBumps.length > 0 ||
    workflowMajorBumps.length > 0 ||
    classification.majorBump === true;
  const labels = labelNames(pullRequest);
  // The owner is out of the review loop: no
  // recomputed risk class requires owner authorization. Schema heads merge on
  // provider evidence with the `schema` capability, Tier-C and major bumps on
  // `tier-c-delegated`; the former ownerRequired / tierCSensitive flags and
  // the owner-gate-* labels are informational.
  const requiredCaps = [];
  if (classification.risk === "routine") {
    if (!labels.includes(ROUTINE_LABEL)) {
      return block(
        "not classified routine; risk triage has not labelled this head, or it is not routine"
      );
    }
  } else {
    // Current policy: schema heads need provider evidence with the `schema` capability;
    // Tier-C heads, the former sensitive carve-outs included, need
    // `tier-c-delegated`. The owner-gate-* labels still name the class.
    if (classification.schema === true) {
      requiredCaps.push("schema");
    }
    if (classification.tierC === true) {
      requiredCaps.push("tier-c-delegated");
    }
    // Label-derived risk: a schema head carries owner-gate-schema, a tier-c
    // head owner-gate-tierc, and a major-bump head owner-gate-major-bump (by
    // construction of the classifier).
    const requiredLabel =
      classification.schema === true
        ? `${OWNER_GATE_LABEL_PREFIX}-schema`
        : classification.tierC === true
          ? `${OWNER_GATE_LABEL_PREFIX}-tierc`
          : `${OWNER_GATE_LABEL_PREFIX}-major-bump`;
    if (!labels.includes(requiredLabel)) {
      return block(
        `recomputed risk is ${classification.risk} but the ${requiredLabel} label is not present; risk triage has not gated this head`
      );
    }
  }
  if (majorBumpDetected && !requiredCaps.includes("tier-c-delegated")) {
    requiredCaps.push("tier-c-delegated");
  }
  const delegatedRisk = requiredCaps.length > 0;

  if (!FULL_SHA_PATTERN.test(normalize(baseSha))) {
    return block("base branch tip could not be read");
  }
  if (
    !ignoreStaleBase &&
    (Number(baseComparison?.behind_by) !== 0 ||
      normalize(baseComparison?.base_commit?.sha) !== normalize(baseSha))
  ) {
    return block(
      `head does not contain the current ${baseRef} tip ${normalize(baseSha)}, so its checks were evaluated against an older base`
    );
  }

  // GitHub computes `mergeable` asynchronously and reports null while it is
  // still working, which is a block rather than a retry here: the next run
  // re-reads it.
  if (pullRequest?.mergeable !== true) {
    return block(`mergeable is ${JSON.stringify(pullRequest?.mergeable)}`);
  }
  // GitHub reports "unstable" when a pull request can merge but some check on
  // the head did not pass. That includes a cancelled run a later run of the
  // same check replaced, which never clears. The checks and statuses on the
  // head are judged below, latest run per check, so "unstable" is not a block
  // by itself: a real failure is still refused there, by name.
  if (!MERGEABLE_STATES.has(normalize(pullRequest?.mergeable_state))) {
    return block(`mergeable_state is ${pullRequest?.mergeable_state}`);
  }

  if (!evidence || typeof evidence !== "object" || evidence.pass !== true) {
    return block(
      evidence?.reason
        ? `review evidence: ${evidence.reason}`
        : `no authenticated review evidence for ${headSha}`
    );
  }
  if (
    evidence.independentReview?.pass !== true ||
    evidence.independentReview.headSha !== headSha
  ) {
    return block(
      `independent review requires an authenticated VERDICT: PASS for the exact current head ${headSha} from a trusted reviewer that did not write the change`
    );
  }
  if (
    delegatedRisk &&
    (evidence.carriedFrom ||
      (evidence.reviewedHead &&
        normalize(evidence.reviewedHead) !== headSha))
  ) {
    return block(
      `review evidence is not tied to the exact current head ${headSha}`
    );
  }
  if (
    delegatedRisk &&
    !(
      evidence.authorizedBy === "owner" ||
      (Array.isArray(evidence.capabilities) &&
        requiredCaps.every((capability) =>
          evidence.capabilities.includes(capability)
        ) &&
        evidence.separation === "distinct")
    )
  ) {
    return block(
      `review evidence for delegated risk ${majorBumpDetected && classification.risk === "routine" ? "major-bump" : classification.risk} did not come from an independent provider with ${requiredCaps.join(", ")} capability; provider independence was not proven`
    );
  }

  const headStatuses = statuses.filter(
    (status) => normalize(status?.sha ?? headSha) === headSha
  );

  const headChecks = latestByCheckIdentity(
    checkRuns.filter(
      (check) => normalize(check?.head_sha ?? headSha) === headSha
    )
  );
  for (const name of REQUIRED_CHECK_NAMES) {
    const check = headChecks.find((candidate) => candidate?.name === name);
    if (!check) return block(`required check ${name} has not reported`);
    if (
      normalize(check?.status) !== "completed" ||
      !REQUIRED_CONCLUSIONS.has(normalize(check?.conclusion))
    ) {
      return block(
        `required check ${name} is ${normalize(check?.status)}/${normalize(check?.conclusion)}`
      );
    }
  }

  const unfinished = headChecks.filter(
    (check) => normalize(check?.status) !== "completed"
  );
  if (unfinished.length > 0) {
    return block(
      `${unfinished.length} check run(s) still running, including ${unfinished[0]?.name}`
    );
  }
  const failed = headChecks.filter(
    (check) => !PASSING_CONCLUSIONS.has(normalize(check?.conclusion))
  );
  if (failed.length > 0) {
    return block(`check run ${failed[0]?.name} concluded ${failed[0]?.conclusion}`);
  }
  const unsuccessfulStatuses = headStatuses.filter(
    (status) =>
      normalize(status?.context) !== REVIEW_EVIDENCE_CONTEXT &&
      normalize(status?.state) !== "success"
  );
  if (unsuccessfulStatuses.length > 0) {
    return block(
      `commit status ${unsuccessfulStatuses[0]?.context} is ${unsuccessfulStatuses[0]?.state}`
    );
  }

  // The stale-base check is the only one this flag skips, so a pass here must
  // not claim the head contains the base tip. Callers that merge read the
  // decision taken with the flag left false.
  const baseClause = ignoreStaleBase
    ? "stale-base check ignored"
    : `up to date with ${baseRef} at ${normalize(baseSha)}`;
  const decision = {
    merge: true,
    headSha,
    baseSha: normalize(baseSha),
    reason: `${delegatedRisk ? "delegated" : "routine"} by recomputed risk, ${baseClause}, every required gate green, and review evidence passed at ${headSha}`,
  };
  // Only the stale-base probe carries risk. The merge decision that is logged
  // and acted on leaves this off, so a delegated pass cannot be mistaken for
  // a routine one by the branch-update helper.
  if (ignoreStaleBase) {
    decision.risk = delegatedRisk ? "delegated" : (classification?.risk ?? null);
  }
  return decision;
}

// True only when the caller opts in (`updateEnabled: true`), the real decision
// refused solely because the head is behind the base, the same inputs would
// merge with that one check skipped, and the caller is allowed to ask GitHub
// to update the branch. The opt-in stays off: GitHub's update-branch merge
// commit has no Signed-off-by trailer and is attributed to the captain token,
// which is the repository owner, so DCO fails and review-evidence cannot
// accept the new head for owner attestation. Dry-run, a missing captain token,
// and anything that is not routine (including owner-gated and delegated schema
// / Tier-C) never update. This does not authorize a merge.
export function shouldRequestBranchUpdate(
  realDecision,
  ignoringStaleDecision,
  options = {}
) {
  if (options.updateEnabled !== true) return false;
  if (options.dryRun !== false) return false;
  if (options.hasToken !== true) return false;
  if (options.routine !== true) return false;
  if (realDecision?.merge !== false) return false;
  if (ignoringStaleDecision?.merge !== true) return false;
  // `routine: true` from the caller is not enough: a delegated schema or
  // Tier-C pass also returns merge:true once the stale-base check is skipped.
  if (ignoringStaleDecision.risk !== "routine") return false;
  return (
    typeof realDecision.reason === "string" &&
    realDecision.reason.startsWith("head does not contain the current ")
  );
}

export function branchUpdateDecision(pullNumber, headSha, baseRef) {
  return {
    pr: pullNumber,
    headSha,
    merge: false,
    update: true,
    reason: `behind ${baseRef}; requested branch update so checks and review evidence re-run on a current head`,
  };
}

function branchUpdateFailureReason(error) {
  const parts = [error?.stderr, error?.message];
  let detail = "";
  for (const part of parts) {
    if (typeof part !== "string") continue;
    detail = part.replace(/\s+/g, " ").trim();
    if (detail.length > 0) break;
  }
  return `branch update failed: ${(detail || "unknown error").slice(0, 500)}`;
}

async function ghJson(path, { paginate = false } = {}) {
  const { stdout } = await execFileAsync(
    "gh",
    ["api", ...(paginate ? ["--paginate", "--slurp"] : []), path],
    {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      env: process.env,
    }
  );
  return JSON.parse(stdout);
}

// `--slurp` returns one array entry per page; flatten the field we asked for so
// a non-green check or status on page 2 cannot be invisible. Unpaginated reads
// would fail open, which is the one direction this script must never fail in.
async function ghPaginated(path, field) {
  const pages = await ghJson(path, { paginate: true });
  return pages.flatMap((page) =>
    Array.isArray(page) ? page : (page?.[field] ?? [])
  );
}

async function baseTip(repo, baseRef) {
  const branch = await ghJson(`repos/${repo}/branches/${baseRef}`);
  return normalize(branch?.commit?.sha);
}

// The changed-file set has to come from the two immutable SHAs the rest of the
// decision is pinned to. `pulls/:n/files` follows whatever the head is when it
// is read, so a head that moved to B and back to A would pass
// `--match-head-commit A` while carrying B's classification.
//
// GitHub's compare response caps its `files` array, so a diff at the cap is
// treated as unreadable rather than as "these are all the files".
const COMPARE_FILE_CAP = 300;

async function compareResult(repo, baseSha, headSha) {
  const pages = await ghJson(
    `repos/${repo}/compare/${baseSha}...${headSha}?per_page=100`,
    { paginate: true }
  );
  const files = pages.flatMap((page) => page?.files ?? []);
  if (files.length >= COMPARE_FILE_CAP) return null;
  const validFiles = files.filter(
    (file) => typeof file?.filename === "string" && file.filename.length > 0
  );
  return {
    files: validFiles.map((file) => file.filename),
    fileStatuses: new Map(
      validFiles.map((file) => [file.filename, normalize(file.status)])
    ),
  };
}

// `io` is the GitHub read seam: tests supply fixtures per endpoint so the
// verdict can be shown to depend on each source the captain fetches.
export async function evaluatePullRequestEvidence(
  { repo, pullNumber, headSha, pullRequest, classification, checkRuns },
  io = { ghJson, ghPaginated }
) {
  const { ghJson, ghPaginated } = io;
  const trustConfigPath = fileURLToPath(
    new URL("../.github/review-evidence-trust.json", import.meta.url)
  );
  const requiredCheckWorkflowPath = fileURLToPath(REQUIRED_CHECK_WORKFLOW_PATH);
  try {
    const endpoints = reviewEvidenceEndpoints(repo, pullNumber);
    const [
      trustConfig,
      comments,
      reviews,
      reviewComments,
      headCommit,
      requiredCheckWorkflow,
      pullRequestCommits,
    ] = await Promise.all([
      readFile(trustConfigPath, "utf8").then(JSON.parse),
      ghPaginated(endpoints.comments),
      ghPaginated(endpoints.reviews),
      ghPaginated(endpoints.reviewComments),
      ghJson(`repos/${repo}/commits/${headSha}`),
      readFile(requiredCheckWorkflowPath, "utf8"),
      ghPaginated(`repos/${repo}/pulls/${pullNumber}/commits?per_page=100`).catch(
        () => null
      ),
    ]);
    // Only a list ending at the evaluated head describes its implementers.
    const implementerVendors =
      normalize(pullRequestCommits?.at(-1)?.sha) === normalize(headSha)
        ? implementerVendorsFromCommits(pullRequestCommits)
        : null;
    const ownerLogin = ownerLoginFromRequiredCheckWorkflow(
      requiredCheckWorkflow
    );
    const checks = Array.isArray(checkRuns) ? checkRuns : [];
    const headCommitActors = [
      headCommit?.author?.login,
      headCommit?.committer?.login,
    ].filter((login) => typeof login === "string" && login.length > 0);
    const candidateShas = priorReviewedHeads({
      comments,
      checks,
      headSha,
      ownerLogin,
      trustConfig,
    });
    let equivalentHeads = [];
    let equivalentHeadActors = {};
    let equivalentHeadVendors = {};
    if (candidateShas.length > 0) {
      const { equivalentHeads: eqHeads } = await resolveEquivalentHeads({
        baseRef: pullRequest?.base?.ref ?? "main",
        headSha,
        candidateShas,
        fetchCompare: (basish, headish) =>
          ghJson(`repos/${repo}/compare/${basish}...${headish}`).catch(
            () => null
          ),
        fetchTreeIndex: (sha) =>
          ghJson(`repos/${repo}/git/trees/${sha}?recursive=1`)
            .then(treeModeIndex)
            .catch(() => null),
      });
      equivalentHeads = eqHeads;
      equivalentHeadActors = Object.fromEntries(
        await Promise.all(
          equivalentHeads.map(async (sha) => {
            const commit = await ghJson(`repos/${repo}/commits/${sha}`).catch(
              () => null
            );
            if (!commit) return [sha, null];
            return [
              sha,
              [commit?.author?.login, commit?.committer?.login].filter(
                (login) => typeof login === "string" && login.length > 0
              ),
            ];
          })
        )
      );
      equivalentHeadVendors = Object.fromEntries(
        await Promise.all(
          equivalentHeads.map(async (sha) => [
            sha,
            implementerVendorsFromCompare(
              await ghJson(
                `repos/${repo}/compare/${pullRequest?.base?.ref ?? "main"}...${sha}`
              ).catch(() => null),
              sha
            ),
          ])
        )
      );
    }
    return evaluateMergeReviewEvidence({
      headSha,
      classification,
      checks,
      comments,
      reviews,
      reviewComments,
      ownerLogin,
      trustConfig,
      headCommitActors,
      pullRequestAuthor: pullRequest?.user?.login ?? null,
      equivalentHeads,
      equivalentHeadActors,
      equivalentHeadVendors,
      implementerVendors,
    });
  } catch (error) {
    return {
      pass: false,
      status: "failure",
      required: true,
      evidenceType: "error",
      reason: `review evidence could not be evaluated: ${error.message}`,
    };
  }
}

// `null` on any unreadable or unparseable manifest: an unproven dependency
// severity must behave like a major bump, not like a routine one.
async function manifestAt(repo, sha) {
  try {
    const blob = await ghJson(
      `repos/${repo}/contents/${MANIFEST_PATH}?ref=${sha}`
    );
    if (normalize(blob?.encoding) !== "base64") return null;
    return JSON.parse(Buffer.from(blob.content, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

async function majorBumpsBetween(repo, baseSha, headSha, files) {
  if (!files) return null;
  if (!files.includes(MANIFEST_PATH)) return [];
  const [base, head] = await Promise.all([
    manifestAt(repo, baseSha),
    manifestAt(repo, headSha),
  ]);
  return manifestMajorBumps(base, head);
}

async function mergePullRequest(repo, pullRequest, headSha) {
  const mergeToken = process.env.MERGE_CAPTAIN_TOKEN;
  if (!mergeToken) {
    throw new Error("MERGE_CAPTAIN_TOKEN is required for a merge");
  }
  await execFileAsync(
    "gh",
    [
      "pr",
      "merge",
      String(pullRequest.number),
      "--repo",
      repo,
      "--squash",
      // Refuse the merge if anything pushed between the decision and now.
      "--match-head-commit",
      headSha,
    ],
    {
      encoding: "utf8",
      // Evaluation uses the least-privilege Actions token. Only the pinned
      // merge call receives the identity whose events start main workflows.
      env: { ...process.env, GH_TOKEN: mergeToken },
    }
  );
}

// Same identity as mergePullRequest. `expected_head_sha` makes a head that
// moved since the decision a 422 instead of an update against the wrong
// commit. The new head is not merged in this run; checks and review evidence
// have to pass on it first.
async function updatePullRequestBranch(repo, pullNumber, expectedHeadSha) {
  const mergeToken = process.env.MERGE_CAPTAIN_TOKEN;
  if (!mergeToken) {
    throw new Error("MERGE_CAPTAIN_TOKEN is required for a branch update");
  }
  await execFileAsync(
    "gh",
    [
      "api",
      "--method",
      "PUT",
      `repos/${repo}/pulls/${pullNumber}/update-branch`,
      "-f",
      `expected_head_sha=${expectedHeadSha}`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, GH_TOKEN: mergeToken },
    }
  );
}

async function main(argv) {
  // No default cap: a bounded sweep starves every eligible pull request sitting
  // behind that many permanently blocked ones. `--limit` remains available for a
  // deliberately shortened manual run.
  const args = {
    repo: process.env.GITHUB_REPOSITORY,
    dryRun: false,
    limit: null,
    baseRef: "main",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--repo") args.repo = argv[++index];
    else if (value === "--pr") args.pullNumber = Number(argv[++index]);
    else if (value === "--limit") args.limit = Number(argv[++index]);
    else if (value === "--base") args.baseRef = argv[++index];
    else if (value === "--dry-run") args.dryRun = true;
    else throw new Error(`unknown argument: ${value}`);
  }
  if (!args.repo) throw new Error("--repo is required");

  // Oldest first: the longest-waiting pull request is the one this exists for,
  // and the whole queue is read so a growing backlog cannot hide its own tail.
  const queue = args.pullNumber
    ? [{ number: args.pullNumber }]
    : await ghPaginated(
        `repos/${args.repo}/pulls?state=open&base=${args.baseRef}&sort=created&direction=asc&per_page=100`
      );
  const candidates =
    args.limit && args.limit > 0 ? queue.slice(0, args.limit) : queue;

  // Read once. A missing or unparseable OWNER_LOGIN leaves this null, and
  // every person-authored or issue-linked decision then blocks.
  let ownerLogin = null;
  try {
    ownerLogin = ownerLoginFromRequiredCheckWorkflow(
      await readFile(fileURLToPath(REQUIRED_CHECK_WORKFLOW_PATH), "utf8")
    );
  } catch {
    ownerLogin = null;
  }

  for (const candidate of candidates) {
    // One unreadable pull request (rate limit, transient 5xx, deleted between
    // the list and the read) must not cost the rest of the queue its sweep.
    let pullRequest;
    let statuses;
    let checkRuns;
    let headSha;
    let classification;
    let baseSha;
    let baseComparison;
    let majorBumps;
    let workflowMajorBumps;
    let evidence;
    let authorPermission = null;
    let linkedIssues = null;
    try {
      // The list endpoint omits `mergeable`; re-read each PR individually.
      pullRequest = await ghJson(`repos/${args.repo}/pulls/${candidate.number}`);
      // Forks and outsiders stop here, before any other request. On a public
      // repository anyone can open pull requests to spend this token's quota.
      let earlyBlock = authorGate(pullRequest, null, { requirePermission: false, ownerLogin });
      if (!earlyBlock && pullRequest?.user?.type !== "Bot") {
        const permission = await ghJson(
          `repos/${args.repo}/collaborators/${encodeURIComponent(pullRequest.user.login)}/permission`
        ).catch(() => null);
        authorPermission = permission?.permission ?? null;
        earlyBlock = authorGate(pullRequest, authorPermission, { ownerLogin });
      }
      if (!earlyBlock) {
        linkedIssues = await Promise.all(
          linkedIssueNumbers(pullRequest?.body).map(async (number) => {
            const issue = await ghJson(`repos/${args.repo}/issues/${number}`);
            return {
              number,
              author: issue?.user?.login ?? null,
              isPullRequest: Boolean(issue?.pull_request),
            };
          })
        ).catch(() => null);
        earlyBlock = ownerIssueGate(linkedIssues, ownerLogin);
      }
      if (earlyBlock) {
        process.stdout.write(
          `${JSON.stringify({ pr: candidate.number, ...earlyBlock })}\n`
        );
        continue;
      }
      headSha = normalize(pullRequest?.head?.sha);
      baseSha = await baseTip(args.repo, args.baseRef);
      if (FULL_SHA_PATTERN.test(headSha) && FULL_SHA_PATTERN.test(baseSha)) {
        let riskContext;
        let compare;
        [statuses, checkRuns, riskContext, baseComparison, compare] =
          await Promise.all([
            ghPaginated(
              `repos/${args.repo}/commits/${headSha}/status?per_page=100`,
              "statuses"
            ),
            ghPaginated(
              `repos/${args.repo}/commits/${headSha}/check-runs?per_page=100`,
              "check_runs"
            ),
            // Labels from this context can only add risk, so reading them from
            // the mutable pull request is safe; its file list is not.
            fetchPullRequestRiskContext(args.repo, candidate.number),
            ghJson(`repos/${args.repo}/compare/${baseSha}...${headSha}`),
            compareResult(args.repo, baseSha, headSha),
          ]);
        const files = compare?.files ?? null;
        classification = files
          ? classifyPullRequestRisk(files, riskContext)
          : null;
        majorBumps = await majorBumpsBetween(
          args.repo,
          baseSha,
          headSha,
          files
        );
        workflowMajorBumps = await workflowMajorBumpsBetween(
          args.repo,
          baseSha,
          headSha,
          files,
          compare?.fileStatuses ?? null
        );
        evidence = await evaluatePullRequestEvidence({
          repo: args.repo,
          pullNumber: candidate.number,
          headSha,
          pullRequest,
          classification,
          checkRuns,
        });
      } else {
        [statuses, checkRuns, classification, baseComparison, majorBumps] = [
          [],
          [],
          null,
          null,
          null,
        ];
      }
    } catch (error) {
      process.stdout.write(
        `${JSON.stringify({
          pr: candidate.number,
          merge: false,
          reason: `could not read pull request state: ${error.message}`,
        })}\n`
      );
      continue;
    }
    const decisionInputs = {
      pullRequest,
      statuses,
      checkRuns,
      baseRef: args.baseRef,
      classification,
      baseSha,
      baseComparison,
      majorBumps,
      workflowMajorBumps,
      evidence,
      authorPermission,
      ownerLogin,
      linkedIssues,
    };
    const decision = decideMerge(decisionInputs);
    const ignoringStaleDecision = decideMerge({
      ...decisionInputs,
      ignoreStaleBase: true,
    });
    // Update only when explicitly opted in; do not merge this head. Off by
    // default: the update-branch merge commit is unsigned and owner-attributed.
    // A 409/422 (head moved, already updating, conflicts) is one logged
    // decision, then the sweep continues.
    if (
      shouldRequestBranchUpdate(decision, ignoringStaleDecision, {
        dryRun: args.dryRun,
        hasToken: Boolean(process.env.MERGE_CAPTAIN_TOKEN),
        routine: classification?.risk === "routine",
        updateEnabled: process.env.MERGE_CAPTAIN_UPDATE_BRANCH === "true",
      })
    ) {
      try {
        await updatePullRequestBranch(args.repo, pullRequest.number, headSha);
        process.stdout.write(
          `${JSON.stringify(branchUpdateDecision(pullRequest.number, headSha, args.baseRef))}\n`
        );
      } catch (error) {
        process.stdout.write(
          `${JSON.stringify({
            pr: pullRequest.number,
            headSha,
            merge: false,
            update: false,
            reason: branchUpdateFailureReason(error),
          })}\n`
        );
      }
      continue;
    }
    process.stdout.write(
      `${JSON.stringify({ pr: pullRequest.number, headSha, ...decision })}\n`
    );
    if (!decision.merge || args.dryRun) continue;
    // The base can move between the reads above and the merge call. Strict
    // protection rejects such a merge natively (no merge queue is available on
    // this repository), and this re-read refuses before asking, so the failure is
    // a logged skip rather than a merge attempt; the next run re-evaluates this
    // pull request against the new base.
    if ((await baseTip(args.repo, args.baseRef)) !== decision.baseSha) {
      process.stdout.write(
        `${JSON.stringify({
          pr: pullRequest.number,
          merge: false,
          reason: `${args.baseRef} moved during evaluation; re-evaluating on the next run`,
        })}\n`
      );
      return;
    }
    // Serialized on purpose: each merge invalidates the next candidate's base,
    // so the following run re-evaluates it against the new main.
    await mergePullRequest(args.repo, pullRequest, decision.headSha);
    process.stdout.write(
      `${JSON.stringify({ pr: pullRequest.number, merged: decision.headSha })}\n`
    );
    return;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`merge-on-green failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
