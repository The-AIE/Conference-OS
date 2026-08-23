/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Structural + behavioural proofs for the shared actionlint runner (#1502).
 * Run: node --test scripts/lint-workflows.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import {
  ACTIONLINT_CHECKSUMS,
  ACTIONLINT_IGNORE_PATTERNS,
  ACTIONLINT_VERSION,
  CANCELLED_NOT_ALLOWED_DIAGNOSTIC,
  QUALITY_STEP_NAME,
  RUNNER_SCRIPT_PATH,
  buildActionlintArgs,
  runActionlint,
} from "./lint-workflows.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const runnerPath = join(repoRoot, RUNNER_SCRIPT_PATH);
const ciYamlPath = join(repoRoot, ".github", "workflows", "ci.yml");
const runnerSource = readFileSync(runnerPath, "utf8");
const ciYaml = readFileSync(ciYamlPath, "utf8");

const BAD_FIXTURE = `name: actionlint-cancelled-fixture
on: push
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - name: bad-env
        env:
          CANCELLED: \${{ cancelled() }}
        run: echo hi
`;

const GOOD_FIXTURE = `name: actionlint-job-status-fixture
on: push
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - name: legal-if
        if: \${{ job.status == 'cancelled' }}
        run: echo hi
`;

function qualityActionlintStep(doc = load(ciYaml)) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const job = doc.jobs?.quality;
  assert.ok(job && typeof job === "object", "missing quality job");
  assert.ok(Array.isArray(job.steps), "quality job must have steps");
  const step = job.steps.find(
    (entry) =>
      entry && typeof entry === "object" && entry.name === QUALITY_STEP_NAME
  );
  assert.ok(step, `missing quality step named "${QUALITY_STEP_NAME}"`);
  return step;
}

function writeFixture(body, name) {
  const dir = mkdtempSync(join(tmpdir(), "actionlint-fixture-"));
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

function runSharedRunnerCli(files) {
  return spawnSync(process.execPath, [runnerPath, ...files], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

test("quality job wires the shared runner as a failing gate", () => {
  const step = qualityActionlintStep();

  assert.equal(typeof step.run, "string", "actionlint step must have run:");
  assert.match(
    step.run,
    /node scripts\/lint-workflows\.mjs/,
    "step must invoke the shared runner"
  );
  assert.doesNotMatch(
    step.run,
    /actionlint\s+-version|-version/,
    "step must not be a -version no-op"
  );
  assert.doesNotMatch(
    step.run,
    /\|\|\s*(true|:)/,
    "step must not swallow failures with || true / || :"
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(step, "continue-on-error")
      ? step["continue-on-error"]
      : false,
    false,
    "continue-on-error must be absent or false"
  );
  assert.equal(
    step.if,
    undefined,
    "actionlint step must not have a skip if:"
  );

  // Version + checksum verification live in the shared runner the step invokes.
  assert.match(runnerSource, new RegExp(`ACTIONLINT_VERSION = "${ACTIONLINT_VERSION}"`));
  assert.match(
    runnerSource,
    new RegExp(ACTIONLINT_CHECKSUMS.linux_amd64)
  );
  assert.match(
    runnerSource,
    new RegExp(ACTIONLINT_CHECKSUMS.darwin_arm64)
  );
  assert.match(runnerSource, /assertSha256|Checksum mismatch/);
  assert.equal(ACTIONLINT_VERSION, "1.7.12");
  assert.equal(
    ACTIONLINT_CHECKSUMS.linux_amd64,
    "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8"
  );
});

test("shared runner ships a narrow ignore list that cannot swallow cancelled()", () => {
  assert.ok(
    Array.isArray(ACTIONLINT_IGNORE_PATTERNS),
    "ignore patterns must be an array"
  );
  assert.ok(
    ACTIONLINT_IGNORE_PATTERNS.length >= 1,
    "expected at least the production-migrate SC2016 ignore"
  );

  const sampleDiagnostic = `${CANCELLED_NOT_ALLOWED_DIAGNOSTIC}. "cancelled" is only available in "jobs.<job_id>.if", "jobs.<job_id>.steps.if". see https://docs.github.com/en/actions/learn-github-actions/contexts#context-availability for more details [expression]`;

  for (const pattern of ACTIONLINT_IGNORE_PATTERNS) {
    assert.equal(typeof pattern, "string");
    assert.ok(pattern.length > 0, "ignore pattern must be non-empty");
    const re = new RegExp(pattern);
    assert.equal(
      re.test(sampleDiagnostic),
      false,
      `-ignore pattern ${JSON.stringify(pattern)} matches the cancelled() diagnostic and would vacate the gate`
    );
    assert.equal(
      re.test(CANCELLED_NOT_ALLOWED_DIAGNOSTIC),
      false,
      `-ignore pattern ${JSON.stringify(pattern)} matches CANCELLED_NOT_ALLOWED_DIAGNOSTIC`
    );
  }

  // The deferred production-migrate finding must still be covered.
  const sc2016 =
    "shellcheck reported issue in this script: SC2016:info:4:29: Expressions don't expand in single quotes, use double quotes for that [shellcheck]";
  assert.ok(
    ACTIONLINT_IGNORE_PATTERNS.some((pattern) => new RegExp(pattern).test(sc2016)),
    "shipping ignore list must cover the production-migrate.yml SC2016 info finding"
  );

  const args = buildActionlintArgs();
  assert.deepEqual(
    args.filter((_, i, all) => all[i - 1] === "-ignore"),
    [...ACTIONLINT_IGNORE_PATTERNS]
  );
  assert.doesNotMatch(args.join("\0"), /-shellcheck=/);
});

test("shared runner catches cancelled() in step env and accepts job.status form", () => {
  const badPath = writeFixture(BAD_FIXTURE, "bad-cancelled.yml");
  const goodPath = writeFixture(GOOD_FIXTURE, "good-cancelled.yml");

  const bad = runSharedRunnerCli([badPath]);
  const badOut = `${bad.stdout}\n${bad.stderr}`;
  assert.notEqual(bad.status, 0, badOut);
  assert.match(badOut, /calling function "cancelled" is not allowed here/);

  const good = runSharedRunnerCli([goodPath]);
  const goodOut = `${good.stdout}\n${good.stderr}`;
  assert.equal(good.status, 0, goodOut);
});

test("checksum mismatch fails closed instead of skipping lint", () => {
  const goodPath = writeFixture(GOOD_FIXTURE, "checksum-probe.yml");
  const platformKey =
    process.platform === "linux"
      ? "linux_amd64"
      : process.platform === "darwin"
        ? "darwin_arm64"
        : null;
  assert.ok(platformKey, `unsupported test platform ${process.platform}`);

  const original = ACTIONLINT_CHECKSUMS[platformKey];
  const flipped = original.startsWith("a") ? `b${original.slice(1)}` : `a${original.slice(1)}`;
  const corrupted = {
    ...ACTIONLINT_CHECKSUMS,
    [platformKey]: flipped,
  };

  assert.throws(
    () =>
      runActionlint({
        files: [goodPath],
        checksums: corrupted,
        cacheDir: mkdtempSync(join(tmpdir(), "actionlint-bad-sum-")),
      }),
    /Checksum mismatch/
  );
});
