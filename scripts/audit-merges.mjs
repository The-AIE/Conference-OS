/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Last-N merge audit (#827 / #774 work packet E).
 *
 * Read-only. Audits the latest configurable N merges ordered by actual
 * `merged_at`, measuring **at-merge** check state from completion timestamps
 * (not the eventual final state after the merge landed).
 *
 * Classifies:
 * - required PR-head checks (DCO, quality, build-e2e-required)
 * - PR-head Preview vs merged-main integration Preview vs release Production
 * - READY / failure / cancel / legacy-missing / in-flight-at-merge
 * - branch lag, burst merges, duplicate heads, exact-head review evidence
 * - release ancestry when the API can answer
 *
 * Preview topology (document GitHub API limits):
 * - **PR-head Preview**: canonical `conference-os-vercel` check/status on the
 *   PR head SHA (pull_request event). Source of pre-merge deploy evidence.
 * - **Main integration Preview**: Vercel check/status on the merge commit SHA
 *   after land on `main`. Proves post-merge integration; **not** Production
 *   under the intended `release` topology (see docs/RELEASING.md). GitHub does
 *   not always attach a clean deployment-target label — we classify by SHA
 *   role (PR head vs merge commit) plus canonical project URL, never by
 *   assuming main Preview == Production.
 * - **Release / Production**: whether the merge commit is an ancestor of
 *   `origin/release` (when that ref exists). Full Production READY verification
 *   needs Vercel deploy APIs outside this script's no-secrets GitHub scope.
 *
 * Usage:
 *   GH_TOKEN="$(gh auth token)" node scripts/audit-merges.mjs [--limit 50]
 *   node scripts/audit-merges.mjs --input path/to/fixtures.json
 *   node scripts/audit-merges.mjs --input fixtures.json --strict
 *
 * Exit codes:
 *   0 — report produced (advisory grade never fails the process)
 *   1 — --strict and at least one deterministic policy violation
 *   2 — usage / fetch / parse error
 */

import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_LIMIT = 50;
export const BURST_WINDOW_MS = 60_000;
export const REQUIRED_CHECK_NAMES = Object.freeze([
  "DCO",
  "quality",
  "build-e2e-required",
]);

const SUCCESS_CONCLUSIONS = new Set([
  "SUCCESS",
  "NEUTRAL",
  "SKIPPED",
]);
const FAILURE_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);
const CANCEL_CONCLUSIONS = new Set(["CANCELLED", "CANCELED"]);
const PENDING_STATUSES = new Set([
  "EXPECTED",
  "PENDING",
  "IN_PROGRESS",
  "QUEUED",
  "WAITING",
  "REQUESTED",
]);

/** Deterministic policy keys — grade is advisory only. */
export const POLICY = Object.freeze({
  QUALITY_RED_AT_MERGE: "quality-red-at-merge",
  E2E_RED_AT_MERGE: "e2e-red-at-merge",
  DUPLICATE_HEAD: "duplicate-head",
});

export function parseArguments(argv) {
  const args = {
    repo: process.env.GITHUB_REPOSITORY ?? "The-AIE/conference-os",
    limit: DEFAULT_LIMIT,
    input: null,
    output: null,
    json: false,
    strict: false,
    skipLiveEnrichment: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === "--repo") {
      args.repo = argv[++i];
    } else if (value === "--limit" || value === "-n") {
      args.limit = Number(argv[++i]);
    } else if (value === "--input") {
      args.input = argv[++i];
    } else if (value === "--output") {
      args.output = argv[++i];
    } else if (value === "--json") {
      args.json = true;
    } else if (value === "--strict") {
      args.strict = true;
    } else if (value === "--skip-live-enrichment") {
      args.skipLiveEnrichment = true;
    } else if (value === "--help" || value === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }

  if (!/^[^/\s]+\/[^/\s]+$/.test(args.repo)) {
    throw new Error("--repo must be an owner/name repository identifier");
  }
  if (
    !Number.isFinite(args.limit) ||
    args.limit < 1 ||
    !Number.isInteger(args.limit)
  ) {
    throw new Error("--limit must be a positive integer");
  }

  return args;
}

export function helpText() {
  return `Usage: node scripts/audit-merges.mjs [options]

Read-only last-N merge audit by merged_at (#827 / #774E).

Options:
  --repo owner/name     Repository (default: The-AIE/conference-os)
  --limit N, -n N       Number of merges by merged_at (default: ${DEFAULT_LIMIT})
  --input path.json     Offline fixture file (skips GitHub fetch)
  --output path         Write report to path (in addition to stdout)
  --json                Emit machine-readable JSON instead of markdown
  --strict              Exit 1 when deterministic policy violations exist
  --skip-live-enrichment  With live fetch, skip main/release enrichment
  --help                Show this help

No secrets are printed. Grade is advisory; only --strict fails on policy.
`;
}

function checkName(check) {
  return check?.name ?? check?.context ?? "unknown";
}

