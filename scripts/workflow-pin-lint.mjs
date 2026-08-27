#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ancestry lint for same-repo reusable-workflow SHA pins (#1565).
 *
 * GitHub Actions resolves `uses: owner/repo/.github/workflows/file.yml@sha`
 * at that commit. A pin that is not an ancestor of the integration branch
 * (a dangling/gc'd SHA) creates **zero jobs** with no error naming the pin.
 * Shape-only 40-hex checks do not catch that; this one does.
 *
 * Walks job-level `uses:` via js-yaml (anchors/aliases resolve; comments and
 * `steps[].uses` are not references). Does not infer the integration branch
 * from HEAD / GITHUB_SHA of the branch being linted.
 *
 * In-flight re-pin allowance: a PR that edits the callee must re-pin the
 * caller to a commit carrying the new callee bytes — the trust suite
 * (`scripts/neon-rehearsal-trust.test.mjs`) compares the pinned callee to
 * the tree byte-for-byte — and no such commit can be an ancestor of the PR
 * base yet. `opts.headRef` therefore accepts a pin that is an ancestor of
 * the branch under review. It is not a hole in the #1565 check: a commit
 * reachable from no ref (the original bug) is an ancestor of neither ref,
 * and the `push` lint on the integration branch still runs base-only, so a
 * merge that orphans the pin (squash) is still caught there.
 *
 * CLI (no args, what `quality` runs):
 *   node scripts/workflow-pin-lint.mjs
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { isMainModule } from "./lib/is-main.mjs";

export const QUALITY_STEP_NAME = "Lint workflow pins";

export const RUNNER_SCRIPT_PATH = "scripts/workflow-pin-lint.mjs";

/** Same-repo reusable-workflow call: owner/repo/path@ref (owner/repo is case-insensitive). */
export const SAME_REPO_USES_RE =
  /^The-AIE\/conference-os\/(\.github\/workflows\/[^@]+\.ya?ml)@(.+)$/i;

export const FULL_SHA_RE = /^[0-9a-f]{40}$/;

export const REASON_NOT_FULL_SHA = "ref is not a full 40-hex commit SHA";
export const REASON_DOES_NOT_EXIST = "SHA does not exist in this repository";
export const REASON_MISSING_FILE = "workflow file not present at pinned commit";

/**
 * @param {string} baseRef
 * @returns {string}
 */
export function reasonNotAncestor(baseRef) {
  return `SHA exists but is not an ancestor of ${baseRef}`;
}

/**
 * @param {string} baseRef
 * @param {string} headRef
 * @returns {string}
 */
export function reasonNotAncestorOfEither(baseRef, headRef) {
  return `SHA exists but is not an ancestor of ${baseRef} or of ${headRef}`;
}

/**
 * @param {string} uses
 * @returns {{ workflowPath: string, ref: string } | null}
 */
export function parseSameRepoUses(uses) {
  const match = String(uses ?? "").match(SAME_REPO_USES_RE);
  if (!match) return null;
  return { workflowPath: match[1], ref: match[2] };
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 1-based line of the job-level `uses:` key for `jobId`. Extraction itself
 * comes from the parsed YAML document; this only maps an already-collected
 * job id back to a source line for the failure message.
 *
 * @param {string} source
 * @param {string} jobId
 * @returns {number | null}
 */
export function locateJobUsesLine(source, jobId) {
  const lines = String(source).split("\n");
  const escaped = escapeRegExp(jobId);
  const jobKey = new RegExp(
    `^(\\s*)(?:"${escaped}"|'${escaped}'|${escaped}):\\s*(.*)$`
  );
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trimStart().startsWith("#")) continue;
    const match = raw.match(jobKey);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2].trim();
    if (rest.startsWith("{") && /\buses:/.test(rest)) {
      return i + 1;
    }
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
      const nextIndent = (line.match(/^(\s*)/) ?? ["", ""])[1].length;
      if (nextIndent <= indent) break;
      if (/^(\s*)uses:\s*/.test(line)) return j + 1;
    }
  }
  return null;
}

