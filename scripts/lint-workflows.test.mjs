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
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import {
  ACTIONLINT_BINARY_CHECKSUMS,
  ACTIONLINT_CHECKSUMS,
  ACTIONLINT_CONFIG_PATH,
  ACTIONLINT_VERSION,
  CANCELLED_NOT_ALLOWED_DIAGNOSTIC,
  QUALITY_STEP_NAME,
  RUNNER_SCRIPT_PATH,
  buildActionlintArgs,
  ensureActionlintBinary,
  runActionlint,
} from "./lint-workflows.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const runnerPath = join(repoRoot, RUNNER_SCRIPT_PATH);
const ciYamlPath = join(repoRoot, ".github", "workflows", "ci.yml");
const runnerSource = readFileSync(runnerPath, "utf8");
const ciYaml = readFileSync(ciYamlPath, "utf8");
const configPath = join(repoRoot, ACTIONLINT_CONFIG_PATH);
const actionlintConfig = load(readFileSync(configPath, "utf8"));

/** A `run:` an author wrote expecting expansion, silently getting a literal. */
const SC2016_FIXTURE = `name: sc2016-fixture
on: push
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - name: literal
        run: echo 'commit is \$GITHUB_SHA'
`;

const SC2016_DIAGNOSTIC =
  "shellcheck reported issue in this script: SC2016:info:4:29: Expressions don't expand in single quotes, use double quotes for that [shellcheck]";

/** Build a throwaway project so no-arg discovery has a root to walk. */
function makeProject(files) {
  const dir = mkdtempSync(join(tmpdir(), "actionlint-project-"));
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, ".github", "workflows", name), body);
  }
  return dir;
}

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
  assert.match(
    runnerSource,
    new RegExp(ACTIONLINT_BINARY_CHECKSUMS.linux_amd64)
  );
  assert.match(
    runnerSource,
    new RegExp(ACTIONLINT_BINARY_CHECKSUMS.darwin_arm64)
  );
  assert.match(runnerSource, /assertSha256|Checksum mismatch/);
  assert.equal(ACTIONLINT_VERSION, "1.7.12");
  assert.equal(
    ACTIONLINT_CHECKSUMS.linux_amd64,
    "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8"
  );
});

test("quality checkout does not persist credentials for PR-authored npm/vitest (#1538)", () => {
  const job = load(ciYaml).jobs.quality;
  const checkout = job.steps.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof entry.uses === "string" &&
      entry.uses.startsWith("actions/checkout@")
  );
  assert.ok(checkout, "quality job must check out the tree");
  assert.equal(
    checkout.with?.["persist-credentials"],
    false,
    "quality runs PR-authored npm ci / prisma / eslint / vitest; the job token must not sit in .git/config"
  );
});

test("quality prefetches the rehearsal callee pin before PR-authored code runs (#1538)", () => {
  const steps = load(ciYaml).jobs.quality.steps;
  const prefetchIndex = steps.findIndex(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof entry.run === "string" &&
      /neon-rehearsal-cow/.test(entry.run) &&
      /git fetch\b[^\n]*origin/.test(entry.run)
  );
  assert.ok(
    prefetchIndex >= 0,
    "the pin commit is not always reachable from main, so quality must fetch it while it still has a credential"
  );
  const npmIndex = steps.findIndex(
    (entry) =>
      entry && typeof entry === "object" && /^npm ci\b/.test(String(entry.run ?? ""))
  );
  assert.ok(npmIndex >= 0, "quality job must install dependencies");
  assert.ok(
    prefetchIndex < npmIndex,
    "the prefetch must happen before any PR-authored code runs"
  );
});

const PERSIST_CREDENTIALS_FALSE_WORKFLOWS = [
  "ci.yml",
  "security-gate.yml",
  "agent-mutation-proof-execute.yml",
  "clerk-authz-matrix.yml",
  "dco.yml",
  "merge-cadence-report.yml",
  "release.yml",
  "schema-migration-guard.yml",
  "sensor-health.yml",
  "status-refresh.yml",
];

test("#1538 named-workflow checkouts set persist-credentials: false; origin fetches use extraheader", () => {
  const extraheader = /http\.https:\/\/github\.com\/\.extraheader/;
  let checkoutCount = 0;
  for (const name of PERSIST_CREDENTIALS_FALSE_WORKFLOWS) {
    const doc = load(
      readFileSync(join(repoRoot, ".github", "workflows", name), "utf8")
    );
    for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
      if (!job || typeof job !== "object") continue;
      if (typeof job.uses === "string") continue;
      for (const step of job.steps ?? []) {
        if (!step || typeof step !== "object") continue;
        const uses = String(step.uses ?? "");
        if (uses.startsWith("actions/checkout@")) {
          checkoutCount += 1;
          assert.equal(
            step.with?.["persist-credentials"],
            false,
            `${name} job ${jobId}: checkout must set persist-credentials: false`
          );
        }
        const uncommented = String(step.run ?? "")
          .split("\n")
          .filter((line) => !line.trimStart().startsWith("#"))
          .join("\n");
        if (/\bgit\s+fetch\b/.test(uncommented) && /\borigin\b/.test(uncommented)) {
          assert.match(
            uncommented,
            extraheader,
            `${name} job ${jobId}: origin fetch after persist-credentials: false must inject http extraheader`
          );
        }
      }
    }
  }
  assert.equal(
    checkoutCount,
    15,
    "the 10 named workflows have 15 checkouts (14 previously lacking persist-credentials plus security-gate sast)"
  );
});

