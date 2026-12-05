/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Behavioural + structural tests for detect-prisma-paths (#1428).
 *
 * The detector is scripts/detect-schema-paths.mjs. Assertions execute that
 * script (and the workflow's structurally extracted `run` block under bash
 * with a stubbed `git`) and check the resulting schema= value. They do not
 * grep workflow text or validate a POSIX ERE with `new RegExp`.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import {
  SCHEMA_PATH_EXACT_FILES,
  SCHEMA_PATH_PREFIXES,
  classifyChangedFiles,
  formatGithubOutput,
  isSchemaRelevantPath,
  schemaPathPosixEre,
} from "./detect-schema-paths.mjs";

const repoRoot = resolveRepoRoot();
const workflowPath = join(
  repoRoot,
  ".github/workflows/neon-schema-rehearsal.yml"
);
const detectorScript = join(repoRoot, "scripts/detect-schema-paths.mjs");
const fixturesDir = join(
  repoRoot,
  "tests/fixtures/schema-detect-mutations"
);

const REQUIRED_TRIGGER_PATHS = [
  "prisma/schema.prisma",
  "prisma/migrations/20260101000000_x/migration.sql",
  ".github/workflows/schema-migration-guard.yml",
  ".github/workflows/neon-schema-rehearsal.yml",
  ".github/workflows/neon-rehearsal-cow.yml",
  "scripts/neon-rehearsal-cow-guard.mjs",
  "scripts/neon-rehearsal-resources.mjs",
  "scripts/neon-rehearsal-initialize.mjs",
  "scripts/neon-rehearsal-rollback.mjs",
  "scripts/schema-diff-guard.mjs",
  "scripts/detect-schema-paths.mjs",
  "prisma.config.ts",
  "vitest.config.ts",
];

const UNRELATED_PATHS = [
  "docs/whatever.md",
  "scripts/detect-e2e-paths.mjs",
  "scripts/neon-rehearsal-resources.test.mjs",
  "scripts/neon-rehearsal-initialize.test.mjs",
  ".github/workflows/ci.yml",
  "src/lib/db.ts",
  "package-lock.json",
];

function resolveRepoRoot() {
  return fileURLToPath(new URL("..", import.meta.url));
}

const DETECT_SCHEMA_OUTPUT = "${{ steps.detect.outputs.schema }}";
// Three-clause strengthening of the two-clause pin that lived on the
// pull_request_target caller (#1536): schema-true AND same-repo AND not
// Dependabot. A lockfile or action bump must not provision a live Neon
// COW branch (cost, and npm ci from an untrusted lockfile).
const REHEARSAL_IF =
  "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]'";

/**
 * Walk the parsed workflow object to the detect-prisma-paths / detect step.
 * Comments are not in the object, so a decoy "# Reference for detect-prisma-paths:"
 * cannot satisfy this.
 * @param {unknown} doc
 */
export function extractDetectStep(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  assert.equal(typeof jobs, "object", "workflow must have jobs");
  const job = jobs?.["detect-prisma-paths"];
  assert.ok(job && typeof job === "object", "missing detect-prisma-paths job");
  const steps = /** @type {{ steps?: unknown }} */ (job).steps;
  assert.ok(Array.isArray(steps), "detect-prisma-paths must have steps");
  const step = steps.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      /** @type {{ id?: unknown }} */ (entry).id === "detect"
  );
  assert.ok(step, "missing detect step (id: detect)");
  return /** @type {{ run?: string, env?: Record<string, string> }} */ (step);
}

/**
 * @param {string} yamlText
 */
export function extractDetectRun(yamlText) {
  const step = extractDetectStep(load(yamlText));
  assert.equal(typeof step.run, "string", "detect step must have a run script");
  return { run: step.run, env: step.env ?? {} };
}

/**
 * Pin the detect-prisma-paths → neon-schema-rehearsal decision chain (#1431).
 * Parse the workflow object structurally; do not indexOf the YAML text.
 * @param {unknown} doc
 */
