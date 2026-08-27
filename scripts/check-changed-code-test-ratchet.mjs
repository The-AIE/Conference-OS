#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Changed-code test ratchet (#1614).
 *
 * Newly ADDED files under src/lib (*.ts) or any src/app actions.ts must
 * be accompanied by a touch to some file under tests/ in the same PR.
 * Modified files are out of scope (that's #1610). This is not a
 * line-coverage floor and not a 1:1 path-mirrored spec-file check.
 *
 * Fail closed: if the PR diff cannot be computed, exit 1 with a clear
 * error. Never treat a git failure as "no new files found."
 *
 * Usage:
 *   node scripts/check-changed-code-test-ratchet.mjs --base <sha> --head <sha>
 *   node scripts/check-changed-code-test-ratchet.mjs --base <sha> --head <sha> --event "$GITHUB_EVENT_PATH"
 */

import { execFileSync } from "node:child_process";
import { readFileSync as defaultReadFileSync } from "node:fs";
import { isMainModule } from "./lib/is-main.mjs";
import { resolveComparisonCommits } from "./agent-quality-sensors-lib.mjs";

export const CHECK_NAME = "Changed-code test ratchet";
export const TEST_RATCHET_MARKER = "Test-ratchet";

/** `git diff` invocation that lists newly added paths only. */
export const GIT_DIFF_ADDED_ARGS = [
  "diff",
  "--name-status",
  "--diff-filter=A",
  "-z",
  "--end-of-options",
];

/** `git diff` invocation that lists every path the PR touches. */
export const GIT_DIFF_CHANGED_ARGS = [
  "diff",
  "--name-only",
  "-z",
  "--end-of-options",
];

const SRC_LIB_TS = /^src\/lib\/.+\.ts$/;
const ACTIONS_TS = /^src\/app\/(?:.*\/)?actions\.ts$/;
const DECLARATION_TS = /\.d\.ts$/;
const GENERATED_APP = /^src\/app\/(?:.*\/)?generated\.ts$/;
const GENERATED_REPORTS = /^src\/lib\/reports\/generated\//;
const TESTS_PATH = /^tests\//;

/**
 * Git's path model (and `--name-only -z` / `--name-status -z` output) uses
 * `/` as the only separator on every platform. A backslash in that output
 * is a literal filename character, not a separator. Do not rewrite `\` to
 * `/` or trim whitespace: both manufacture a false `tests/` match.
 *
 * @param {string} path
 * @returns {string}
 */
function gitPath(path) {
  return String(path ?? "");
}

function gitText(arguments_, { cwd } = {}) {
  try {
    return execFileSync("git", arguments_, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const detail =
      (typeof error.stderr === "string" && error.stderr.trim()) ||
      error.message;
    throw new Error(`git ${arguments_.join(" ")} failed: ${detail}`);
  }
}

/**
 * Split `git diff --name-only -z` output.
 *
 * Do not trim tokens: `-z` exists so a pathname with leading or trailing
 * whitespace survives intact. Trimming `" tests/unit/fake.test.ts"` (a
 * repository-root file whose name begins with a space) into
 * `"tests/unit/fake.test.ts"` would false-PASS the ratchet.
 *
 * Empty tokens (the trailing NUL) are dropped; whitespace-only names are kept.
 *
 * @param {string} output
 * @returns {string[]}
 */
export function parseNulPaths(output) {
  return String(output)
    .split("\0")
    .filter((path) => path.length > 0)
    .map(gitPath);
}

/**
 * Parse `git diff --name-status -z` and keep only newly-added paths
 * (status `A`). Renames (`R*`) and copies (`C*`) are not additions;
 * modified (`M`) files are #1610, not this ratchet.
 *
 * @param {string} output
 * @returns {string[]}
 */
export function addedPathsFromDiffNameStatus(output) {
  const tokens = String(output).split("\0");
  const paths = [];
  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index];
    if (!status) {
      index += 1;
      continue;
    }
    const code = status[0];
    if (code === "R" || code === "C") {
      index += 3;
      continue;
    }
    const path = tokens[index + 1];
    if (code === "A" && path) paths.push(gitPath(path));
    index += 2;
  }
  return paths;
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!["--base", "--head", "--event", "--body-file"].includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${argument} requires a value.`);
    }
    options[argument.slice(2)] = value;
    index += 1;
  }
  return options;
}

function workflowEscape(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

function failClosedDiffError(detail) {
  return (
    `${CHECK_NAME}: ERROR: could not compute the PR diff: ${detail}\n` +
    `The check fails closed when the diff cannot be computed; it does not pass as "no new files found."`
  );
}

/**
 * Generated / declaration files matching vitest.config.ts coverage.exclude.
 * @param {string} path
 */
export function isExcludedGeneratedPath(path) {
  const normalized = gitPath(path);
  return (
    DECLARATION_TS.test(normalized) ||
    GENERATED_APP.test(normalized) ||
    GENERATED_REPORTS.test(normalized)
  );
}

/**
 * Newly-added business-logic locations this ratchet cares about.
 * @param {string} path
 */
export function isTriggerPath(path) {
  const normalized = gitPath(path);
  if (isExcludedGeneratedPath(normalized)) return false;
  return SRC_LIB_TS.test(normalized) || ACTIONS_TS.test(normalized);
}

/**
 * @param {string} path
 */
export function isTestsPath(path) {
  return TESTS_PATH.test(gitPath(path));
}

/**
 * Parse `- Test-ratchet: untestable <reason>` from a PR body.
 * @param {string} body
 * @returns {{ valid: boolean, reason?: string, error?: string } | null}
 */
export function parseTestRatchetWaiver(body) {
  const pattern = new RegExp(
    `^\\s*-\\s+${TEST_RATCHET_MARKER}:\\s*(.*?)\\s*$`,
    "gim"
  );
  const values = [...String(body ?? "").matchAll(pattern)].map((match) =>
    match[1].trim()
  );
  if (values.length === 0) return null;
  if (values.length > 1) {
    return {
      valid: false,
      error: `PR body must contain at most one "- ${TEST_RATCHET_MARKER}:" marker.`,
    };
  }
  const match = values[0].match(/^untestable\s+(\S.*)$/i);
  if (!match) {
    return {
      valid: false,
      error: `"- ${TEST_RATCHET_MARKER}:" must match "untestable <reason>" (e.g. pure re-export or generated).`,
    };
  }
  return { valid: true, reason: match[1].trim() };
}

/**
 * @param {{ addedFiles?: string[], changedFiles?: string[], prBody?: string }} input
 */
export function evaluateRatchet({
  addedFiles = [],
  changedFiles = [],
  prBody = "",
} = {}) {
  const triggers = [...new Set(addedFiles.filter(isTriggerPath))].sort();
  const testsTouched = changedFiles.some(isTestsPath);
  const waiver = parseTestRatchetWaiver(prBody);

  if (triggers.length === 0) {
    return {
      passed: true,
      triggers,
      testsTouched,
      waiver,
      reason: "no-trigger",
    };
  }
  if (testsTouched) {
    return {
      passed: true,
      triggers,
      testsTouched,
      waiver,
      reason: "tests-touched",
    };
  }
  if (waiver?.valid) {
    return {
      passed: true,
      triggers,
      testsTouched,
      waiver,
      reason: "waiver",
    };
  }

  return {
    passed: false,
    triggers,
    testsTouched,
    waiver,
    reason: "missing-tests",
  };
}

/**
 * @param {{ passed: boolean, triggers: string[], testsTouched: boolean, waiver: ReturnType<typeof parseTestRatchetWaiver>, reason: string }} analysis
 */
export function formatRatchetMessage(analysis) {
  if (analysis.passed) {
    if (analysis.reason === "waiver") {
      return (
        `${CHECK_NAME}: PASS\n` +
        `Newly added business-logic file(s) with no tests/ change, accepted under "- ${TEST_RATCHET_MARKER}: untestable":\n` +
        analysis.triggers.map((path) => `  - ${path}`).join("\n") +
        `\nJustification: ${analysis.waiver?.reason}`
      );
    }
    if (analysis.reason === "tests-touched") {
      return (
        `${CHECK_NAME}: PASS\n` +
        `Newly added business-logic file(s) accompanied by a tests/ change:\n` +
        analysis.triggers.map((path) => `  - ${path}`).join("\n")
      );
    }
    return `${CHECK_NAME}: PASS\nNo newly added src/lib/*.ts or src/app/**/actions.ts files in this diff.`;
  }

  const waiverHint = analysis.waiver?.error
    ? `\n${analysis.waiver.error}`
    : "";
  return (
    `${CHECK_NAME}: FAIL\n` +
    `Newly added business-logic file(s) with no accompanying tests/ change:\n` +
    analysis.triggers.map((path) => `  - ${path}`).join("\n") +
    `\n\nAdd a test under tests/ that covers the new logic, or if the file is ` +
    `genuinely untestable (pure re-export or generated), add a one-line ` +
    `justification to the PR description:\n` +
    `  - ${TEST_RATCHET_MARKER}: untestable <reason>` +
    waiverHint
  );
}

/**
 * @param {string} base
 * @param {string} head
 * @param {{ runGit?: Function, cwd?: string }} [io]
 */
export function readAddedAndChangedFiles(base, head, io = {}) {
  const runGit = io.runGit ?? ((args) => gitText(args, { cwd: io.cwd }));
  const addedOutput = runGit([...GIT_DIFF_ADDED_ARGS, base, head]);
  const changedOutput = runGit([...GIT_DIFF_CHANGED_ARGS, base, head]);
  return {
    addedFiles: addedPathsFromDiffNameStatus(addedOutput),
    changedFiles: parseNulPaths(changedOutput),
  };
}

function loadPrBody(options, env, readFile) {
  if (options["body-file"]) {
    return readFile(options["body-file"], "utf8");
  }
  const eventPath = options.event ?? env.GITHUB_EVENT_PATH;
  if (!eventPath) return "";
  let event;
  try {
    event = JSON.parse(readFile(eventPath, "utf8"));
  } catch (error) {
    throw new Error(`could not read pull_request event file: ${error.message}`);
  }
  return event?.pull_request?.body ?? "";
}

function comparisonInputFromEvent(event) {
  const base = event?.pull_request?.base?.sha;
  const head = event?.pull_request?.head?.sha;
  if (!base || !head) {
    throw new Error(
      "missing pull_request.base.sha or pull_request.head.sha in the event payload"
    );
  }
  return { base, head };
}

/**
 * @param {{ argv?: string[], env?: NodeJS.ProcessEnv, runGit?: Function, cwd?: string, readFile?: Function }} [opts]
 */
export function runCheck(opts = {}) {
  const argv = opts.argv ?? [];
  const env = opts.env ?? process.env;
  const readFile = opts.readFile ?? defaultReadFileSync;
  const options = parseArguments(argv);

  let event = null;
  const eventPath = options.event ?? env.GITHUB_EVENT_PATH;
  if (eventPath && !options.base && !options.head) {
    try {
      event = JSON.parse(readFile(eventPath, "utf8"));
    } catch (error) {
      throw new Error(`could not read pull_request event file: ${error.message}`);
    }
  }

  const eventInput = event ? comparisonInputFromEvent(event) : {};
  const baseReference = options.base ?? eventInput.base;
  const headReference = options.head ?? eventInput.head;
  if (!baseReference || !headReference) {
    throw new Error(
      "missing --base/--head and no pull_request event with base/head SHAs"
    );
  }

  const runGit =
    opts.runGit ?? ((args) => gitText(args, { cwd: opts.cwd }));
  const revisions = resolveComparisonCommits(
    baseReference,
    headReference,
    runGit
  );
  const { addedFiles, changedFiles } = readAddedAndChangedFiles(
    revisions.base,
    revisions.head,
    { runGit }
  );
  const prBody = loadPrBody(options, env, readFile);
  const analysis = evaluateRatchet({ addedFiles, changedFiles, prBody });
  return {
    ...analysis,
    base: revisions.base,
    head: revisions.head,
    addedFiles,
    changedFiles,
    message: formatRatchetMessage(analysis),
  };
}

/**
 * @param {{ argv?: string[], env?: NodeJS.ProcessEnv, runGit?: Function, cwd?: string, readFile?: Function, log?: Function, error?: Function }} [opts]
 * @returns {number} process exit code
 */
export function main(opts = {}) {
  const log = opts.log ?? console.log;
  const error = opts.error ?? console.error;
  const env = opts.env ?? process.env;
  try {
    const result = runCheck(opts);
    if (result.passed) {
      log(result.message);
      return 0;
    }
    error(result.message);
    if (env.GITHUB_ACTIONS === "true") {
      error(`::error::${workflowEscape(result.message)}`);
    }
    return 1;
  } catch (err) {
    const message = failClosedDiffError(err.message);
    error(message);
    if (env.GITHUB_ACTIONS === "true") {
      error(`::error::${workflowEscape(message)}`);
    }
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main({ argv: process.argv.slice(2) });
}
