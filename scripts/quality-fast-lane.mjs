#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Quality fast-lane classifier (#1686).
 *
 * Decides whether the required `quality` job may skip the
 * `Unit + spec tests` step for this diff. Everything else in quality —
 * typecheck, every doc/workflow/boundary sensor, and the
 * repository-script tests — ALWAYS runs regardless of lane: those are
 * exactly the checks that can fail for docs- and workflow-only diffs
 * (the false-green class the issue warns about). ESLint is not part of
 * this job; the `lint` CI job runs `npm run lint` unconditionally, on
 * every lane and every event.
 *
 * Lanes, most→least conservative:
 *   full       — run the entire vitest suite (the default, and the answer
 *                to every doubt: unknown event shape, missing merge base,
 *                empty diff, classification error).
 *   tests-only — every changed file lives under tests/**: run exactly the
 *                changed test files plus SMOKE_TESTS.
 *   docs       — every changed file is documentation or a non-quality
 *                workflow: skip vitest entirely.
 *
 * Hard rules:
 *   - Any change to THIS workflow (`.github/workflows/ci.yml`), this
 *     script, or its test forces `full`. The gate must never be able to
 *     weaken itself in the same diff that exercises the weakening.
 *   - Any path beginning with `tests/integration/` forces `full` with
 *     empty vitest args, before the generic tests/** tests-only rule.
 *     The integration CI job owns those files. quality must not receive
 *     them as unit Vitest arguments.
 *   - Mixed diffs demote toward `full`: docs+tests → tests-only;
 *     anything + src/prisma/config → full.
 *
 * Output: GitHub Actions step outputs `lane` and `vitest_args`
 * (newline-safe, space-joined file list for the tests-only lane).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { getMainModuleStatus } from "./lib/is-main.mjs";

/** Files that force the full lane no matter what else changed. */
export const SELF_GUARD_FILES = [
  ".github/workflows/ci.yml",
  "scripts/quality-fast-lane.mjs",
  "scripts/quality-fast-lane.test.mjs",
  // tests/unit/test-lanes.test.ts checks that this workflow still runs the
  // nightly lane; a workflow-only diff must not skip that check.
  ".github/workflows/nightly-tests.yml",
];

/**
 * Small fixed smoke set for the tests-only lane: fast files covering the
 * highest-blast-radius seams (payments/webhook state and the shared
 * idempotency primitive). Keep this list short — it is latency, not
 * coverage; the full suite still runs for any src/prisma diff.
 */
export const SMOKE_TESTS = [
  "tests/unit/idempotency.test.ts",
  "tests/unit/stripe-webhook.test.ts",
];

const DOC_PATTERNS = [
  /^docs\//,
  // Markdown counts as documentation only in enumerated documentation
  // locations — a .md under src/ or tests/ could be imported at runtime
  // (raw loaders) and must not earn the docs lane (Codex review, #1716).
  /^[^/]+\.md$/i,
  /^\.github\/[^/]+\.md$/i,
  /^LICENSE$/,
  /^\.github\/workflows\//, // ci.yml itself is excluded via SELF_GUARD_FILES
];