function upper(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function parseTime(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Canonical conference-os-vercel Preview check (same URL rules as
 * merge-cadence-report.mjs). Rejects deprecated conference-os (puce) and
 * spoofed hosts/query strings.
 */
export function isCanonicalVercelPreview(check) {
  const name = checkName(check);
  if (name !== "Vercel" && name !== "Vercel – conference-os-vercel") {
    return false;
  }
  try {
    const url = new URL(check.targetUrl ?? check.detailsUrl ?? "");
    return (
      url.origin === "https://vercel.com" &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      /^\/the-aie\/conference-os-vercel\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function isDeprecatedVercelPreview(check) {
  const name = checkName(check);
  if (!/^Vercel/i.test(name)) return false;
  if (isCanonicalVercelPreview(check)) return false;
  const haystack = `${name} ${check.targetUrl ?? ""} ${check.detailsUrl ?? ""}`;
  return /conference-os(?!-vercel)/i.test(haystack) || /puce/i.test(haystack);
}

function rawConclusion(check) {
  const conclusion = upper(check?.conclusion);
  if (conclusion) return conclusion;
  const state = upper(check?.state);
  if (state === "SUCCESS" || state === "FAILURE" || state === "ERROR") {
    return state === "ERROR" ? "FAILURE" : state;
  }
  if (state === "PENDING" || PENDING_STATUSES.has(state)) return "PENDING";
  const status = upper(check?.status);
  if (PENDING_STATUSES.has(status)) return "PENDING";
  if (status === "COMPLETED" && !conclusion) return "UNKNOWN";
  return status || "UNKNOWN";
}

/**
 * At-merge classification for a single check using completion timestamps.
 *
 * @returns {{
 *   atMerge: 'SUCCESS'|'FAILURE'|'CANCELLED'|'PENDING'|'IN_FLIGHT'|'MISSING'|'LEGACY_MISSING'|'UNKNOWN'|'SKIPPED'|'NEUTRAL',
 *   eventual: string,
 *   laterFailed: boolean,
 *   completedAtMerge: boolean,
 * }}
 */
export function classifyCheckAtMerge(check, mergedAtIso) {
  if (!check) {
    return {
      atMerge: "MISSING",
      eventual: "MISSING",
      laterFailed: false,
      completedAtMerge: false,
    };
  }

  const mergedAt = parseTime(mergedAtIso);
  const completedAt = parseTime(check.completedAt ?? check.completed_at ?? "");
  const startedAt = parseTime(
    check.startedAt ?? check.started_at ?? check.createdAt ?? check.created_at ?? ""
  );
  const eventualRaw = rawConclusion(check);
  const eventual = normalizeBucket(eventualRaw);

  if (mergedAt === null) {
    return {
      atMerge: eventual,
      eventual,
      laterFailed: false,
      completedAtMerge: false,
    };
  }

  // Completed before or at merge → trust that conclusion for the merge decision.
  if (completedAt !== null && completedAt <= mergedAt) {
    return {
      atMerge: normalizeBucket(eventualRaw),
      eventual,
      laterFailed: false,
      completedAtMerge: true,
    };
  }

  // Started before merge but finished after (or never finished) → in flight.
  if (
    startedAt !== null &&
    startedAt <= mergedAt &&
    (completedAt === null || completedAt > mergedAt)
  ) {
    const laterFailed =
      completedAt !== null &&
      completedAt > mergedAt &&
      (FAILURE_CONCLUSIONS.has(eventualRaw) || eventual === "FAILURE");
    return {
      atMerge: "IN_FLIGHT",
      eventual,
      laterFailed,
      completedAtMerge: false,
    };
  }

  // Finished only after merge and no start-before-merge signal.
  if (completedAt !== null && completedAt > mergedAt) {
    const laterFailed =
      FAILURE_CONCLUSIONS.has(eventualRaw) || eventual === "FAILURE";
    return {
      atMerge: "IN_FLIGHT",
      eventual,
      laterFailed,
      completedAtMerge: false,
    };
  }

  // No usable timestamps — GitHub legacy status without times.
  if (completedAt === null && startedAt === null) {
    if (eventual === "MISSING" || eventual === "UNKNOWN") {
      return {
        atMerge: "LEGACY_MISSING",
        eventual,
        laterFailed: false,
        completedAtMerge: false,
      };
    }
    // Have a conclusion but no clock: report eventual as unknown-at-merge.
    return {
      atMerge: "LEGACY_MISSING",
      eventual,
      laterFailed: false,
      completedAtMerge: false,
    };
  }

  return {
    atMerge: "UNKNOWN",
    eventual,
    laterFailed: false,
    completedAtMerge: false,
  };
}

function normalizeBucket(raw) {
  const u = upper(raw);
  if (SUCCESS_CONCLUSIONS.has(u) || u === "SUCCESS") {
    if (u === "SKIPPED") return "SKIPPED";
    if (u === "NEUTRAL") return "NEUTRAL";
    return "SUCCESS";
  }
  if (FAILURE_CONCLUSIONS.has(u) || u === "FAILURE" || u === "ERROR") {
    return "FAILURE";
  }
  if (CANCEL_CONCLUSIONS.has(u)) return "CANCELLED";
  if (PENDING_STATUSES.has(u) || u === "PENDING") return "PENDING";
  if (u === "MISSING") return "MISSING";
  if (u === "IN_FLIGHT") return "IN_FLIGHT";
  if (u === "LEGACY_MISSING") return "LEGACY_MISSING";
  return u || "UNKNOWN";
}

/**
 * Evidence bucket used for Previews and required checks in the report.
 * READY covers green-at-merge; FAIL is red-at-merge; CANCEL is cancelled;
 * MISSING / LEGACY_MISSING when absent; IN_FLIGHT when running at merge.
 */
export function evidenceBucket(atMergeState) {
  const s = upper(atMergeState);
  if (s === "SUCCESS" || s === "NEUTRAL" || s === "SKIPPED") return "READY";
  if (s === "FAILURE") return "FAIL";
  if (s === "CANCELLED" || s === "CANCELED") return "CANCEL";
  if (s === "IN_FLIGHT" || s === "PENDING") return "IN_FLIGHT";
  if (s === "LEGACY_MISSING") return "LEGACY_MISSING";
  if (s === "MISSING") return "MISSING";
  return "UNKNOWN";
}

function checkTimestamp(check) {
  for (const value of [
    check?.completedAt,
    check?.completed_at,
    check?.startedAt,
    check?.started_at,
    check?.updatedAt,
    check?.updated_at,
    check?.createdAt,
    check?.created_at,
  ]) {
    const ms = parseTime(value ?? "");
    if (ms !== null) return ms;
  }
  return 0;
}

/**
 * Pick the latest check matching a predicate, preferring those with evidence
 * at or before merge when timestamps exist.
 */
export function selectLatestMatching(checks, matcher, mergedAtIso) {
  const matches = (checks ?? []).filter((check) => matcher(check));
  if (matches.length === 0) return null;

  const mergedAt = parseTime(mergedAtIso);
  const withTs = matches.map((check) => ({
    check,
    ts: checkTimestamp(check),
    completedAt: parseTime(check.completedAt ?? check.completed_at ?? ""),
  }));

  // Prefer the latest check that had completed by merge time.
  if (mergedAt !== null) {
    const completedByMerge = withTs
      .filter(({ completedAt }) => completedAt !== null && completedAt <= mergedAt)
      .sort((a, b) => b.ts - a.ts);
    if (completedByMerge.length > 0) return completedByMerge[0].check;

    const startedByMerge = withTs
      .filter((row) => {
        const started = parseTime(
          row.check.startedAt ??
            row.check.started_at ??
            row.check.createdAt ??
            row.check.created_at ??
            ""
        );
        return started !== null && started <= mergedAt;
      })
      .sort((a, b) => b.ts - a.ts);
    if (startedByMerge.length > 0) return startedByMerge[0].check;
  }

  return withTs.sort((a, b) => b.ts - a.ts)[0].check;
}

function matchRequiredName(name) {
  const n = name.toLowerCase();
  return (check) => {
    const cn = checkName(check);
    if (cn === name) return true;
    // Status contexts sometimes differ slightly.
    if (name === "build-e2e-required" && /build-e2e-required/i.test(cn)) {
      return true;
    }
    if (name === "DCO" && cn.toUpperCase() === "DCO") return true;
    if (name === "quality" && cn === "quality") return true;
    return cn.toLowerCase() === n;
  };
}

export function classifyRequiredChecksAtMerge(checks, mergedAtIso) {
  const out = {};
  for (const name of REQUIRED_CHECK_NAMES) {
    const selected = selectLatestMatching(
      checks,
      matchRequiredName(name),
      mergedAtIso
    );
    const classified = classifyCheckAtMerge(selected, mergedAtIso);
    out[name] = {
      ...classified,
      bucket: evidenceBucket(classified.atMerge),
      checkName: selected ? checkName(selected) : null,
    };
  }
  return out;
}

/**
 * Classify Preview evidence for a SHA role.
 * @param {'pr-head'|'main-integration'|'release-production'} role
 */
export function classifyPreviewAtMerge(checks, mergedAtIso, role) {
  const selected = selectLatestMatching(
    checks,
    isCanonicalVercelPreview,
    mergedAtIso
  );
  if (!selected) {
    // Presence of only deprecated Vercel projects is still missing canonical.
    const deprecated = (checks ?? []).some(isDeprecatedVercelPreview);
    return {
      role,
      bucket: "LEGACY_MISSING",
      atMerge: "LEGACY_MISSING",
      eventual: "MISSING",
      laterFailed: false,
      completedAtMerge: false,
      deprecatedOnly: deprecated,
      note:
        role === "release-production"
          ? "Release/Production READY is not fully available from GitHub check APIs alone; use release ancestry + Vercel Production deploy verification."
          : deprecated
            ? "Only deprecated Vercel project evidence present; canonical conference-os-vercel missing."
            : "No canonical conference-os-vercel Preview check found.",
    };
  }

  const classified = classifyCheckAtMerge(selected, mergedAtIso);
  return {
    role,
    bucket: evidenceBucket(classified.atMerge),
    ...classified,
    deprecatedOnly: false,
    note:
      role === "main-integration"
        ? "Main integration Preview proves post-merge integration; it is not Production under the release topology."
        : role === "pr-head"
          ? "PR-head Preview for the exact head SHA."
          : "Release/Production evidence (best-effort from GitHub).",
  };
}

export function classifyBranchLag(behindCount) {
  if (behindCount === null || behindCount === undefined) {
    return { bucket: "unknown", behind: null };
  }
  const n = Number(behindCount);
  if (!Number.isFinite(n) || n < 0) {
    return { bucket: "unknown", behind: null };
  }
  if (n === 0) return { bucket: "fresh", behind: 0 };
  if (n <= 10) return { bucket: "lagged-1-10", behind: n };
  return { bucket: "lagged-gt-10", behind: n };
}

/**
 * Review evidence presence bound to the exact 40-char head SHA.
 * Accepts pre-digested flags from fixtures or live collectors.
 */
export function classifyReviewEvidence(review, headSha) {
  const head = typeof headSha === "string" ? headSha.toLowerCase() : "";
  const exact =
    Boolean(review?.exactHead) ||
    (typeof review?.headSha === "string" &&
      review.headSha.toLowerCase() === head &&
      /^[0-9a-f]{40}$/.test(head));
  const present = Boolean(review?.present) || exact;
  const independent = Boolean(review?.independent);
  const formalApproval = Boolean(review?.formalApproval);
  const measured = review?.measured === true;
  const providerApprovalAtHead = measured
    ? Boolean(review?.providerApprovalAtHead)
    : null;
  const ownerAttestationAtHead = measured
    ? Boolean(review?.ownerAttestationAtHead) ||
      review?.source === "owner-review-attestation"
    : null;
  const avoidableOwnerAttestation = measured
    ? ownerAttestationAtHead && providerApprovalAtHead
    : null;
  let providerApprovalPrecededAttestation = null;
  if (avoidableOwnerAttestation) {
    const providerAt = parseTime(review?.providerApprovalSubmittedAt);
    const attestationAt = parseTime(review?.ownerAttestationCreatedAt);
    if (providerAt !== null && attestationAt !== null) {
      providerApprovalPrecededAttestation = providerAt < attestationAt;
    }
  }
  const reviewPath = measured
    ? providerApprovalAtHead
      ? "trusted-provider-review"
      : review?.providerEvidenceCommentAtHead
        ? "provider-evidence-comment"
        : ownerAttestationAtHead
          ? "owner-attestation"
          : review?.reviewEvidenceStatusAtHead
            ? "status-only"
            : "none"
    : "unknown";
  return {
    present,
    exactHead: exact && present,
    independent: independent && exact && present,
    formalApproval,
    source: review?.source ?? null,
    reviewPath,
    providerApprovalAtHead,
    avoidableOwnerAttestation,
    providerApprovalPrecededAttestation,
  };
}

/**
 * Detect PRs that share an identical head SHA (duplicate / no-op merges).
 */
export function detectDuplicateHeads(merges) {
  const byHead = new Map();
  for (const m of merges) {
    const head = (m.headRefOid ?? m.headSha ?? "").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(head)) continue;
    if (!byHead.has(head)) byHead.set(head, []);
    byHead.get(head).push(m.number);
  }
  const duplicates = [];
  for (const [head, numbers] of byHead) {
    if (numbers.length > 1) {
      duplicates.push({
        headSha: head,
        prs: [...numbers].sort((a, b) => a - b),
      });
    }
  }
  return duplicates.sort((a, b) => a.prs[0] - b.prs[0]);
}

/**
 * Merges within windowMs of another (by merged_at).
 */
export function detectBurstMerges(merges, windowMs = BURST_WINDOW_MS) {
  const sorted = [...merges]
    .map((m) => ({
      number: m.number,
      mergedAt: m.mergedAt,
      t: parseTime(m.mergedAt),
    }))
    .filter((m) => m.t !== null)
    .sort((a, b) => a.t - b.t);

  const bursts = [];
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const delta = sorted[j].t - sorted[i].t;
      if (delta > windowMs) break;
      bursts.push({
        prs: [sorted[i].number, sorted[j].number].sort((a, b) => a - b),
        deltaSeconds: Math.round(delta / 1000),
      });
    }
  }
  return bursts;
}

/**
 * Audit one merge record. Pure — no I/O.
 *
 * Expected record shape (fixtures or live collector):
 * {
 *   number, title, url?, mergedAt, headRefOid, mergeCommitOid?,
 *   baseBehindCount?,
 *   prHeadChecks: Check[],
 *   mainIntegrationChecks?: Check[],
 *   releaseChecks?: Check[],
 *   onRelease?: boolean|null,  // merge commit ancestor of release
 *   review?: { present, exactHead, independent, formalApproval, headSha, source }
 * }
 */
export function auditOneMerge(record) {
  const mergedAt = record.mergedAt;
  const headRefOid = record.headRefOid ?? record.headSha ?? "";
  const required = classifyRequiredChecksAtMerge(
    record.prHeadChecks ?? record.checks ?? [],
    mergedAt
  );
  const prHeadPreview = classifyPreviewAtMerge(
    record.prHeadChecks ?? record.checks ?? [],
    mergedAt,
    "pr-head"
  );
  // Main integration uses merge-time of the PR as the decision clock for
  // "was integration READY before the next admit?" — for historical audit we
  // still report eventual main Preview state with at-merge semantics relative
  // to mergedAt (typically IN_FLIGHT or post-merge completion).
  const mainIntegrationPreview = classifyPreviewAtMerge(
    record.mainIntegrationChecks ?? [],
    mergedAt,
    "main-integration"
  );
  const releasePreview = classifyPreviewAtMerge(
    record.releaseChecks ?? [],
    mergedAt,
    "release-production"
  );
  const branchLag = classifyBranchLag(record.baseBehindCount);
  const review = classifyReviewEvidence(record.review, headRefOid);

  const policyViolations = [];
  if (required.quality?.bucket === "FAIL") {
    policyViolations.push(POLICY.QUALITY_RED_AT_MERGE);
  }
  if (required["build-e2e-required"]?.bucket === "FAIL") {
    policyViolations.push(POLICY.E2E_RED_AT_MERGE);
  }

  const inFlightAtMerge = [
    ...Object.values(required).map((r) => r.atMerge),
    prHeadPreview.atMerge,
  ].some((s) => s === "IN_FLIGHT" || s === "PENDING");

  const laterFailed = [
    ...Object.values(required),
    prHeadPreview,
  ].some((r) => r.laterFailed);

  return {
    number: record.number,
    title: record.title ?? "",
    url: record.url ?? null,
    mergedAt,
    headRefOid,
    mergeCommitOid: record.mergeCommitOid ?? record.mergeCommit?.oid ?? null,
    required,
    previews: {
      prHead: prHeadPreview,
      mainIntegration: mainIntegrationPreview,
      releaseProduction: releasePreview,
    },
    branchLag,
    review,
    onRelease:
      typeof record.onRelease === "boolean" ? record.onRelease : null,
    inFlightAtMerge,
    laterFailed,
    policyViolations,
  };
}

/**
 * Audit a full cohort. Pure.
 */
export function auditCohort(records) {
  const sorted = [...records].sort((a, b) => {
    const ta = parseTime(a.mergedAt) ?? 0;
    const tb = parseTime(b.mergedAt) ?? 0;
    return tb - ta; // newest first (latest N by merged_at)
  });

  const audits = sorted.map(auditOneMerge);
  const duplicates = detectDuplicateHeads(sorted);
  const bursts = detectBurstMerges(sorted);

  const dupPrSet = new Set(duplicates.flatMap((d) => d.prs));
  for (const audit of audits) {
    if (dupPrSet.has(audit.number)) {
      if (!audit.policyViolations.includes(POLICY.DUPLICATE_HEAD)) {
        audit.policyViolations.push(POLICY.DUPLICATE_HEAD);
      }
    }
  }

  const summary = summarize(audits, duplicates, bursts);
  const grade = computeGrade(summary);
  const policyViolations = collectPolicyViolations(audits, duplicates);

  return {
    generatedAt: null, // filled by caller for live runs
    count: audits.length,
    audits,
    duplicates,
    bursts,
    summary,
    grade,
    policyViolations,
  };
}

function countBy(audits, pick) {
  const tallies = Object.create(null);
  for (const a of audits) {
    const key = pick(a);
    tallies[key] = (tallies[key] ?? 0) + 1;
  }
  return tallies;
}

function summarize(audits, duplicates, bursts) {
  const n = audits.length || 1;
  const qualityGreen = audits.filter(
    (a) => a.required.quality?.bucket === "READY"
  ).length;
  const e2eGreen = audits.filter(
    (a) => a.required["build-e2e-required"]?.bucket === "READY"
  ).length;
  const e2ePresent = audits.filter(
    (a) =>
      a.required["build-e2e-required"]?.bucket !== "MISSING" &&
      a.required["build-e2e-required"]?.bucket !== "LEGACY_MISSING"
  ).length;

  return {
    total: audits.length,
    qualityGreenAtMerge: qualityGreen,
    qualityGreenRate: qualityGreen / n,
    e2eGreenAtMerge: e2eGreen,
    e2eObserved: e2ePresent,
    prHeadPreview: countBy(audits, (a) => a.previews.prHead.bucket),
    mainIntegrationPreview: countBy(
      audits,
      (a) => a.previews.mainIntegration.bucket
    ),
    releaseProduction: countBy(
      audits,
      (a) => a.previews.releaseProduction.bucket
    ),
    inFlightAtMerge: audits.filter((a) => a.inFlightAtMerge).length,
    laterFailed: audits.filter((a) => a.laterFailed).length,
    exactHeadReview: audits.filter((a) => a.review.exactHead).length,
    independentReview: audits.filter((a) => a.review.independent).length,
    formalApprovals: audits.filter((a) => a.review.formalApproval).length,
    reviewPath: countBy(audits, (a) => a.review.reviewPath),
    reviewMetricsMeasured: audits.filter(
      (a) => a.review.reviewPath !== "unknown"
    ).length,
    reviewMetricsNotMeasured: audits.filter(
      (a) => a.review.reviewPath === "unknown"
    ).length,
    providerApprovalAtHead: audits.filter(
      (a) => a.review.providerApprovalAtHead === true
    ).length,
    avoidableOwnerAttestation: audits.filter(
      (a) => a.review.avoidableOwnerAttestation === true
    ).length,
    ownerAttestationTotal: audits.filter(
      (a) => a.review.reviewPath === "owner-attestation" ||
        a.review.avoidableOwnerAttestation === true
    ).length,
    providerApprovalPrecededAttestation: {
      earlier: audits.filter(
        (a) => a.review.providerApprovalPrecededAttestation === true
      ).length,
      later: audits.filter(
        (a) => a.review.providerApprovalPrecededAttestation === false
      ).length,
      unknown: audits.filter(
        (a) =>
          a.review.avoidableOwnerAttestation === true &&
          a.review.providerApprovalPrecededAttestation === null
      ).length,
    },
    branchLag: countBy(audits, (a) => a.branchLag.bucket),
    burstPairs: bursts.length,
    burstPrCount: new Set(bursts.flatMap((b) => b.prs)).size,
    duplicateHeadGroups: duplicates.length,
    duplicateHeadPrs: new Set(duplicates.flatMap((d) => d.prs)).size,
    onRelease: audits.filter((a) => a.onRelease === true).length,
    onReleaseUnknown: audits.filter((a) => a.onRelease === null).length,
    policyViolationCount: audits.filter((a) => a.policyViolations.length > 0)
      .length,
  };
}

/**
 * Advisory numeric grade inspired by the #774 last-50 audit snapshot.
 * Never used as a process failure criterion.
 */
export function computeGrade(summary) {
  const n = summary.total || 1;
  let score = 100;

  // Required checks at merge.
  score -= (1 - summary.qualityGreenRate) * 25;
  const e2eDenom = summary.e2eObserved || n;
  score -= (1 - summary.e2eGreenAtMerge / e2eDenom) * 15;

  // Previews.
  const prReady = summary.prHeadPreview.READY ?? 0;
  score -= (1 - prReady / n) * 10;
  const mainReady = summary.mainIntegrationPreview.READY ?? 0;
  score -= (1 - mainReady / n) * 10;

  // Process signals.
  score -= (summary.inFlightAtMerge / n) * 10;
  score -= (summary.laterFailed / n) * 10;
  score -= (1 - summary.exactHeadReview / n) * 8;
  score -= (summary.burstPrCount / n) * 5;
  score -= (summary.duplicateHeadPrs / n) * 7;
  const lagged =
    (summary.branchLag["lagged-1-10"] ?? 0) +
    (summary.branchLag["lagged-gt-10"] ?? 0);
  score -= (lagged / n) * 5;

  score = Math.max(0, Math.min(100, Math.round(score * 10) / 10));
  let letter = "F";
  if (score >= 90) letter = "A";
  else if (score >= 80) letter = "B";
  else if (score >= 70) letter = "C";
  else if (score >= 60) letter = "D";

  return { score, letter, advisory: true };
}

function collectPolicyViolations(audits, duplicates) {
  const items = [];
  for (const a of audits) {
    for (const key of a.policyViolations) {
      items.push({ pr: a.number, key, headSha: a.headRefOid });
    }
  }
  // Deduplicate duplicate-head entries already on audits; still list groups.
  for (const d of duplicates) {
    items.push({
      pr: d.prs[d.prs.length - 1],
      key: POLICY.DUPLICATE_HEAD,
      headSha: d.headSha,
      group: d.prs,
    });
  }
  // Unique by pr+key
  const seen = new Set();
  return items.filter((item) => {
    const id = `${item.pr}:${item.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function hasDeterministicPolicyViolations(result) {
  return (result.policyViolations ?? []).length > 0;
}

function escapeTable(value) {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ");
}

function fmtBucket(bucket) {
  return bucket ?? "UNKNOWN";
}

function tallyLine(tally) {
  const keys = Object.keys(tally).sort();
  if (keys.length === 0) return "_none_";
  return keys.map((k) => `${k} ${tally[k]}`).join(", ");
}

/**
 * Markdown report. Never includes tokens, env values, or credential-bearing URLs.
 */
export function renderMarkdownReport(result, { repo = "The-AIE/conference-os" } = {}) {
  const { summary, grade, audits, duplicates, bursts, policyViolations } =
    result;
  const generated =
    result.generatedAt instanceof Date
      ? result.generatedAt.toISOString()
      : (result.generatedAt ?? new Date().toISOString());

  const lines = [
    `# Merge audit: ${repo}`,
    "",
    `Generated ${generated}. Cohort: **${summary.total}** merges by \`merged_at\` (newest first).`,
    "",
    `**Advisory grade: ${grade.letter} (${grade.score}/100).** Grade never fails the process; use \`--strict\` for deterministic policy violations only.`,
    "",
    "## Summary",
    "",
    `| Signal | Result |`,
    `| --- | ---: |`,
    `| quality READY at merge | ${summary.qualityGreenAtMerge}/${summary.total} |`,
    `| build-e2e-required READY at merge | ${summary.e2eGreenAtMerge}/${summary.e2eObserved || summary.total} observed |`,
    `| PR-head Preview | ${tallyLine(summary.prHeadPreview)} |`,
    `| Main integration Preview | ${tallyLine(summary.mainIntegrationPreview)} |`,
    `| Release/Production evidence | ${tallyLine(summary.releaseProduction)} |`,
    `| In-flight check at merge | ${summary.inFlightAtMerge}/${summary.total} |`,
    `| In-flight later failed | ${summary.laterFailed}/${summary.total} |`,
    `| Exact-head review evidence | ${summary.exactHeadReview}/${summary.total} |`,
    `| Review path | ${
      summary.reviewMetricsMeasured === 0
        ? "not measured"
        : `${tallyLine(summary.reviewPath)}${
            summary.reviewMetricsNotMeasured > 0
              ? ` (${summary.reviewMetricsNotMeasured} not measured)`
              : ""
          }`
    } |`,
    `| Avoidable owner attestations | ${
      summary.reviewMetricsMeasured === 0
        ? "not measured"
        : `${summary.avoidableOwnerAttestation}/${summary.ownerAttestationTotal} (provider approval preceded: ${summary.providerApprovalPrecededAttestation.earlier}, later: ${summary.providerApprovalPrecededAttestation.later}, unknown: ${summary.providerApprovalPrecededAttestation.unknown}${
            summary.reviewMetricsNotMeasured > 0
              ? `; ${summary.reviewMetricsNotMeasured} not measured`
              : ""
          })`
    } |`,
    `| Independent exact-head review | ${summary.independentReview}/${summary.total} |`,
    `| Formal GitHub approvals | ${summary.formalApprovals}/${summary.total} |`,
    `| Burst merges (≤60s pairs) | ${summary.burstPairs} pairs / ${summary.burstPrCount} PRs |`,
    `| Duplicate head groups | ${summary.duplicateHeadGroups} (${summary.duplicateHeadPrs} PRs) |`,
    `| Branch lag | ${tallyLine(summary.branchLag)} |`,
    `| On \`release\` ancestry | ${summary.onRelease}/${summary.total} (unknown ${summary.onReleaseUnknown}) |`,
    `| PRs with policy violations | ${summary.policyViolationCount}/${summary.total} |`,
    "",
    "## Topology notes",
    "",
    "- **PR-head Preview** — canonical `conference-os-vercel` check on the PR head SHA.",
    "- **Main integration Preview** — same project on the merge commit after land on `main`. Integration evidence only; **not** Production under the intended `release` topology.",
    "- **Release / Production** — merge commit ancestor of `release` when the ref exists. Full Production READY needs Vercel deploy verification (outside this GitHub-only, no-secrets script).",
    "- **At-merge state** uses `completedAt` / `startedAt` vs `merged_at`. Eventual green after merge does not rewrite a red or in-flight merge decision.",
    "",
    "## Deterministic policy violations",
    "",
  ];

  if (policyViolations.length === 0) {
    lines.push("_None._", "");
  } else {
    lines.push(
      markdownTable(
        ["PR", "Policy", "Head"],
        policyViolations.map((v) => [
          `#${v.pr}`,
          v.key,
          v.headSha ? `\`${v.headSha.slice(0, 12)}\`` : "—",
        ])
      ),
      ""
    );
  }

  lines.push(
    "## Duplicate heads",
    "",
    duplicates.length === 0
      ? "_None._"
      : markdownTable(
          ["Head", "PRs"],
          duplicates.map((d) => [
            `\`${d.headSha.slice(0, 12)}\``,
            d.prs.map((n) => `#${n}`).join(", "),
          ])
        ),
    "",
    "## Burst merges (≤60s)",
    "",
    bursts.length === 0
      ? "_None._"
      : markdownTable(
          ["PRs", "Δ seconds"],
          bursts.map((b) => [b.prs.map((n) => `#${n}`).join(" / "), String(b.deltaSeconds)])
        ),
    "",
    "## Per-merge detail",
    "",
    markdownTable(
      [
        "PR",
        "Merged",
        "quality",
        "e2e",
        "PR Preview",
        "main Preview",
        "lag",
        "review",
        "flags",
      ],
      audits.map((a) => {
        const flags = [];
        if (a.inFlightAtMerge) flags.push("in-flight");
        if (a.laterFailed) flags.push("later-fail");
        if (a.policyViolations.length) flags.push(...a.policyViolations);
        if (a.onRelease === true) flags.push("on-release");
        return [
          a.url ? `[#${a.number}](${a.url})` : `#${a.number}`,
          (a.mergedAt ?? "").replace("T", " ").replace(/\.\d+Z$/, "Z"),
          fmtBucket(a.required.quality?.bucket),
          fmtBucket(a.required["build-e2e-required"]?.bucket),
          fmtBucket(a.previews.prHead.bucket),
          fmtBucket(a.previews.mainIntegration.bucket),
          a.branchLag.bucket === "unknown"
            ? "unknown"
            : `${a.branchLag.bucket}${a.branchLag.behind != null ? `(${a.branchLag.behind})` : ""}`,
          a.review.exactHead
            ? a.review.independent
              ? "exact+indep"
              : "exact"
            : a.review.present
              ? "present"
              : "missing",
          escapeTable(flags.join(", ") || "—"),
        ];
      })
    ),
    "",
    "See `docs/runbooks/merge-cadence.md` (merge audit section) and parent issue #774 packet E / child #827.",
    ""
  );

  return lines.join("\n");
}

function markdownTable(headers, rows) {
  if (rows.length === 0) return "_None._";
  const header = `| ${headers.join(" | ")} |`;
  const divider = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows
    .map((row) => `| ${row.map((c) => escapeTable(c)).join(" | ")} |`)
    .join("\n");
  return `${header}\n${divider}\n${body}`;
}

// ---------------------------------------------------------------------------
// Live GitHub collection (optional; fixtures drive unit tests)
// ---------------------------------------------------------------------------

async function ghJson(args) {
  const { stdout } = await execFileAsync("gh", args, {
    encoding: "utf8",
    maxBuffer: 30 * 1024 * 1024,
    env: process.env,
  });
  return JSON.parse(stdout);
}

function normalizeCheck(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    name: raw.name ?? raw.context ?? undefined,
    context: raw.context,
    status: raw.status,
    conclusion: raw.conclusion,
    state: raw.state,
    startedAt: raw.startedAt ?? raw.started_at ?? raw.createdAt ?? raw.created_at,
    completedAt: raw.completedAt ?? raw.completed_at ?? raw.updatedAt ?? raw.updated_at,
    targetUrl: raw.targetUrl ?? raw.target_url,
    detailsUrl: raw.detailsUrl ?? raw.details_url ?? raw.html_url,
  };
}

function reviewFromComments(comments, headSha) {
  const head = (headSha ?? "").toLowerCase();
  let present = false;
  let exactHead = false;
  let independent = false;
  let source = null;
  let ownerAttestationAtHead = false;
  let providerEvidenceCommentAtHead = false;
  let ownerAttestationCreatedAt = null;

  for (const c of comments ?? []) {
    const body = c.body ?? "";
    const owner = body.match(
      /<!--\s*owner-review-attestation:v1\s*\r?\nhead-sha:\s*([0-9a-f]{40})\s*\r?\nresult:\s*(pass|fail)\s*\r?\n?-->/i
    );
    const evidence = body.match(
      /<!--\s*review-evidence:v1\s*\r?\nhead-sha:\s*([0-9a-f]{40})\s*\r?\nresult:\s*(pass|fail)\s*\r?\n?-->/i
    );
    const block = owner || evidence;
    if (!block) {
      if (/CODEX REVIEW RESULT/i.test(body) && /PASS/i.test(body)) {
        // Independent review prose without structured block.
        if (new RegExp(head, "i").test(body)) {
          present = true;
          exactHead = true;
          independent = true;
          source = source ?? "codex-review-result";
        }
      }
      continue;
    }
    const sha = block[1].toLowerCase();
    const result = block[2].toLowerCase();
    if (sha === head && result === "pass") {
      present = true;
      exactHead = true;
      source = owner ? "owner-review-attestation" : "review-evidence";
      if (owner) {
        ownerAttestationAtHead = true;
        ownerAttestationCreatedAt ??= c.createdAt ?? c.created_at ?? null;
      } else {
        providerEvidenceCommentAtHead = true;
      }
      if (/CODEX REVIEW RESULT/i.test(body) || /independent/i.test(body)) {
        independent = true;
      }
    }
  }

  return {
    present,
    exactHead,
    independent,
    formalApproval: false,
    headSha: head,
    source,
    ownerAttestationAtHead,
    providerEvidenceCommentAtHead,
    ownerAttestationCreatedAt,
  };
}

async function loadTrustedReviewActors() {
  const trustPath = new URL("../.github/review-evidence-trust.json", import.meta.url);
  const trust = JSON.parse(await readFile(trustPath, "utf8"));
  return new Set(
    (trust.trustedReviewProviders ?? [])
      .map((provider) => provider.actor)
      .filter((actor) => typeof actor === "string")
  );
}

async function fetchPullRequestReviews(repo, number) {
  return ghJson([
    "api",
    `repos/${repo}/pulls/${number}/reviews?per_page=100`,
  ]);
}

async function fetchBranchLag(repo, headOid, mergeOid) {
  if (!headOid || !mergeOid) return null;
  try {
    const commit = await ghJson(["api", `repos/${repo}/commits/${mergeOid}`]);
    const mainTip = commit?.parents?.[0]?.sha;
    if (!mainTip) return null;
    const cmp = await ghJson([
      "api",
      `repos/${repo}/compare/${headOid}...${mainTip}`,
    ]);
    return typeof cmp.ahead_by === "number" ? cmp.ahead_by : null;
  } catch {
    return null;
  }
}

async function fetchCommitChecks(repo, sha) {
  if (!sha) return [];
  const checks = [];
  try {
    const status = await ghJson([
      "api",
      `repos/${repo}/commits/${sha}/status`,
    ]);
    for (const s of status.statuses ?? []) {
      const n = normalizeCheck(s);
      if (n) checks.push(n);
    }
  } catch {
    // ignore
  }
  try {
    const runs = await ghJson([
      "api",
      `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
    ]);
    for (const r of runs.check_runs ?? []) {
      const n = normalizeCheck(r);
      if (n) checks.push(n);
    }
  } catch {
    // ignore
  }
  return checks;
}

async function isAncestorOfRelease(repo, mergeOid) {
  if (!mergeOid) return null;
  try {
    // compare release...sha: if merge is ancestor of release, status is "identical" or "behind"
    // Actually: if A is ancestor of B, compare A...B has ahead commits and merge_base is A.
    const cmp = await ghJson([
      "api",
      `repos/${repo}/compare/release...${mergeOid}`,
    ]);
    // If mergeOid is on release history, compare release...mergeOid is "behind" or "identical"
    // (release is ahead of or equal to mergeOid).
    if (cmp.status === "identical" || cmp.status === "behind") return true;
    if (cmp.status === "ahead" || cmp.status === "diverged") return false;
    return null;
  } catch {
    return null;
  }
}

async function fetchLiveRecords(repo, limit, { skipEnrichment = false } = {}) {
  const prs = await ghJson([
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "merged",
    "--limit",
    String(limit),
    "--json",
    [
      "number",
      "title",
      "url",
      "mergedAt",
      "headRefOid",
      "mergeCommit",
      "statusCheckRollup",
      "reviews",
      "comments",
    ].join(","),
  ]);

  // gh pr list order is not guaranteed by mergedAt; sort and slice.
  const sorted = [...prs]
    .filter((p) => p.mergedAt)
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    .slice(0, limit);

  const records = [];
  const trustedReviewActors = skipEnrichment
    ? null
    : await loadTrustedReviewActors();
  for (const pr of sorted) {
    const headRefOid = pr.headRefOid;
    const mergeCommitOid = pr.mergeCommit?.oid ?? null;
    const prHeadChecks = (pr.statusCheckRollup ?? [])
      .map(normalizeCheck)
      .filter(Boolean);

    let mainIntegrationChecks = [];
    let onRelease = null;
    let baseBehindCount = null;

    let providerApprovalAtHead = null;
    let providerApprovalSubmittedAt = null;
    let reviewDataMeasured = false;
    if (!skipEnrichment) {
      mainIntegrationChecks = await fetchCommitChecks(repo, mergeCommitOid);
      onRelease = await isAncestorOfRelease(repo, mergeCommitOid);
      baseBehindCount = await fetchBranchLag(repo, headRefOid, mergeCommitOid);
      const providerReviews = await fetchPullRequestReviews(repo, pr.number);
      const head = (headRefOid ?? "").toLowerCase();
      const providerApproval = /^[0-9a-f]{40}$/.test(head)
        ? providerReviews.find(
            (r) =>
              trustedReviewActors.has(r.user?.login) &&
              upper(r.state) === "APPROVED" &&
              typeof r.commit_id === "string" &&
              r.commit_id.toLowerCase() === head
          )
        : undefined;
      providerApprovalAtHead = Boolean(providerApproval);
      providerApprovalSubmittedAt =
        providerApproval?.submitted_at ?? providerApproval?.submittedAt ?? null;
      reviewDataMeasured = true;
    }

    const review = reviewFromComments(pr.comments, headRefOid);
    const formalApproval = (pr.reviews ?? []).some(
      (r) => upper(r.state) === "APPROVED"
    );
    review.formalApproval = formalApproval;

    // Also treat review-evidence commit status as evidence.
    const reStatus = prHeadChecks.find(
      (c) => checkName(c) === "review-evidence" && upper(c.state) === "SUCCESS"
    );
    if (reStatus) {
      review.present = true;
      review.exactHead = true;
      review.source = review.source ?? "review-evidence-status";
    }
    review.measured = reviewDataMeasured;
    review.providerApprovalAtHead = providerApprovalAtHead;
    review.providerApprovalSubmittedAt = providerApprovalSubmittedAt;
    review.reviewEvidenceStatusAtHead = Boolean(reStatus);

    records.push({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      mergedAt: pr.mergedAt,
      headRefOid,
      mergeCommitOid,
      baseBehindCount,
      prHeadChecks,
      mainIntegrationChecks,
      releaseChecks: [],
      onRelease,
      review,
    });
  }

  return records;
}

export async function loadRecordsFromInput(path) {
  const raw = JSON.parse(await readFile(path, "utf8"));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.merges)) return raw.merges;
  if (Array.isArray(raw.records)) return raw.records;
  throw new Error("Input JSON must be an array or { merges|records: [] }");
}

export async function runAudit(args) {
  let records;
  if (args.input) {
    records = await loadRecordsFromInput(resolve(args.input));
  } else {
    records = await fetchLiveRecords(args.repo, args.limit, {
      skipEnrichment: args.skipLiveEnrichment,
    });
  }

  // Enforce limit on fixture inputs too.
  const limited = [...records]
    .filter((r) => r.mergedAt)
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    .slice(0, args.limit);

  const result = auditCohort(limited);
  result.generatedAt = new Date();
  result.repo = args.repo;
  return result;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArguments(argv);
  } catch (err) {
    console.error(err.message);
    console.error(helpText());
    return 2;
  }

  if (args.help) {
    console.log(helpText());
    return 0;
  }

  let result;
  try {
    result = await runAudit(args);
  } catch (err) {
    console.error(`Merge audit failed: ${err.message}`);
    return 2;
  }

  const body = args.json
    ? JSON.stringify(
        {
          repo: result.repo,
          generatedAt: result.generatedAt,
          count: result.count,
          grade: result.grade,
          summary: result.summary,
          policyViolations: result.policyViolations,
          duplicates: result.duplicates,
          bursts: result.bursts,
          audits: result.audits,
        },
        null,
        2
      )
    : renderMarkdownReport(result, { repo: result.repo ?? args.repo });

  console.log(body);

  if (args.output) {
    await writeFile(resolve(args.output), `${body}\n`, "utf8");
  }

  if (args.strict && hasDeterministicPolicyViolations(result)) {
    console.error(
      `\n--strict: ${result.policyViolations.length} deterministic policy violation(s).`
    );
    return 1;
  }

  return 0;
}

const isDirect =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirect) {
  main().then((code) => {
    process.exitCode = code;
  });
}
