/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Trust predicates for the Neon rehearsal reusable workflow (#1437 / #1442).
 *
 * The callee receives NEON_API_KEY as a workflow_call secret. That is not a
 * boundary: any same-repo workflow can pass the repo secret. These helpers
 * authenticate the *caller* from GitHub-provided context (not spoofable
 * inputs) and refuse delete of anything outside this run's rehearsal
 * namespace (confused-deputy guard).
 *
 * No third-party imports — this file runs on the runner before npm ci, from
 * a checkout of github.workflow_sha (the caller workflow commit in this
 * same repo), never from PR code. job.workflow_sha does not exist.
 *
 * CLI:
 *   node scripts/neon-rehearsal-cow-guard.mjs authenticate-caller
 *   node scripts/neon-rehearsal-cow-guard.mjs authenticate-delete-target
 */

import { isMainModule } from "./lib/is-main.mjs";

export const TRUSTED_REPOSITORY = "The-AIE/conference-os";

/**
 * GitHub owner and repository names are case-insensitive: two repositories
 * cannot differ only by case, and github.repository reports whatever casing
 * the repository has today (The-AIE/Conference-OS after publication). Compare
 * the owner/repo identity case-insensitively; workflow file paths stay exact.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isTrustedRepository(value) {
  return String(value).toLowerCase() === TRUSTED_REPOSITORY.toLowerCase();
}

export const TRUSTED_CALLER_PATH =
  "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml";

export const TRUSTED_CALLEE_PATH = ".github/workflows/neon-rehearsal-cow.yml";

/** Relative file path encoded in TRUSTED_CALLER_PATH (github.workflow_ref is the caller). */
export const TRUSTED_CALLER_FILE_PATH =
  ".github/workflows/neon-schema-rehearsal.yml";

/**
 * Callee job ids that may run this guard (the jobs that hold
 * NEON_API_KEY). Empty github.job throws (fail closed — a missing job
 * id is not "trusted"). apply, rehearse, and verify never run this
 * guard.
 * @type {readonly string[]}
 */
export const TRUSTED_CALLEE_JOB_ID = Object.freeze(["provision", "cleanup"]);

export const TRUSTED_EVENT_NAME = "pull_request_target";

export const TRUSTED_CALLER_REFS = Object.freeze([
  "refs/heads/main",
  "refs/heads/release",
]);

export const REHEARSAL_BRANCH_RE = /^cow\/pr-([0-9]+)-([0-9]+)$/;

export const TRUSTED_COW_USES_RE =
  /^The-AIE\/conference-os\/\.github\/workflows\/neon-rehearsal-cow\.yml@[0-9a-f]{40}$/;

/** Workflows that may interpolate secrets.NEON_API_KEY. */
export const NEON_API_KEY_WORKFLOW_ALLOWLIST = Object.freeze([
  "neon-rehearsal-cow.yml",
  "neon-schema-rehearsal.yml",
  "neon-preview-cleanup.yml",
  "production-migrate.yml",
  // workflow_dispatch-only maintenance job; never checks out or executes PR
  // code, so it does not share the pull_request_target callee's threat
  // model and does not need to go through it.
  "neon-rehearsal-baseline-sync.yml",
  // workflow_dispatch-only ATA homepage apply; never checks out or executes
  // PR code. Sibling of production-migrate.yml, ATA-only by constant.
  "production-apply-homepage-ata.yml",
]);

/** Workflows that may call the rehearsal callee. */
export const COW_CALLER_ALLOWLIST = Object.freeze(["neon-schema-rehearsal.yml"]);

/**
 * Parse `github.workflow_ref` (`owner/repo/.github/workflows/file.yml@ref`).
 *
 * Inside a called reusable workflow this names the CALLER, not this callee.
 * GitHub: "When a reusable workflow is triggered by a caller workflow, the
 * github context is always associated with the caller workflow." The OIDC
 * `job_workflow_ref` claim is the callee, but it is not a github/job
 * expression — `job.workflow_file_path` does not exist (actionlint).
 *
 * Absent or unparseable input throws. Never skip.
 *
 * @param {string} [workflowRef]
 * @returns {{ path: string, ref: string, filePath: string }}
 */
export function parseWorkflowRef(workflowRef) {
  const value = String(workflowRef ?? "");
  const at = value.lastIndexOf("@");
  if (at <= 0) {
    throw new Error(`malformed github.workflow_ref '${value}'`);
  }
  const path = value.slice(0, at);
  const ref = value.slice(at + 1);
  if (!path || !ref) {
    throw new Error(`malformed github.workflow_ref '${value}'`);
  }
  const marker = "/.github/workflows/";
  const markerAt = path.indexOf(marker);
  if (markerAt < 0) {
    throw new Error(
      `github.workflow_ref '${value}' does not include a .github/workflows/ file path`
    );
  }
  const filePath = path.slice(markerAt + 1);
  if (!filePath) {
    throw new Error(
      `github.workflow_ref '${value}' is missing a workflow file path`
    );
  }
  return { path, ref, filePath };
}

/**
 * Mandatory workflow-file check derived from `github.workflow_ref`.
 *
 * This authenticates the CALLER YAML, not this callee. A derived path of
 * TRUSTED_CALLEE_PATH is a refusal — that would mean the reusable workflow
 * was invoked as if it were the control-plane. Do not read this as a
 * callee pin; GitHub does not expose the callee file path as a context
 * expression.
 *
 * @param {string} [workflowRef]
 * @returns {{ path: string, ref: string, filePath: string }}
 */
export function assertTrustedWorkflowPath(workflowRef) {
  const parsed = parseWorkflowRef(workflowRef);
  // Mandatory: empty used to skip the dead job.workflow_file_path check.
  if (parsed.filePath !== TRUSTED_CALLER_FILE_PATH) {
    throw new Error(
      `refusing workflow file path '${parsed.filePath}'; expected ${TRUSTED_CALLER_FILE_PATH} (github.workflow_ref names the caller, not ${TRUSTED_CALLEE_PATH})`
    );
  }
  return parsed;
}

/**
 * @param {{
 *   eventName?: string,
 *   workflowRef?: string,
 *   repository?: string,
 *   jobId?: string,
 * }} ctx
 */
export function assertTrustedCaller(ctx) {
  const eventName = String(ctx.eventName ?? "");
  const workflowRef = String(ctx.workflowRef ?? "");
  const repository = String(ctx.repository ?? "");
  const jobId = String(ctx.jobId ?? "");

  if (eventName !== TRUSTED_EVENT_NAME) {
    throw new Error(
      `refusing caller event '${eventName}'; only ${TRUSTED_EVENT_NAME} is the trusted control-plane (not pull_request / push / workflow_dispatch)`
    );
  }
  if (!isTrustedRepository(repository)) {
    throw new Error(
      `refusing repository '${repository}'; expected ${TRUSTED_REPOSITORY}`
    );
  }

  const parsed = assertTrustedWorkflowPath(workflowRef);
  const callerRepository = parsed.path.slice(
    0,
    parsed.path.length - parsed.filePath.length - 1
  );
  if (
    !isTrustedRepository(callerRepository) ||
    parsed.filePath !== TRUSTED_CALLER_FILE_PATH
  ) {
    throw new Error(
      `refusing caller workflow '${parsed.path}'; trusted control-plane is ${TRUSTED_CALLER_PATH}`
    );
  }
  if (!TRUSTED_CALLER_REFS.includes(parsed.ref)) {
    throw new Error(
      `refusing caller ref '${parsed.ref}'; expected one of ${TRUSTED_CALLER_REFS.join(", ")} (never a pull merge ref or feature branch)`
    );
  }

  if (!jobId) {
    throw new Error(
      `refusing empty github.job; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`
    );
  }
  if (!TRUSTED_CALLEE_JOB_ID.includes(jobId)) {
    throw new Error(
      `refusing github.job '${jobId}'; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`
    );
  }
}

/**
 * @param {{ prNumber?: string | number, runId?: string | number, runAttempt?: string | number }} ids
 */
export function expectedRehearsalBranchName(ids) {
  const prNumber = String(ids.prNumber ?? "");
  const runId = String(ids.runId ?? "");
  if (!/^[0-9]+$/.test(prNumber)) {
    throw new Error(`pr_number must be digits, got '${prNumber}'`);
  }
  if (!/^[0-9]+$/.test(runId)) {
    throw new Error(`run_id must be digits, got '${runId}'`);
  }
  return `cow/pr-${prNumber}-${runId}`;
}

/**
 * Delete is namespaced to this run's rehearsal branch. A supplied Neon
 * branch id is never trusted; the caller must resolve id → name and pass
 * the name (or we look the name up ourselves).
 *
 * @param {{
 *   branchName?: string,
 *   prNumber?: string | number,
 *   runId?: string | number,
 *   runAttempt?: string | number,
 * }} ctx
 */
export function assertDeleteTarget(ctx) {
  const branchName = String(ctx.branchName ?? "");
  if (!REHEARSAL_BRANCH_RE.test(branchName)) {
    throw new Error(
      `refusing delete of '${branchName}'; not in the cow/pr-<n>-<run> namespace`
    );
  }
  const expected = expectedRehearsalBranchName(ctx);
  if (branchName !== expected) {
    throw new Error(
      `refusing delete of '${branchName}'; expected '${expected}' for this pull_request_target run`
    );
  }
}

/**
 * @param {string} uses
 * @param {string} [label]
 */
export function assertShaPinnedCowUses(uses, label = "uses") {
  const value = String(uses ?? "");
  if (/@(main|master|HEAD)(?:$|[^0-9a-f])/.test(value) || /@refs\//.test(value)) {
    throw new Error(
      `${label} must not use a mutable ref (@main / @master / @HEAD / @refs/...); got ${value}`
    );
  }
  if (!TRUSTED_COW_USES_RE.test(value)) {
    throw new Error(
      `${label} must be ${TRUSTED_COW_USES_RE} (40-hex SHA pin); got ${value}`
    );
  }
}

function cliAuthenticateCaller() {
  assertTrustedCaller({
    eventName: process.env.EVENT_NAME,
    workflowRef: process.env.WORKFLOW_REF,
    repository: process.env.REPOSITORY,
    jobId: process.env.JOB_ID,
  });
  console.log("caller authenticated");
}

function cliAuthenticateDeleteTarget() {
  assertDeleteTarget({
    branchName: process.env.BRANCH_NAME,
    prNumber: process.env.PR_NUMBER,
    runId: process.env.RUN_ID,
    runAttempt: process.env.RUN_ATTEMPT,
  });
  console.log(`delete target authenticated: ${process.env.BRANCH_NAME}`);
}

function cliExpectedBranchName() {
  process.stdout.write(
    expectedRehearsalBranchName({
      prNumber: process.env.PR_NUMBER,
      runId: process.env.RUN_ID,
      runAttempt: process.env.RUN_ATTEMPT,
    })
  );
}

function main(argv) {
  const cmd = argv[2];
  if (cmd === "authenticate-caller") {
    cliAuthenticateCaller();
    return;
  }
  if (cmd === "authenticate-delete-target") {
    cliAuthenticateDeleteTarget();
    return;
  }
  if (cmd === "expected-branch-name") {
    cliExpectedBranchName();
    return;
  }
  throw new Error(
    `usage: neon-rehearsal-cow-guard.mjs authenticate-caller | authenticate-delete-target | expected-branch-name (got ${cmd ?? ""})`
  );
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  try {
    main(process.argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`::error::${message}`);
    process.exit(1);
  }
}