export function assertDetectRehearsalWiring(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  assert.equal(typeof jobs, "object", "workflow must have jobs");

  const detectJob = jobs?.["detect-prisma-paths"];
  assert.ok(
    detectJob && typeof detectJob === "object",
    "missing detect-prisma-paths job"
  );
  // The producer must be unconditional. An `if` on detect-prisma-paths (or
  // on the id: detect step) skips the job/step, leaves outputs.schema empty,
  // and makes neon-schema-rehearsal's condition false — the gate is dead
  // while the rest of the wiring still looks correct. A future legitimate
  // producer condition is a deliberate decision that should break this test
  // and be re-reviewed. Present-but-truthy (`if: true`) is still a failure:
  // the contract is "no condition on the producer", not "no falsy condition".
  assert.ok(
    !Object.hasOwn(detectJob, "if"),
    `detect-prisma-paths must have no if: (unconditional producer); got if: ${JSON.stringify(/** @type {{ if?: unknown }} */ (detectJob).if)}`
  );
  const outputs = /** @type {{ outputs?: Record<string, unknown> }} */ (
    detectJob
  ).outputs;
  assert.equal(
    outputs?.schema,
    DETECT_SCHEMA_OUTPUT,
    `detect-prisma-paths.outputs.schema must be ${DETECT_SCHEMA_OUTPUT}, got ${JSON.stringify(outputs?.schema)}`
  );

  const detectStep = extractDetectStep(doc);
  assert.equal(
    /** @type {{ id?: unknown }} */ (detectStep).id,
    "detect",
    "the step producing outputs.schema must carry id: detect"
  );
  assert.ok(
    !Object.hasOwn(detectStep, "if"),
    `detect step (id: detect) must have no if: (unconditional producer); got if: ${JSON.stringify(/** @type {{ if?: unknown }} */ (detectStep).if)}`
  );

  const rehearsal = jobs?.["neon-schema-rehearsal"];
  assert.ok(
    rehearsal && typeof rehearsal === "object",
    "missing neon-schema-rehearsal job"
  );
  const rehearsalJob = /** @type {{ if?: unknown, needs?: unknown }} */ (
    rehearsal
  );
  assert.equal(
    rehearsalJob.if,
    REHEARSAL_IF,
    `neon-schema-rehearsal.if must be ${REHEARSAL_IF}, got ${JSON.stringify(rehearsalJob.if)}`
  );

  const needs = rehearsalJob.needs;
  const needsList = Array.isArray(needs) ? needs : [needs];
  assert.ok(
    needsList.includes("detect-prisma-paths"),
    `neon-schema-rehearsal.needs must include detect-prisma-paths, got ${JSON.stringify(needs)}`
  );
}

/**
 * Validate a POSIX ERE with grep -E, never `new RegExp`.
 * @param {string} pattern
 * @param {string} line
 */
function grepE(pattern, line) {
  return spawnSync("grep", ["-E", "-e", pattern], {
    encoding: "utf8",
    input: `${line}\n`,
  });
}

/**
 * @param {string} scriptPath
 * @param {string[]} files
 */
function runNodeDetector(scriptPath, files) {
  const dir = mkdtempSync(join(tmpdir(), "detect-schema-paths-"));
  const githubOutput = join(dir, "github-output");
  writeFileSync(githubOutput, "");
  const result = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8",
    input: files.join("\n") + (files.length ? "\n" : ""),
    env: { ...process.env, GITHUB_OUTPUT: githubOutput },
  });
  const output = readFileSync(githubOutput, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { ...result, githubOutput: output };
}

/**
 * Execute a workflow `run` script under bash with a stubbed `git` so the
 * same shell the workflow uses produces the schema= verdict.
 * @param {string} runScript
 * @param {string[]} files
 * @param {Record<string, string>} [extraEnv]
 */
function runWorkflowDetectStep(runScript, files, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "schema-detect-step-"));
  const githubOutput = join(dir, "github-output");
  const changedList = join(dir, "changed.txt");
  writeFileSync(githubOutput, "");
  writeFileSync(
    changedList,
    files.join("\n") + (files.length ? "\n" : "")
  );
  const gitPath = join(dir, "git");
  writeFileSync(
    gitPath,
    `#!/bin/bash
set -euo pipefail
if [ "\${1:-}" = "fetch" ]; then
  exit 0
fi
if [ "\${1:-}" = "merge-base" ]; then
  echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  exit 0
fi
if [ "\${1:-}" = "diff" ]; then
  cat "$(dirname "$0")/changed.txt"
  exit 0
fi
echo "unexpected git invocation: $*" >&2
exit 1
`
  );
  chmodSync(gitPath, 0o755);

  const result = spawnSync("bash", ["-c", runScript], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_OUTPUT: githubOutput,
      BASE_REF: extraEnv.BASE_REF ?? "main",
      PR_NUMBER: extraEnv.PR_NUMBER ?? "1",
      ...extraEnv,
    },
  });
  const output = readFileSync(githubOutput, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { ...result, githubOutput: output };
}

/**
 * @param {{ status: number | null, stderr: string, githubOutput: string }} result
 */
function assertSchemaTrue(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.githubOutput, /^schema=true$/m);
  assert.doesNotMatch(result.githubOutput, /^schema=false$/m);
}

/**
 * @param {{ status: number | null, stderr: string, githubOutput: string }} result
 */
function assertSchemaFalse(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.githubOutput, /^schema=false$/m);
  assert.doesNotMatch(result.githubOutput, /^schema=true$/m);
}