const TEST_PATTERNS = [/^tests\//];

/**
 * Paths handed to the tests-only lane are interpolated into the workflow's
 * `run:` command. Filenames are PR-controlled, so anything outside this
 * strict allowlist (letters, digits, dot, dash, underscore, slash — no
 * spaces, no shell metacharacters) demotes the whole diff to the full
 * lane rather than ever reaching the command line.
 */
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

function matchesAny(path, patterns) {
  return patterns.some((re) => re.test(path));
}

/**
 * Pure classifier — exported for tests.
 *
 * @param {string[]} changedFiles repo-relative paths
 * @returns {{ lane: "full"|"tests-only"|"docs", vitestArgs: string[], reason: string }}
 */
export function classifyLane(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return { lane: "full", vitestArgs: [], reason: "empty or unknown diff" };
  }
  // No normalization of any kind before validation. Git's NUL-delimited
  // output already uses forward-slash repository pathnames; a literal
  // backslash in a filename must fail the allowlist AS-IS. Converting
  // backslashes first would alias `tests/unit\x.test.ts` (one weirdly
  // named file) onto the real `tests/unit/x.test.ts`, running the
  // unchanged lookalike instead of the changed file (Codex round-3).
  const files = changedFiles;

  const unsafe = files.filter((f) => !SAFE_PATH.test(f));
  if (unsafe.length > 0) {
    return {
      lane: "full",
      vitestArgs: [],
      reason: `path outside the safe-charset allowlist (${JSON.stringify(unsafe[0])})`,
    };
  }

  const selfGuard = files.filter((f) => SELF_GUARD_FILES.includes(f));
  if (selfGuard.length > 0) {
    return {
      lane: "full",
      vitestArgs: [],
      reason: `self-guard file changed (${selfGuard.join(", ")})`,
    };
  }

  // Before the tests/** tests-only rule. `tests/integration-notes.md`
  // does not match: the prefix includes the slash.
  const integration = files.filter((f) => f.startsWith("tests/integration/"));
  if (integration.length > 0) {
    return {
      lane: "full",
      vitestArgs: [],
      reason: `integration suite changed (${integration[0]})`,
    };
  }

  const nonDoc = files.filter((f) => !matchesAny(f, DOC_PATTERNS));
  if (nonDoc.length === 0) {
    return { lane: "docs", vitestArgs: [], reason: "docs/workflows/markdown only" };
  }

  const nonDocNonTest = nonDoc.filter((f) => !matchesAny(f, TEST_PATTERNS));
  if (nonDocNonTest.length === 0) {
    // The tests-only lane is allowed ONLY when every non-doc changed file
    // is itself a *.test.* / *.spec.* leaf. A helper, fixture, setup file,
    // or snapshot under tests/** can break an UNCHANGED dependent test
    // that only the full suite would run (Codex review, #1716).
    const isTestLeaf = (f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f);
    const supportFiles = nonDoc.filter((f) => !isTestLeaf(f));
    if (supportFiles.length > 0) {
      return {
        lane: "full",
        vitestArgs: [],
        reason: `test support file changed (${supportFiles[0]})`,
      };
    }
    // Only existing files can be handed to vitest (a deleted test file in
    // the diff must not fail the run by its absence).
    const runnable = nonDoc.filter((f) => fs.existsSync(f));
    const vitestArgs = [...new Set([...runnable, ...SMOKE_TESTS])].filter((f) =>
      fs.existsSync(f)
    );
    if (vitestArgs.length === 0) {
      return {
        lane: "full",
        vitestArgs: [],
        reason: "tests-only diff but no runnable test files resolved",
      };
    }
    return { lane: "tests-only", vitestArgs, reason: "tests/** only" };
  }

  return {
    lane: "full",
    vitestArgs: [],
    reason: `source-affecting paths present (${nonDocNonTest[0]}${nonDocNonTest.length > 1 ? `, +${nonDocNonTest.length - 1}` : ""})`,
  };
}

/**
 * Resolve the changed-file list from the trusted checkout's own git data:
 * merge-base(base, head)..head. Any failure → null → full lane.
 */
export function resolveChangedFiles({ baseSha, headSha }) {
  if (!/^[0-9a-f]{40}$/.test(baseSha ?? "") || !/^[0-9a-f]{40}$/.test(headSha ?? "")) {
    return null;
  }
  try {
    const mergeBase = execFileSync("git", ["merge-base", baseSha, headSha], {
      encoding: "utf8",
    }).trim();
    // --no-renames: a src → docs move must surface BOTH sides (the src
    // deletion and the docs addition) so the deletion forces the full
    // lane. Rename detection would collapse it to the destination path
    // only, hiding the source change entirely (Codex review, #1716).
    //
    // -z (NUL-separated) with NO per-entry trimming: trimming would
    // sanitize a leading/trailing-whitespace filename BEFORE the
    // safe-charset validation ever sees it, letting the trimmed
    // lookalike classify as a clean test path while the real on-disk
    // file (with the space) never reaches vitest — a false green
    // (Codex round-2, #1716). With -z, paths arrive byte-exact and
    // unquoted; the allowlist then rejects any whitespace outright.
    const out = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", `${mergeBase}..${headSha}`],
      { encoding: "utf8" }
    );
    return out.split("\0").filter((entry) => entry.length > 0);
  } catch {
    return null;
  }
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const baseSha = process.env.FAST_LANE_BASE_SHA ?? "";
  const headSha = process.env.FAST_LANE_HEAD_SHA ?? "";

  let result;
  if (eventName !== "pull_request") {
    // push/main builds and anything unrecognized keep the full gate.
    result = { lane: "full", vitestArgs: [], reason: `event ${eventName || "unknown"} keeps full lane` };
  } else {
    try {
      const changed = resolveChangedFiles({ baseSha, headSha });
      result =
        changed === null
          ? { lane: "full", vitestArgs: [], reason: "could not resolve merge-base diff" }
          : classifyLane(changed);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      result = {
        lane: "full",
        vitestArgs: [],
        reason: `classification failed: ${detail || "unknown error"}`,
      };
    }
  }

  console.log(`quality-fast-lane: lane=${result.lane} (${result.reason})`);
  if (result.lane === "tests-only") {
    console.log(`quality-fast-lane: vitest files: ${result.vitestArgs.join(" ")}`);
  }

  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    fs.appendFileSync(
      outFile,
      `lane=${result.lane}\nvitest_args=${result.vitestArgs.join(" ")}\n`
    );
  }
}

const mainModuleStatus = getMainModuleStatus(import.meta.url);
if (mainModuleStatus === "main") {
  main();
} else if (mainModuleStatus === "unknown") {
  throw new Error("Unable to verify the quality fast-lane CLI entry point");
}
