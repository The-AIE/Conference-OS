/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Non-vacuity proofs for the same-repo reusable-workflow SHA ancestry lint
 * (#1565). Run: node --test scripts/workflow-pin-lint.test.mjs
 *
 * Tests call lintWorkflowPins(dir, opts) against throwaway directories.
 * They never write into the real .github/workflows/.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import {
  FULL_SHA_RE,
  QUALITY_STEP_NAME,
  REASON_DOES_NOT_EXIST,
  REASON_MISSING_FILE,
  REASON_NOT_FULL_SHA,
  RUNNER_SCRIPT_PATH,
  SAME_REPO_USES_RE,
  collectJobLevelUses,
  formatFailure,
  lintWorkflowPins,
  locateJobUsesLine,
  parseSameRepoUses,
  reasonNotAncestor,
  reasonNotAncestorOfEither,
  resolveCliHeadRef,
} from "./workflow-pin-lint.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ciYamlPath = join(repoRoot, ".github", "workflows", "ci.yml");
const callerPath = join(
  repoRoot,
  ".github",
  "workflows",
  "neon-schema-rehearsal.yml"
);
const ciYaml = readFileSync(ciYamlPath, "utf8");

const tempDirs = [];

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "pin-lint-test",
  GIT_AUTHOR_EMAIL: "pin-lint-test@example.com",
  GIT_COMMITTER_NAME: "pin-lint-test",
  GIT_COMMITTER_EMAIL: "pin-lint-test@example.com",
};

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function git(cwd, args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.stdout}`
    );
  }
  return (result.stdout || "").trim();
}

const COW_YAML = `name: cow
on: workflow_call
jobs:
  provision:
    runs-on: ubuntu-latest
    steps:
      - run: echo hi
`;

const COW_PATH = ".github/workflows/neon-rehearsal-cow.yml";

/**
 * Throwaway git repo whose `main` has:
 *   commit A — README only (no callee workflow)
 *   commit B — adds neon-rehearsal-cow.yml
 *   commit C — later main tip
 * plus an orphan commit that is not an ancestor of main.
 *
 * @returns {{
 *   repo: string,
 *   workflowsDir: string,
 *   mainSha: string,
 *   withFileSha: string,
 *   withoutFileSha: string,
 *   danglingSha: string,
 * }}
 */
function makePinRepo() {
  const repo = scratch("pin-lint-repo-");
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "start\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "A: no callee file"]);
  const withoutFileSha = git(repo, ["rev-parse", "HEAD"]);

  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo, COW_PATH), COW_YAML);
  git(repo, ["add", COW_PATH]);
  git(repo, ["commit", "-m", "B: add callee workflow"]);
  const withFileSha = git(repo, ["rev-parse", "HEAD"]);

  writeFileSync(join(repo, "README.md"), "later\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "C: later main tip"]);
  const mainSha = git(repo, ["rev-parse", "HEAD"]);

  git(repo, ["checkout", "--orphan", "dangling"]);
  git(repo, ["reset"]);
  writeFileSync(join(repo, "orphan.txt"), "orphan\n");
  git(repo, ["add", "orphan.txt"]);
  git(repo, ["commit", "-m", "dangling, not an ancestor of main"]);
  const danglingSha = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["checkout", "-f", "main"]);

  return {
    repo,
    workflowsDir: join(repo, ".github", "workflows"),
    mainSha,
    withFileSha,
    withoutFileSha,
    danglingSha,
  };
}

/**
 * @param {string} sha
 * @param {string} [jobId]
 * @returns {string}
 */
function callerYaml(sha, jobId = "rehearse") {
  return `name: caller
on: push
jobs:
  ${jobId}:
    uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${sha}