const realWorkflow = readFileSync(workflowPath, "utf8");
const realDetect = extractDetectRun(realWorkflow);

test("the workflow calls this script and does not keep a second PATTERN copy", () => {
  assert.match(realDetect.run, /node scripts\/detect-schema-paths\.mjs/);
  assert.doesNotMatch(realDetect.run, /\bPATTERN=/);
  assert.doesNotMatch(realDetect.run, /grep\s+-qE/);
  assert.doesNotMatch(
    SCHEMA_PATH_PREFIXES.join("\0"),
    /(^|\0)scripts\/(\0|$)/
  );
});

test("github.base_ref is passed through step env, not interpolated into the shell", () => {
  assert.equal(realDetect.env.BASE_REF, "${{ github.base_ref }}");
  assert.equal(
    realDetect.env.PR_NUMBER,
    "${{ github.event.pull_request.number }}"
  );
  assert.match(realDetect.run, /origin\/\$\{BASE_REF\}/);
  assert.match(realDetect.run, /refs\/pull\/\$\{PR_NUMBER\}\/merge/);
  assert.doesNotMatch(realDetect.run, /github\.base_ref/);
  assert.doesNotMatch(realDetect.run, /github\.event/);
});

test("detect step consumes the complete changed-file list (no grep -q pipe)", () => {
  assert.match(realDetect.run, /git diff --name-only/);
  assert.match(realDetect.run, /node scripts\/detect-schema-paths\.mjs/);
  const uncommented = realDetect.run
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(uncommented, /grep\s+-q/);
});

test("a changed-file list of only prisma/schema.prisma emits schema=true", () => {
  const classified = classifyChangedFiles(["prisma/schema.prisma"]);
  assert.equal(classified.schema, true);
  assert.deepEqual(classified.matched, ["prisma/schema.prisma"]);
  assert.equal(formatGithubOutput(classified), "schema=true\n");

  const cli = runNodeDetector(detectorScript, ["prisma/schema.prisma"]);
  assertSchemaTrue(cli);
  assert.match(cli.stdout, /Neon schema rehearsal required/);
  assert.match(cli.stdout, /prisma\/schema\.prisma/);
});

test("docs-only and other-workflow-only lists emit schema=false (#648)", () => {
  const classified = classifyChangedFiles(UNRELATED_PATHS);
  assert.equal(classified.schema, false);
  assert.equal(formatGithubOutput(classified), "schema=false\n");

  const cli = runNodeDetector(detectorScript, UNRELATED_PATHS);
  assertSchemaFalse(cli);
  assert.match(cli.stdout, /Neon schema rehearsal skipped/);
});

for (const file of REQUIRED_TRIGGER_PATHS) {
  test(`${file} triggers schema=true (#1428)`, () => {
    assert.equal(isSchemaRelevantPath(file), true, file);
    assert.equal(classifyChangedFiles([file]).schema, true, file);
    const cli = runNodeDetector(detectorScript, [file]);
    assertSchemaTrue(cli);
  });
}

test("structurally extracted workflow run emits schema=true for prisma/schema.prisma", () => {
  const result = runWorkflowDetectStep(realDetect.run, [
    "prisma/schema.prisma",
  ]);
  assertSchemaTrue(result);
  assert.match(result.stdout, /Neon schema rehearsal required/);
});

test("structurally extracted workflow run emits schema=false for docs-only", () => {
  const result = runWorkflowDetectStep(realDetect.run, ["docs/whatever.md"]);
  assertSchemaFalse(result);
});

test("a >64KB changed-file list with an early match emits schema=true", () => {
  const files = ["prisma/schema.prisma"];
  for (let i = 0; i < 5000; i += 1) {
    files.push(`docs/unrelated/pad-${String(i).padStart(4, "0")}.md`);
  }
  const payload = files.join("\n") + "\n";
  assert.ok(payload.length > 64 * 1024, payload.length);

  const cli = runNodeDetector(detectorScript, files);
  assertSchemaTrue(cli);

  const viaWorkflow = runWorkflowDetectStep(realDetect.run, files);
  assertSchemaTrue(viaWorkflow);
});

test("exported POSIX ERE is accepted by grep -E and agrees with the JS matcher", () => {
  const pattern = schemaPathPosixEre();
  const sample = [...REQUIRED_TRIGGER_PATHS, ...UNRELATED_PATHS];
  for (const file of sample) {
    const grep = grepE(pattern, file);
    assert.notEqual(
      grep.status,
      2,
      `grep -E rejected pattern against ${file}: ${grep.stderr}`
    );
    const grepMatch = grep.status === 0;
    assert.equal(
      isSchemaRelevantPath(file),
      grepMatch,
      `${file}: JS=${isSchemaRelevantPath(file)} grep=${grepMatch}`
    );
  }
});