test("waivers are path-scoped config entries, never a repo-wide -ignore flag", () => {
  const args = buildActionlintArgs();
  assert.deepEqual(args, ["-config-file", configPath]);
  assert.doesNotMatch(
    args.join("\0"),
    /-ignore/,
    "-ignore matches error messages repo-wide and would pre-waive the same finding in every workflow"
  );
  assert.doesNotMatch(args.join("\0"), /-shellcheck=/);
  assert.doesNotMatch(
    runnerSource,
    /"-ignore"/,
    "the runner must not reintroduce a repo-wide ignore flag"
  );

  const paths = actionlintConfig?.paths;
  assert.ok(paths && typeof paths === "object", "config must declare paths:");
  const scoped = Object.keys(paths);
  assert.deepEqual(
    scoped,
    [".github/workflows/production-migrate.yml"],
    "the only waived path should still be the documented production-migrate one"
  );

  const sampleDiagnostic = `${CANCELLED_NOT_ALLOWED_DIAGNOSTIC}. "cancelled" is only available in "jobs.<job_id>.if", "jobs.<job_id>.steps.if". see https://docs.github.com/en/actions/learn-github-actions/contexts#context-availability for more details [expression]`;

  for (const [path, entry] of Object.entries(paths)) {
    const patterns = entry?.ignore;
    assert.ok(Array.isArray(patterns) && patterns.length > 0, `${path} needs ignore patterns`);
    for (const pattern of patterns) {
      assert.equal(typeof pattern, "string");
      assert.ok(pattern.length > 0, "ignore pattern must be non-empty");
      const re = new RegExp(pattern);
      assert.equal(
        re.test(sampleDiagnostic),
        false,
        `ignore pattern ${JSON.stringify(pattern)} matches the cancelled() diagnostic and would vacate the gate`
      );
      assert.equal(
        re.test(CANCELLED_NOT_ALLOWED_DIAGNOSTIC),
        false,
        `ignore pattern ${JSON.stringify(pattern)} matches CANCELLED_NOT_ALLOWED_DIAGNOSTIC`
      );
    }
  }

  // The deferred production-migrate finding must still be covered.
  const migrate = paths[".github/workflows/production-migrate.yml"].ignore;
  assert.ok(
    migrate.some((pattern) => new RegExp(pattern).test(SC2016_DIAGNOSTIC)),
    "the scoped waiver must still cover the production-migrate.yml SC2016 info finding"
  );
});

test("the SC2016 waiver applies to production-migrate.yml and to nothing else", () => {
  // Same offending content under two names: only the waived path may pass.
  const project = makeProject({
    "production-migrate.yml": SC2016_FIXTURE,
    "unrelated-probe.yml": SC2016_FIXTURE,
  });

  const waived = runActionlint({
    files: [".github/workflows/production-migrate.yml"],
    cwd: project,
  });
  assert.equal(
    waived.status,
    0,
    `documented waiver stopped working: ${waived.stdout}${waived.stderr}`
  );

  const caught = runActionlint({
    files: [".github/workflows/unrelated-probe.yml"],
    cwd: project,
  });
  assert.notEqual(
    caught.status,
    0,
    "an unrelated workflow's SC2016 was suppressed — the waiver has gone repo-wide again"
  );
  assert.match(`${caught.stdout}${caught.stderr}`, /SC2016/);
});

test("the shipping no-argument invocation really scans .github/workflows", () => {
  // CI runs `node scripts/lint-workflows.mjs` with no arguments. The fixture
  // tests below pass explicit paths, so nothing else proves auto-discovery
  // works — a no-arg-only regression would stay green.
  const project = makeProject({ "bad-cancelled.yml": BAD_FIXTURE });
  const discovered = runActionlint({ files: [], cwd: project });
  assert.notEqual(
    discovered.status,
    0,
    "no-arg run did not find the planted bad workflow: auto-discovery is not scanning"
  );
  assert.match(
    `${discovered.stdout}${discovered.stderr}`,
    new RegExp(CANCELLED_NOT_ALLOWED_DIAGNOSTIC.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  );

  const clean = makeProject({ "good-cancelled.yml": GOOD_FIXTURE });
  const cleanRun = runActionlint({ files: [], cwd: clean });
  assert.equal(
    cleanRun.status,
    0,
    `no-arg run should pass a clean project: ${cleanRun.stdout}${cleanRun.stderr}`
  );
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

test("a tampered cached binary is replaced, not trusted", () => {
  // The cache used to be trusted on the word of a sibling stamp file, so the
  // one binary this gate executes was pinned by nothing after extraction.
  const platformKey =
    process.platform === "linux"
      ? "linux_amd64"
      : process.platform === "darwin"
        ? "darwin_arm64"
        : null;
  assert.ok(platformKey, `unsupported test platform ${process.platform}`);

  const cacheDir = mkdtempSync(join(tmpdir(), "actionlint-tampered-"));
  const planted = join(cacheDir, "actionlint");
  writeFileSync(planted, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(cacheDir, "sha256"), `${ACTIONLINT_CHECKSUMS[platformKey]}\n`);

  const resolved = ensureActionlintBinary({ cacheDir });
  assert.equal(resolved, planted, "expected the same cache path to be reused");

  const digest = createHash("sha256")
    .update(readFileSync(resolved))
    .digest("hex");
  assert.equal(
    digest,
    ACTIONLINT_BINARY_CHECKSUMS[platformKey],
    "a planted binary survived the cache check — the gate would execute it"
  );

  // And the recovered binary is a working actionlint, not just correct bytes.
  const probe = runActionlint({
    files: [writeFixture(BAD_FIXTURE, "tampered-probe.yml")],
    cacheDir,
  });
  assert.notEqual(probe.status, 0);
  assert.match(`${probe.stdout}${probe.stderr}`, /calling function "cancelled" is not allowed here/);
});