`;
}

test("quality job wires the pin lint as a failing gate", () => {
  const doc = load(ciYaml);
  assert.equal(typeof doc, "object");
  const job = doc.jobs?.quality;
  assert.ok(job && typeof job === "object", "missing quality job");
  assert.ok(Array.isArray(job.steps), "quality job must have steps");
  const step = job.steps.find(
    (entry) =>
      entry && typeof entry === "object" && entry.name === QUALITY_STEP_NAME
  );
  assert.ok(step, `missing quality step named "${QUALITY_STEP_NAME}"`);
  assert.equal(
    step.run,
    `node ${RUNNER_SCRIPT_PATH}`,
    "step must invoke the pin lint with no || true / extra argv"
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(step, "continue-on-error")
      ? step["continue-on-error"]
      : false,
    false,
    "continue-on-error must be absent or false"
  );
  assert.equal(step.if, undefined, "pin-lint step must not have a skip if:");
});

test("1 exists-but-not-ancestor: the #1565 bug a cat-file-only check would miss", () => {
  const fixture = makePinRepo();
  const catFile = spawnSync(
    "git",
    ["cat-file", "-e", `${fixture.danglingSha}^{commit}`],
    { cwd: fixture.repo, encoding: "utf8" }
  );
  assert.equal(
    catFile.status,
    0,
    `dangling SHA must exist as an object: ${fixture.danglingSha}`
  );

  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(fixture.danglingSha)
  );

  const result = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  console.log("[non-vacuity 1 exists-but-not-ancestor]", result);
  for (const failure of result.failures) {
    console.log("[non-vacuity 1 failure]", formatFailure(failure));
  }

  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 1);
  const failure = result.failures[0];
  assert.equal(failure.file, "caller.yml");
  assert.equal(failure.sha, fixture.danglingSha);
  assert.equal(typeof failure.line, "number");
  assert.ok(failure.line > 0, "failure must name a source line");
  assert.equal(failure.reason, reasonNotAncestor(fixture.mainSha));
  assert.match(formatFailure(failure), /caller\.yml/);
  assert.ok(
    formatFailure(failure).includes(fixture.danglingSha),
    "failure message must name the dangling SHA"
  );
  assert.match(formatFailure(failure), /not an ancestor/);
});

test("1b in-flight re-pin: pin on the branch under review passes only with headRef", () => {
  const fixture = makePinRepo();
  git(fixture.repo, ["checkout", "-b", "pr-branch"]);
  writeFileSync(join(fixture.repo, COW_PATH), `${COW_YAML}# edited callee\n`);
  git(fixture.repo, ["add", COW_PATH]);
  git(fixture.repo, ["commit", "-m", "callee change (not yet on main)"]);
  const branchSha = git(fixture.repo, ["rev-parse", "HEAD"]);

  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(branchSha)
  );

  // Base-only (the `push` lint on main): still a non-ancestor failure.
  const baseOnly = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  assert.equal(baseOnly.passed, false);
  assert.equal(baseOnly.failures[0].sha, branchSha);
  assert.equal(
    baseOnly.failures[0].reason,
    reasonNotAncestor(fixture.mainSha),
    "the allowance must be opt-in via headRef, never implicit"
  );

  const inFlight = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
    headRef: branchSha,
  });
  console.log("[non-vacuity 1b in-flight re-pin]", inFlight);
  assert.equal(inFlight.passed, true, JSON.stringify(inFlight.failures));
  assert.equal(inFlight.checked, 1);

  // Non-vacuity: headRef is not a blanket pass. A commit reachable from
  // neither ref — the #1565 bug — still fails, and the reason names both.
  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(fixture.danglingSha)
  );
  const stillDangling = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
    headRef: branchSha,
  });
  assert.equal(stillDangling.passed, false);
  assert.equal(stillDangling.failures.length, 1);
  assert.equal(stillDangling.failures[0].sha, fixture.danglingSha);
  assert.equal(
    stillDangling.failures[0].reason,
    reasonNotAncestorOfEither(fixture.mainSha, branchSha)
  );
  assert.match(formatFailure(stillDangling.failures[0]), /not an ancestor/);

  // A pin on the branch that lacks the callee file still fails the
  // file-presence check; the allowance only relaxes ancestry.
  git(fixture.repo, ["checkout", "-f", "main"]);
  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(fixture.withoutFileSha)
  );
  const missingFile = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
    headRef: branchSha,
  });
  assert.equal(missingFile.passed, false);
  assert.equal(missingFile.failures[0].reason, REASON_MISSING_FILE);
});

test("resolveCliHeadRef: HEAD everywhere except a push run", () => {
  assert.equal(resolveCliHeadRef({ GITHUB_EVENT_NAME: "pull_request" }), "HEAD");
  assert.equal(resolveCliHeadRef({}), "HEAD");
  assert.equal(resolveCliHeadRef({ GITHUB_EVENT_NAME: "push" }), undefined);
  assert.equal(
    resolveCliHeadRef({ GITHUB_EVENT_NAME: "push", WORKFLOW_PIN_HEAD_REF: "x" }),
    "x"
  );
});

test("2 genuine ancestor of the throwaway repo's main passes", () => {
  const fixture = makePinRepo();
  assert.notEqual(
    fixture.withFileSha,
    fixture.mainSha,
    "good pin must be an earlier commit, not main's tip"
  );
  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(fixture.withFileSha)
  );

  const result = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  console.log("[non-vacuity 2 genuine-ancestor]", result);

  assert.equal(result.passed, true, JSON.stringify(result.failures));
  assert.equal(result.failures.length, 0);
  assert.equal(result.checked, 1);
});