test("mutation (a) swap-outputs fixture emits schema=false for a prisma match", () => {
  const fixture = join(fixturesDir, "a-swap-outputs.mjs");
  const result = runNodeDetector(fixture, ["prisma/schema.prisma"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.githubOutput, /^schema=false$/m);

  assert.throws(
    () => assertSchemaTrue(result),
    /schema=true/
  );
});

test("mutation (b) invalid-ERE fixture is rejected by grep -E and emits schema=false", () => {
  const yaml = readFileSync(join(fixturesDir, "b-invalid-ere.yml"), "utf8");
  const { run } = extractDetectRun(yaml);
  const assigned = run.match(/PATTERN='([^']+)'/);
  assert.ok(assigned, "fixture must assign PATTERN");
  const grep = grepE(assigned[1], "prisma/schema.prisma");
  // BSD grep exits 2 (invalid ERE); GNU grep exits 1 (no match). Both are non-zero.
  assert.notEqual(
    grep.status,
    0,
    `expected grep -E to reject the lookahead ERE, got status=${grep.status} stderr=${grep.stderr}`
  );

  const result = runWorkflowDetectStep(run, ["prisma/schema.prisma"]);
  assert.match(result.githubOutput, /^schema=false$/m);
  assert.throws(
    () => assertSchemaTrue(result),
    /schema=true/
  );
});

test("mutation (c) decoy comment does not fool structural parse", () => {
  const yaml = readFileSync(join(fixturesDir, "c-decoy-comment.yml"), "utf8");

  const start = yaml.indexOf("detect-prisma-paths:");
  assert.ok(start >= 0);
  const rest = yaml.slice(start);
  const nextJob = rest.search(/\n  [a-zA-Z0-9_-]+:/);
  const heuristic = nextJob === -1 ? rest : rest.slice(0, nextJob);
  assert.match(heuristic, /PATTERN=/);
  assert.match(heuristic, /schema=true/);
  assert.doesNotMatch(heuristic, /if false/);

  const { run } = extractDetectRun(yaml);
  assert.match(run, /if false/);
  assert.doesNotMatch(run, /detect-schema-paths/);

  const result = runWorkflowDetectStep(run, ["prisma/schema.prisma"]);
  assert.match(result.githubOutput, /^schema=false$/m);
  assert.throws(
    () => assertSchemaTrue(result),
    /schema=true/
  );
});

test("real detect step is not the decoy or the inverted/invalid-ERE fixtures", () => {
  assert.doesNotMatch(realDetect.run, /if false/);
  assert.doesNotMatch(realDetect.run, /\(\?\!/);
  assert.match(realDetect.run, /node scripts\/detect-schema-paths\.mjs/);
});

test("detect-prisma-paths.outputs.schema maps the detect step and gates neon-schema-rehearsal (#1431)", () => {
  const doc = load(realWorkflow);
  assertDetectRehearsalWiring(doc);
});

test("mutation (d) typo'd job output mapping fails the detect→rehearsal wiring contract", () => {
  const yaml = readFileSync(join(fixturesDir, "d-typo-output.yml"), "utf8");
  const doc = load(yaml);
  assert.throws(
    () => assertDetectRehearsalWiring(doc),
    /schmea/
  );
});

test("mutation (e) disabled consumer (if: false) fails the detect→rehearsal wiring contract", () => {
  const yaml = readFileSync(
    join(fixturesDir, "e-disabled-consumer.yml"),
    "utf8"
  );
  const doc = load(yaml);
  assert.throws(
    () => assertDetectRehearsalWiring(doc),
    /got false/
  );
});

test("mutation (f) inverted consumer (== 'false') fails the detect→rehearsal wiring contract", () => {
  const yaml = readFileSync(
    join(fixturesDir, "f-inverted-consumer.yml"),
    "utf8"
  );
  const doc = load(yaml);
  assert.throws(
    () => assertDetectRehearsalWiring(doc),
    /== 'false'/
  );
});

test("mutation (g) disabled producer step (if: false) fails the detect→rehearsal wiring contract", () => {
  const yaml = readFileSync(
    join(fixturesDir, "g-disabled-producer-step.yml"),
    "utf8"
  );
  const doc = load(yaml);
  assert.throws(
    () => assertDetectRehearsalWiring(doc),
    /detect step \(id: detect\) must have no if/
  );
});

test("mutation (h) disabled producer job (if: false) fails the detect→rehearsal wiring contract", () => {
  const yaml = readFileSync(
    join(fixturesDir, "h-disabled-producer-job.yml"),
    "utf8"
  );
  const doc = load(yaml);
  assert.throws(
    () => assertDetectRehearsalWiring(doc),
    /detect-prisma-paths must have no if/
  );
});