/**
 * @param {string} gitCwd
 * @param {string[]} args
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
function git(gitCwd, args) {
  return spawnSync("git", args, {
    cwd: gitCwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * @param {string} gitCwd
 * @param {string} spec
 * @returns {boolean}
 */
function gitCatFileExists(gitCwd, spec) {
  return git(gitCwd, ["cat-file", "-e", spec]).status === 0;
}

/**
 * @param {string} gitCwd
 * @param {string} ancestor
 * @param {string} descendant
 * @returns {boolean}
 */
function gitIsAncestor(gitCwd, ancestor, descendant) {
  const result = git(gitCwd, [
    "merge-base",
    "--is-ancestor",
    ancestor,
    descendant,
  ]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
  throw new Error(
    `git merge-base --is-ancestor ${ancestor} ${descendant} failed: ${detail || `exit ${result.status}`}`
  );
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listWorkflowFiles(dir) {
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .map((name) => join(dir, name))
    .filter((abs) => statSync(abs).isFile())
    .sort();
}

/**
 * Collect every job-level `uses:` (reusable-workflow calls), not `steps[].uses`.
 * `sameRepo` is set when the resolved value matches SAME_REPO_USES_RE.
 *
 * @param {string} dir
 * @returns {Array<{
 *   file: string,
 *   line: number,
 *   jobId: string,
 *   uses: string,
 *   sha: string,
 *   workflowPath: string,
 *   sameRepo: boolean,
 *   parseError?: string,
 * }>}
 */
export function collectJobLevelUses(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`workflow-pin-lint: not a directory: ${dir}`);
  }

  /** @type {ReturnType<typeof collectJobLevelUses>} */
  const collected = [];

  for (const abs of listWorkflowFiles(dir)) {
    const file = basename(abs);
    const source = readFileSync(abs, "utf8");
    if (!source.trim()) continue;

    let doc;
    try {
      doc = load(source, { filename: abs });
    } catch (err) {
      collected.push({
        file,
        line: 1,
        jobId: "",
        uses: "",
        sha: "",
        workflowPath: "",
        sameRepo: false,
        parseError: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    if (!doc || typeof doc !== "object" || Array.isArray(doc)) continue;
    const jobs = /** @type {Record<string, unknown>} */ (doc).jobs;
    if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) continue;

    for (const [jobId, job] of Object.entries(jobs)) {
      if (!job || typeof job !== "object" || Array.isArray(job)) continue;
      const uses = /** @type {{ uses?: unknown }} */ (job).uses;
      if (typeof uses !== "string") continue;
      const parsed = parseSameRepoUses(uses);
      collected.push({
        file,
        line: locateJobUsesLine(source, jobId) ?? 1,
        jobId,
        uses,
        sha: parsed?.ref ?? "",
        workflowPath: parsed?.workflowPath ?? "",
        sameRepo: Boolean(parsed),
      });
    }
  }

  return collected;
}

/**
 * Lint same-repo reusable-workflow SHA pins in `dir`.
 *
 * `opts.baseRef` is the integration branch (PR base / main / release), never
 * HEAD of the branch being linted. Tests inject a synthetic ref here.
 *
 * `opts.headRef`, when set, is the branch under review: a pin that is not
 * yet on `baseRef` but is an ancestor of `headRef` is an in-flight re-pin
 * and passes. Omit it (the `push` lint) for base-only ancestry.
 *
 * @param {string} dir directory of workflow YAML files
 * @param {{ baseRef: string, gitCwd?: string, headRef?: string }} opts
 * @returns {{
 *   passed: boolean,
 *   failures: Array<{ file: string, line: number, sha: string, reason: string }>,
 *   checked: number,
 * }}
 */
export function lintWorkflowPins(dir, opts) {
  if (!opts || typeof opts.baseRef !== "string" || opts.baseRef.length === 0) {
    throw new Error(
      "lintWorkflowPins requires opts.baseRef (the integration branch); it is never inferred from HEAD"
    );
  }
  const gitCwd = opts.gitCwd ?? dir;
  const baseRef = opts.baseRef;
  const headRef =
    typeof opts.headRef === "string" && opts.headRef.length > 0
      ? opts.headRef
      : null;

  const failures = [];
  let checked = 0;

  for (const pin of collectJobLevelUses(dir)) {
    if (pin.parseError) {
      failures.push({
        file: pin.file,
        line: pin.line,
        sha: "",
        reason: `failed to parse YAML: ${pin.parseError}`,
      });
      continue;
    }
    if (!pin.sameRepo) continue;
    checked += 1;

    const ref = pin.sha;
    if (!FULL_SHA_RE.test(ref)) {
      failures.push({
        file: pin.file,
        line: pin.line,
        sha: ref,
        reason: REASON_NOT_FULL_SHA,
      });
      continue;
    }

    if (!gitCatFileExists(gitCwd, `${ref}^{commit}`)) {
      failures.push({
        file: pin.file,
        line: pin.line,
        sha: ref,
        reason: REASON_DOES_NOT_EXIST,
      });
      continue;
    }

    if (!gitIsAncestor(gitCwd, ref, baseRef)) {
      if (!headRef || !gitIsAncestor(gitCwd, ref, headRef)) {
        failures.push({
          file: pin.file,
          line: pin.line,
          sha: ref,
          reason: headRef
            ? reasonNotAncestorOfEither(baseRef, headRef)
            : reasonNotAncestor(baseRef),
        });
        continue;
      }
    }

    if (!gitCatFileExists(gitCwd, `${ref}:${pin.workflowPath}`)) {
      failures.push({
        file: pin.file,
        line: pin.line,
        sha: ref,
        reason: REASON_MISSING_FILE,
      });
    }
  }

  return { passed: failures.length === 0, failures, checked };
}

/**
 * Resolve the integration branch for the CLI. Never HEAD of a PR branch.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveCliBaseRef(env = process.env) {
  if (env.WORKFLOW_PIN_BASE_REF) return env.WORKFLOW_PIN_BASE_REF;

  if (env.GITHUB_EVENT_NAME === "pull_request") {
    const eventPath = env.GITHUB_EVENT_PATH;
    if (eventPath && existsSync(eventPath)) {
      const event = JSON.parse(readFileSync(eventPath, "utf8"));
      const sha = event?.pull_request?.base?.sha;
      if (typeof sha === "string" && sha.length > 0) return sha;
    }
    if (env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
    throw new Error(
      "pull_request event is missing pull_request.base.sha; refusing to infer HEAD"
    );
  }

  if (env.GITHUB_EVENT_NAME === "push" && env.GITHUB_SHA) {
    return env.GITHUB_SHA;
  }

  return "origin/main";
}

/**
 * The branch under review, whose commits an in-flight re-pin may name. Only
 * a `pull_request` run has one; a `push` run's base ref already is its head.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function resolveCliHeadRef(env = process.env) {
  if (env.WORKFLOW_PIN_HEAD_REF) return env.WORKFLOW_PIN_HEAD_REF;
  if (env.GITHUB_EVENT_NAME === "push") return undefined;
  return "HEAD";
}

/**
 * @param {{ file: string, line: number, sha: string, reason: string }} failure
 * @returns {string}
 */
export function formatFailure(failure) {
  return `${failure.file}:${failure.line}: ${failure.sha}: ${failure.reason}`;
}

function main(argv = process.argv.slice(2)) {
  let baseRefOverride;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base-ref") {
      baseRefOverride = argv[i + 1];
      i += 1;
    }
  }

  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(repoRoot, ".github", "workflows");
  const baseRef = baseRefOverride || resolveCliBaseRef();
  const headRef = resolveCliHeadRef();
  const result = lintWorkflowPins(dir, { gitCwd: repoRoot, baseRef, headRef });

  if (!result.passed) {
    for (const failure of result.failures) {
      console.error(formatFailure(failure));
    }
    process.exit(1);
  }

  console.log(
    `workflow-pin-lint: ${result.checked} same-repo pin(s) ok against ${baseRef}${
      headRef ? ` (in-flight re-pins allowed on ${headRef})` : ""
    }`
  );
}

if (isMainModule(import.meta.url)) {
  main();
}