test("3 missing callee file at an ancestor commit fails", () => {
  const fixture = makePinRepo();
  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    callerYaml(fixture.withoutFileSha)
  );

  const result = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  console.log("[non-vacuity 3 missing-callee-file]", result);
  for (const failure of result.failures) {
    console.log("[non-vacuity 3 failure]", formatFailure(failure));
  }

  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 1);
  const failure = result.failures[0];
  assert.equal(failure.file, "caller.yml");
  assert.equal(failure.sha, fixture.withoutFileSha);
  assert.ok(failure.line > 0);
  assert.equal(failure.reason, REASON_MISSING_FILE);
});

test("4 zero same-repo pinned references passes", () => {
  const dir = scratch("pin-lint-empty-");
  writeFileSync(
    join(dir, "actions-only.yml"),
    `name: actions-only
on: push
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: "echo decoy uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${"0".repeat(40)}"
# uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${"a".repeat(40)}
`
  );

  const result = lintWorkflowPins(dir, {
    gitCwd: dir,
    baseRef: "origin/main",
  });
  console.log("[non-vacuity 4 zero-pins]", result);

  assert.equal(result.passed, true, JSON.stringify(result.failures));
  assert.equal(result.checked, 0);
  assert.equal(result.failures.length, 0);
  assert.equal(collectJobLevelUses(dir).filter((p) => p.sameRepo).length, 0);
});

test("5 parser finds both live pins in neon-schema-rehearsal.yml (real file + copied job block)", () => {
  const realDir = join(repoRoot, ".github", "workflows");
  const realPins = collectJobLevelUses(realDir).filter(
    (pin) => pin.file === "neon-schema-rehearsal.yml" && pin.sameRepo
  );
  console.log("[non-vacuity 5 real-file pins]", realPins);

  const realDoc = load(readFileSync(callerPath, "utf8"));
  const expectedUses = [
    realDoc.jobs["neon-schema-rehearsal"].uses,
    realDoc.jobs["neon-cow-delete"].uses,
  ];
  assert.equal(
    expectedUses.length,
    2,
    "live caller must still have both reusable-workflow jobs"
  );
  assert.equal(realPins.length, 2, "parser must find both live uses: pins");
  assert.deepEqual(
    realPins.map((pin) => pin.jobId).sort(),
    ["neon-cow-delete", "neon-schema-rehearsal"]
  );
  assert.deepEqual(realPins.map((pin) => pin.uses).sort(), [...expectedUses].sort());
  for (const pin of realPins) {
    assert.match(pin.sha, FULL_SHA_RE);
    assert.equal(pin.sha, "bd92e3231e94c6f738930e532053c948272fa66d");
    assert.equal(pin.workflowPath, ".github/workflows/neon-rehearsal-cow-complete.yml");
    assert.ok(pin.line > 0);
  }

  const realSource = readFileSync(callerPath, "utf8");
  const jobBlock = realSource
    .split("\n")
    .slice(realSource.split("\n").findIndex(line => line === "  neon-schema-rehearsal:"))
    .join("\n");
  assert.match(
    jobBlock,
    /neon-schema-rehearsal:/,
    "characterization fixture must be the live job block, not a synthetic shape"
  );
  assert.match(jobBlock, /neon-cow-delete:/);
  const fixtureDir = scratch("pin-lint-char-");
  writeFileSync(
    join(fixtureDir, "neon-schema-rehearsal.yml"),
    `name: characterization\non: push\njobs:\n${jobBlock}\n`
  );
  const copied = collectJobLevelUses(fixtureDir).filter((pin) => pin.sameRepo);
  console.log("[non-vacuity 5 copied-job-block pins]", copied);
  assert.equal(copied.length, 2);
  assert.deepEqual(
    copied.map((pin) => pin.jobId).sort(),
    ["neon-cow-delete", "neon-schema-rehearsal"]
  );
  assert.deepEqual(copied.map((pin) => pin.uses).sort(), [...expectedUses].sort());
});

test("YAML alias resolves; comments and steps[].uses are not job-level pins", () => {
  const fixture = makePinRepo();
  writeFileSync(
    join(fixture.workflowsDir, "alias.yml"),
    `name: alias
on: push
x-pin: &cow The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${fixture.withFileSha}
jobs:
  via-alias:
    uses: *cow
`
  );
  const aliased = collectJobLevelUses(fixture.workflowsDir).filter(
    (pin) => pin.file === "alias.yml"
  );
  assert.equal(aliased.length, 1);
  assert.equal(aliased[0].jobId, "via-alias");
  assert.equal(aliased[0].sameRepo, true);
  assert.equal(aliased[0].sha, fixture.withFileSha);

  const aliasLint = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  assert.equal(aliasLint.passed, true, JSON.stringify(aliasLint.failures));
});

test("same-repo @main / short SHA / uppercase hex fail the 40-hex rule", () => {
  const dir = scratch("pin-lint-shape-");
  writeFileSync(
    join(dir, "mutable.yml"),
    `name: mutable
on: push
jobs:
  branch-pin:
    uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@main
  short-pin:
    uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@deadbeef
  upper-pin:
    uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${"A".repeat(40)}
`
  );
  const result = lintWorkflowPins(dir, { gitCwd: dir, baseRef: "origin/main" });
  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 3);
  for (const failure of result.failures) {
    assert.equal(failure.reason, REASON_NOT_FULL_SHA);
  }
});

test("a SHA that does not exist at all fails the object-exists check", () => {
  const zeros = "0".repeat(40);
  const dir = scratch("pin-lint-missing-sha-");
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "caller.yml"), callerYaml(zeros));
  const result = lintWorkflowPins(dir, { gitCwd: dir, baseRef: zeros });
  console.log("[non-vacuity extra nonexistent-sha]", result);
  assert.equal(result.passed, false);
  assert.equal(result.failures[0].sha, zeros);
  assert.equal(result.failures[0].reason, REASON_DOES_NOT_EXIST);
});

test("SAME_REPO_USES_RE matches The-AIE/conference-os in any case", () => {
  const sha = "a".repeat(40);
  const pathAndRef = `.github/workflows/neon-rehearsal-cow.yml@${sha}`;
  const cases = [
    `The-AIE/conference-os/${pathAndRef}`,
    `the-aie/conference-os/${pathAndRef}`,
    `THE-AIE/CONFERENCE-OS/${pathAndRef}`,
    `the-AIE/Conference-OS/${pathAndRef}`,
  ];
  for (const uses of cases) {
    assert.ok(
      SAME_REPO_USES_RE.test(uses),
      `expected same-repo match for ${uses}`
    );
    const parsed = parseSameRepoUses(uses);
    assert.ok(parsed, `parseSameRepoUses must accept ${uses}`);
    assert.equal(parsed.workflowPath, ".github/workflows/neon-rehearsal-cow.yml");
    assert.equal(parsed.ref, sha);
  }
});

test("a different owner/repo is not treated as same-repo", () => {
  const sha = "b".repeat(40);
  const others = [
    `Some-Other-Org/other-repo/.github/workflows/x.yml@${sha}`,
    `The-AIE/other-repo/.github/workflows/x.yml@${sha}`,
    `other-org/conference-os/.github/workflows/x.yml@${sha}`,
    `The-AIE/conference-os-extra/.github/workflows/x.yml@${sha}`,
  ];
  for (const uses of others) {
    assert.equal(
      parseSameRepoUses(uses),
      null,
      `must not treat different repo as same-repo: ${uses}`
    );
    assert.equal(SAME_REPO_USES_RE.test(uses), false);
  }
});

test("lowercase same-repo uses: pinned to a dangling SHA fails lintWorkflowPins", () => {
  const fixture = makePinRepo();
  writeFileSync(
    join(fixture.workflowsDir, "caller.yml"),
    `name: caller
on: push
jobs:
  rehearse:
    uses: the-aie/conference-os/.github/workflows/neon-rehearsal-cow.yml@${fixture.danglingSha}
`
  );

  const result = lintWorkflowPins(fixture.workflowsDir, {
    gitCwd: fixture.repo,
    baseRef: fixture.mainSha,
  });
  console.log("[non-vacuity case-insensitive dangling]", result);
  for (const failure of result.failures) {
    console.log(
      "[non-vacuity case-insensitive dangling failure]",
      formatFailure(failure)
    );
  }

  assert.equal(
    result.checked,
    1,
    "lowercase same-repo uses: must be SHA-validated, not skipped"
  );
  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 1);
  const failure = result.failures[0];
  assert.equal(failure.file, "caller.yml");
  assert.equal(failure.sha, fixture.danglingSha);
  assert.equal(failure.reason, reasonNotAncestor(fixture.mainSha));
});

test("quoted job keys still map to the uses: source line", () => {
  const sha = "c".repeat(40);
  const source = `name: caller
on: push
jobs:
  "rehearse":
    uses: The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@${sha}
`;
  const dir = scratch("pin-lint-quoted-job-");
  writeFileSync(join(dir, "quoted.yml"), source);

  const collected = collectJobLevelUses(dir);
  assert.equal(collected.length, 1);
  assert.equal(collected[0].jobId, "rehearse");
  assert.notEqual(
    collected[0].line,
    1,
    "quoted job keys must not fall back to line 1"
  );
  assert.equal(collected[0].line, 5);
  assert.equal(locateJobUsesLine(source, "rehearse"), 5);
});
