/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { load } from "js-yaml";

import { REQUIRED_CHECK_NAMES as auditRequiredCheckNames } from "./audit-merges.mjs";
import { REQUIRED_CHECK_NAMES as mergeRequiredCheckNames } from "./merge-on-green.mjs";
import {
  DEFAULT_MUTANT_CAP,
  EXECUTE_CLI_PATH,
  EXECUTE_JOB_NAME,
  EXECUTE_WORKFLOW_PATH,
  OPERATOR_BOOLEAN_LITERAL_INVERSION,
  RESULT_JSON_NAME,
  capRunnableMutants,
  formatExecuteResult,
  parseVerdictOutput,
  runNamedTestFile,
  spawnSyncProcessGroup,
} from "./agent-mutation-proof-execute-lib.mjs";
import {
  BOOLEAN_KILL,
  REPO_ROOT,
  copyExecutor,
  createMutationProofFixture,
  operatorFixtures,
  removeCopiedExecutor,
  removeMutationProofFixture,
  runExecuteCli,
} from "./agent-mutation-proof-execute-test-helpers.mjs";

const repoRoot = REPO_ROOT;

function readExecuteWorkflow() {
  return readFileSync(join(repoRoot, EXECUTE_WORKFLOW_PATH), "utf8");
}

function continueOnErrorEnabled(value) {
  return value !== undefined && value !== false && value !== "false";
}

function assertExecuteWorkflowHasNoContinueOnError(workflowDoc) {
  const jobs = workflowDoc?.jobs ?? {};
  for (const [jobId, job] of Object.entries(jobs)) {
    assert.equal(
      continueOnErrorEnabled(job["continue-on-error"]),
      false,
      `execute job ${jobId} does not set continue-on-error; got ${JSON.stringify(job["continue-on-error"])}`
    );
    for (const step of job.steps ?? []) {
      assert.equal(
        continueOnErrorEnabled(step["continue-on-error"]),
        false,
        `execute step ${step.name ?? "(unnamed)"} does not set continue-on-error; got ${JSON.stringify(step["continue-on-error"])}`
      );
    }
  }
}

function executeStepRun(workflowDoc) {
  const job = workflowDoc.jobs?.["mutation-proof-execute"];
  assert.ok(job, "missing mutation-proof-execute job");
  const step = (job.steps ?? []).find(
    (entry) =>
      typeof entry?.run === "string" &&
      entry.run.includes(EXECUTE_CLI_PATH)
  );
  assert.ok(step, `workflow must invoke ${EXECUTE_CLI_PATH}`);
  return step.run;
}

test("execute workflow is pull_request only, not pull_request_target", () => {
  const yaml = readExecuteWorkflow();
  const doc = load(yaml);
  assert.equal(doc.on.pull_request_target, undefined);
  assert.ok(doc.on.pull_request);
  assert.deepEqual(Object.keys(doc.on), ["pull_request"]);
});

test("execute workflow is absent from the pull_request_target sensors workflow", () => {
  const sensors = readFileSync(
    join(repoRoot, ".github/workflows/agent-quality-sensors.yml"),
    "utf8"
  );
  assert.equal(sensors.includes("agent-mutation-proof-execute"), false);
  assert.equal(sensors.includes(EXECUTE_CLI_PATH), false);
});

test("execute workflow has contents: read, no secrets, and invokes the CLI argv", () => {
  const yaml = readExecuteWorkflow();
  const doc = load(yaml);
  assert.deepEqual(doc.permissions, { contents: "read" });
  assert.equal(/secrets\s*\./.test(yaml), false);
  assert.equal(/\$\{\{\s*secrets\./.test(yaml), false);
  const run = executeStepRun(doc);
  assert.equal(
    run.includes(
      `node ${EXECUTE_CLI_PATH} --base "$BASE_SHA" --head "$HEAD_SHA" --event "$GITHUB_EVENT_PATH"`
    ),
    true
  );
  assert.equal(yaml.includes("fetch-depth: 0"), true);
  const checkout = (doc.jobs["mutation-proof-execute"].steps ?? []).find(
    (step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@")
  );
  assert.equal(
    checkout?.with?.["persist-credentials"],
    false,
    "PR-head checkout must not persist credentials; later steps run PR-authored npm ci / vitest"
  );
  const fetchStep = (doc.jobs["mutation-proof-execute"].steps ?? []).find(
    (step) =>
      typeof step?.run === "string" && step.run.includes("git fetch --no-tags origin")
  );
  assert.ok(fetchStep, "missing base-sha fetch step");
  assert.match(
    String(fetchStep.run),
    /http\.https:\/\/github\.com\/\.extraheader/,
    "base-sha origin fetch must inject an in-memory extraheader after persist-credentials: false"
  );
  assert.equal(doc.jobs["mutation-proof-execute"].name, EXECUTE_JOB_NAME);
});

test("execute workflow does not set continue-on-error; adding one fails the pin", () => {
  const yaml = readExecuteWorkflow();
  assert.equal(yaml.includes("continue-on-error"), false);
  assert.equal(/\|\|\s*true/.test(yaml), false);
  const doc = load(yaml);
  assertExecuteWorkflowHasNoContinueOnError(doc);

  const withContinueOnError = structuredClone(doc);
  withContinueOnError.jobs["mutation-proof-execute"]["continue-on-error"] = true;
  assert.throws(
    () => assertExecuteWorkflowHasNoContinueOnError(withContinueOnError),
    /does not set continue-on-error/
  );
});

test("execute job name is absent from REQUIRED_CHECK_NAMES in both merge scripts", () => {
  assert.equal(auditRequiredCheckNames.includes(EXECUTE_JOB_NAME), false);
  assert.equal(mergeRequiredCheckNames.includes(EXECUTE_JOB_NAME), false);
  assert.equal(auditRequiredCheckNames.includes("mutation-proof-execute"), false);
  assert.equal(mergeRequiredCheckNames.includes("mutation-proof-execute"), false);
});

test("quality job does not run the mutation-proof executor", () => {
  const ci = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  const qualityBlock = ci.slice(
    ci.indexOf("  quality:"),
    ci.indexOf("  detect-e2e-paths:")
  );
  assert.equal(qualityBlock.includes("agent-mutation-proof-execute"), false);
});

test("parse-only mutation-proof CLI stays parse-only", () => {
  const source = readFileSync(
    join(repoRoot, "scripts/agent-mutation-proof.mjs"),
    "utf8"
  );
  assert.equal(source.includes("--execute"), false);
  assert.equal(source.includes("MUTATION_PROOF_VERDICT"), false);
  assert.equal(source.includes("spawnSync"), false);
  assert.equal(source.includes("npx vitest"), false);
  assert.equal(source.includes("agent-mutation-proof-execute"), false);

  const sensors = readFileSync(
    join(repoRoot, ".github/workflows/agent-quality-sensors.yml"),
    "utf8"
  );
  assert.equal(
    /node scripts\/agent-mutation-proof\.mjs --base "\$BASE_SHA" --head "\$HEAD_SHA"/.test(
      sensors
    ),
    true
  );
  assert.equal(sensors.includes("agent-mutation-proof-execute"), false);
});

function vacuousFixture() {
  const namedTestPath = "scripts/bool-guard.test.mjs";
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: BOOLEAN_KILL.baseFiles,
    headFiles: {
      ...BOOLEAN_KILL.headFiles,
      [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./bool-guard.mjs";
test("is defined", () => {
  assert.equal(typeof isAllowed, "function");
});
`,
    },
  });
}

function redBaselineFixture() {
  const namedTestPath = "scripts/bool-guard.test.mjs";
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: BOOLEAN_KILL.baseFiles,
    headFiles: {
      ...BOOLEAN_KILL.headFiles,
      [namedTestPath]: `import assert from "node:assert/strict";
import test from "node:test";
test("already red", () => {
  assert.equal(1, 0);
});
`,
    },
  });
}

function noMutantsFixture() {
  const namedTestPath = "scripts/comment-guard.test.mjs";
  const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./comment-guard.mjs";
test("allows", () => {
  assert.equal(isAllowed(), true);
});
`;
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: {
      "scripts/comment-guard.mjs": `export function isAllowed() {
  return true;
}
`,
      [namedTestPath]: testSource,
    },
    headFiles: {
      "scripts/comment-guard.mjs": `export function isAllowed() {
  // comment-only change
  return true;
}
`,
      [namedTestPath]: testSource,
    },
  });
}

function confinementFixture() {
  const namedTestPath = "scripts/confine-guard.test.mjs";
  const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { b } from "./confine-guard.mjs";
test("b is true", () => {
  assert.equal(b(), true);
});
`;
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: {
      "scripts/confine-guard.mjs": `export function a() {
  return true;
}

export function b() {
  return false;
}
`,
      [namedTestPath]: testSource,
    },
    headFiles: {
      "scripts/confine-guard.mjs": `export function a() {
  return true;
}

export function b() {
  return true;
}
`,
      [namedTestPath]: testSource,
    },
  });
}

test("sabotage: always report KILLED → the vacuous-test case goes red", () => {
  const copy = copyExecutor((source) =>
    source.replace(
      `} = {}) {
  let comparison;`,
      `} = {}) {
  return { verdict: "KILLED", reason: null, exitCode: 0, mutants: [] };
  let comparison;`
    )
  );
  const fixture = vacuousFixture();
  try {
    const honest = runExecuteCli(fixture);
    assert.equal(honest.verdict, "SURVIVED");
    const sabotaged = runExecuteCli(fixture, { cli: copy.cli });
    assert.notEqual(sabotaged.verdict, "SURVIVED");
    assert.equal(sabotaged.verdict, "KILLED");
  } finally {
    removeCopiedExecutor(copy);
    removeMutationProofFixture(fixture);
  }
});

test("sabotage: treat a red baseline as pass → red-baseline case goes red", () => {
  const copy = copyExecutor((source) =>
    source.replace(
      'if (baseline.kind !== "passed")',
      "if (false && baseline.kind !== \"passed\")"
    )
  );
  const fixture = redBaselineFixture();
  try {
    const honest = runExecuteCli(fixture);
    assert.equal(honest.verdict, "ERROR");
    assert.equal(honest.reason, "red-baseline");
    const sabotaged = runExecuteCli(fixture, { cli: copy.cli });
    assert.notEqual(sabotaged.reason, "red-baseline");
  } finally {
    removeCopiedExecutor(copy);
    removeMutationProofFixture(fixture);
  }
});

test("sabotage: treat no mutants as pass → no-mutants case goes red", () => {
  const copy = copyExecutor((source) =>
    source.replace(
      "if (runnable.length === 0)",
      "if (false && runnable.length === 0)"
    )
  );
  const fixture = noMutantsFixture();
  try {
    const honest = runExecuteCli(fixture);
    assert.equal(honest.verdict, "ERROR");
    assert.equal(honest.reason, "no-mutants");
    const sabotaged = runExecuteCli(fixture, { cli: copy.cli });
    assert.notEqual(sabotaged.reason, "no-mutants");
    assert.notEqual(sabotaged.verdict, "ERROR");
  } finally {
    removeCopiedExecutor(copy);
    removeMutationProofFixture(fixture);
  }
});

test("sabotage: drop one operator → that operator's case goes red", () => {
  const copy = copyExecutor((source) =>
    source.replace(
      `export const OPERATORS = Object.freeze([
  OPERATOR_BOOLEAN_LITERAL_INVERSION,
  OPERATOR_UNWRAP_VALIDATED_RETURN,
  OPERATOR_DELETE_THROW,
  OPERATOR_NEGATE_CONDITION,
]);`,
      `export const OPERATORS = Object.freeze([
  OPERATOR_UNWRAP_VALIDATED_RETURN,
  OPERATOR_DELETE_THROW,
  OPERATOR_NEGATE_CONDITION,
]);`
    )
  );
  const fixture = createMutationProofFixture(operatorFixtures().boolean);
  try {
    const honest = runExecuteCli(fixture);
    assert.equal(honest.verdict, "KILLED");
    assert.equal(
      honest.mutants.some(
        (mutant) => mutant.operator === OPERATOR_BOOLEAN_LITERAL_INVERSION
      ),
      true
    );
    const sabotaged = runExecuteCli(fixture, { cli: copy.cli });
    assert.notEqual(sabotaged.verdict, "KILLED");
  } finally {
    removeCopiedExecutor(copy);
    removeMutationProofFixture(fixture);
  }
});

test("sabotage: drop the changed-line restriction → the confinement case goes red", () => {
  const copy = copyExecutor((source) =>
    source.replace(
      "export function nodeInChangedRanges(line, ranges) {",
      "export function nodeInChangedRanges(line, ranges) { return true;"
    )
  );
  const fixture = confinementFixture();
  try {
    const honest = runExecuteCli(fixture);
    assert.equal(
      honest.mutants.every((mutant) => mutant.line !== 2),
      true
    );
    const sabotaged = runExecuteCli(fixture, { cli: copy.cli });
    assert.equal(
      sabotaged.mutants.some((mutant) => mutant.line === 2),
      true
    );
  } finally {
    removeCopiedExecutor(copy);
    removeMutationProofFixture(fixture);
  }
});

test("fixture tests spawn the same CLI path the workflow invokes", () => {
  assert.equal(EXECUTE_CLI_PATH, "scripts/agent-mutation-proof-execute.mjs");
  const run = executeStepRun(load(readExecuteWorkflow()));
  assert.equal(run.includes(`node ${EXECUTE_CLI_PATH}`), true);
});

test("copyExecutor ships scripts/lib/is-main.mjs next to the copied CLI", () => {
  const copy = copyExecutor();
  try {
    assert.equal(existsSync(join(copy.dir, "lib/is-main.mjs")), true);
    const shipped = readFileSync(join(copy.dir, "lib/is-main.mjs"), "utf8");
    const canonical = readFileSync(
      join(repoRoot, "scripts/lib/is-main.mjs"),
      "utf8"
    );
    assert.equal(shipped, canonical);
  } finally {
    removeCopiedExecutor(copy);
  }
});

test("default mutant cap is 150, inside the 20-minute job given #1520's measured rate", () => {
  const yaml = readExecuteWorkflow();
  assert.match(yaml, /timeout-minutes:\s*20/);
  assert.equal(DEFAULT_MUTANT_CAP, 150);
});

test("capRunnableMutants truncates before the loop and reports the omitted count", () => {
  const runnable = ["a", "b", "c", "d"];
  const capped = capRunnableMutants(runnable, 2);
  assert.deepEqual(capped.runnable, ["a", "b"]);
  assert.equal(capped.truncated, 2);
  assert.notEqual(capped.runnable, runnable);
  const under = capRunnableMutants(runnable, 4);
  assert.equal(under.truncated, 0);
  assert.equal(under.runnable, runnable);
  const invalid = capRunnableMutants(runnable, 0);
  assert.equal(invalid.truncated, 0);
  assert.equal(invalid.runnable.length <= DEFAULT_MUTANT_CAP, true);
});

test("formatExecuteResult emits MUTATION_PROOF_TRUNCATED only when mutants were dropped", () => {
  const truncated = formatExecuteResult({
    verdict: "KILLED",
    truncated: 3,
    mutants: [
      {
        operator: "boolean-literal-inversion",
        path: "a.mjs",
        line: 1,
        status: "killed",
      },
    ],
    message: "Truncated: 3 generated mutant(s) were not run (cap=2).",
  });
  assert.match(truncated, /^MUTATION_PROOF_VERDICT=KILLED$/m);
  assert.match(truncated, /^MUTATION_PROOF_TRUNCATED=3$/m);
  const parsed = parseVerdictOutput(truncated);
  assert.equal(parsed.truncated, 3);
  assert.equal(parsed.mutants.length, 1);

  const complete = formatExecuteResult({
    verdict: "KILLED",
    truncated: 0,
    mutants: [
      {
        operator: "boolean-literal-inversion",
        path: "a.mjs",
        line: 1,
        status: "killed",
      },
    ],
  });
  assert.equal(complete.includes("MUTATION_PROOF_TRUNCATED"), false);
  assert.equal(parseVerdictOutput(complete).truncated, 0);
});

function manyBooleanMutantsFixture() {
  const namedTestPath = "scripts/many-guard.test.mjs";
  const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { a } from "./many-guard.mjs";
test("a is true", () => {
  assert.equal(a(), true);
});
`;
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: {
      "scripts/many-guard.mjs": `export function a() { return false; }
export function b() { return false; }
export function c() { return false; }
export function d() { return false; }
`,
      [namedTestPath]: testSource,
    },
    headFiles: {
      "scripts/many-guard.mjs": `export function a() { return true; }
export function b() { return true; }
export function c() { return true; }
export function d() { return true; }
`,
      [namedTestPath]: testSource,
    },
  });
}

test("cap: more mutants than the cap stops execution and emits MUTATION_PROOF_TRUNCATED with the omitted count", () => {
  const fixture = manyBooleanMutantsFixture();
  try {
    const uncapped = runExecuteCli(fixture);
    assert.equal(uncapped.mutants.length, 4);
    assert.equal(uncapped.truncated, 0);
    assert.equal(uncapped.stdout.includes("MUTATION_PROOF_TRUNCATED"), false);
    assert.equal(uncapped.verdict, "KILLED");

    const capped = runExecuteCli(fixture, {
      env: { MUTATION_PROOF_MUTANT_CAP: "2" },
    });
    assert.equal(capped.mutants.length, 2);
    assert.equal(capped.truncated, 2);
    assert.match(capped.stdout, /^MUTATION_PROOF_TRUNCATED=2$/m);
    assert.match(
      capped.stdout,
      /Truncated: 2 generated mutant\(s\) were not run \(cap=2\)\./
    );
    assert.equal(capped.verdict, "KILLED");
    assert.equal(capped.status, 0);
  } finally {
    removeMutationProofFixture(fixture);
  }
});

function readResultJson(fixture) {
  const path = join(fixture.dir, RESULT_JSON_NAME);
  assert.equal(existsSync(path), true, `expected ${RESULT_JSON_NAME}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function assertVerifiableEnvelope(json, fixture, verdict) {
  assert.equal(json.verdict, verdict);
  assert.equal(json.baseSha, fixture.base);
  assert.equal(json.headSha, fixture.head);
  assert.equal(json.prNumber, 1);
  assert.equal(Array.isArray(json.mutants), true);
  assert.equal(typeof json.truncated, "number");
  for (const mutant of json.mutants) {
    assert.equal("start" in mutant, true);
    assert.equal("operator" in mutant, true);
    assert.equal("path" in mutant, true);
    assert.equal("line" in mutant, true);
    assert.equal("status" in mutant, true);
  }
}

test("execute CLI writes mutation-proof-result.json for KILLED", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const result = runExecuteCli(fixture);
    assert.equal(result.verdict, "KILLED");
    const json = readResultJson(fixture);
    assertVerifiableEnvelope(json, fixture, "KILLED");
    assert.ok(json.mutants.length >= 1);
  } finally {
    removeMutationProofFixture(fixture);
  }
});

test("execute CLI writes mutation-proof-result.json for SURVIVED", () => {
  const fixture = vacuousFixture();
  try {
    const result = runExecuteCli(fixture);
    assert.equal(result.verdict, "SURVIVED");
    const json = readResultJson(fixture);
    assertVerifiableEnvelope(json, fixture, "SURVIVED");
    assert.ok(json.mutants.length >= 1);
  } finally {
    removeMutationProofFixture(fixture);
  }
});

test("execute CLI writes mutation-proof-result.json for SKIP", () => {
  const fixture = createMutationProofFixture({
    ...BOOLEAN_KILL,
    body: null,
  });
  try {
    const result = runExecuteCli(fixture);
    assert.equal(result.verdict, "SKIP");
    const json = readResultJson(fixture);
    assertVerifiableEnvelope(json, fixture, "SKIP");
    assert.equal(json.mutants.length, 0);
  } finally {
    removeMutationProofFixture(fixture);
  }
});

test("execute CLI writes mutation-proof-result.json for ERROR", () => {
  const fixture = redBaselineFixture();
  try {
    const result = runExecuteCli(fixture);
    assert.equal(result.verdict, "ERROR");
    const json = readResultJson(fixture);
    assertVerifiableEnvelope(json, fixture, "ERROR");
  } finally {
    removeMutationProofFixture(fixture);
  }
});

test("execute workflow uploads mutation-proof-result.json on always()", () => {
  const yaml = readExecuteWorkflow();
  const doc = load(yaml);
  const job = doc.jobs["mutation-proof-execute"];
  const upload = (job.steps ?? []).find(
    (step) => step?.name === "Upload result for trusted verification"
  );
  assert.ok(upload, "missing upload-artifact step");
  assert.equal(upload.if, "always()");
  assert.match(String(upload.uses), /^actions\/upload-artifact@v\d+$/);
  assert.equal(upload.with.name, "mutation-proof-result");
  assert.equal(upload.with.path, RESULT_JSON_NAME);
});

// pgrep -f is a regex. Bracket one character so the pattern matches the
// child's argv but not this process or the pgrep invocation itself.
function processMatchPattern(token) {
  const index = token.length > 1 ? 1 : 0;
  return `${token.slice(0, index)}[${token[index]}]${token.slice(index + 1)}`;
}

function processIdsNaming(token) {
  const pattern = processMatchPattern(token);
  const pgrep = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" });
  if (pgrep.error || (pgrep.status !== 0 && pgrep.status !== 1)) {
    return processIdsFromPs(pattern);
  }
  if (pgrep.status === 1 || !pgrep.stdout) return [];
  return pgrep.stdout
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 1);
}

function processIdsFromPs(pattern) {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,command="], {
    encoding: "utf8",
  });
  if (ps.error || ps.status !== 0) {
    const detail = ps.error
      ? `${ps.error.code ?? ""} ${ps.error.message}`.trim()
      : `exit ${ps.status}`;
    throw new Error(`ps process listing failed (${detail})`);
  }
  const re = new RegExp(pattern);
  const pids = [];
  for (const line of String(ps.stdout ?? "").split("\n")) {
    if (!re.test(line)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid > 1) pids.push(pid);
  }
  return pids;
}

function killProcessesNaming(token) {
  for (const pid of processIdsNaming(token)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (error?.code !== "ESRCH" && error?.code !== "EPERM") throw error;
    }
  }
}

async function assertNoProcessNaming(token) {
  const deadline = Date.now() + 3_000;
  let found = processIdsNaming(token);
  while (found.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    found = processIdsNaming(token);
  }
  assert.deepEqual(found, [], `orphaned process ids: ${found.join(",")}`);
}

test(
  "hanging node:test grandchildren are reaped when the runner is killed (#2332)",
  { skip: process.platform === "win32" },
  async () => {
    const inheritedGroup = process.env.MUTATION_PROOF_PROCESS_GROUP;
    delete process.env.MUTATION_PROOF_PROCESS_GROUP;
    const directEnv = { ...process.env };
    delete directEnv.MUTATION_PROOF_PROCESS_GROUP;
    const token = `hang${process.pid.toString(16)}${Date.now().toString(16)}`;
    const namedTestPath = `scripts/${token}.test.mjs`;
    const markerDir = mkdtempSync(join(tmpdir(), "mutation-proof-marker-"));
    const markerPath = join(markerDir, `${token}.started`);
    const hangingTest = `import { writeFileSync } from "node:fs";
import test from "node:test";
test("hangs", () => {
  writeFileSync(${JSON.stringify(markerPath)}, "started");
  for (;;) {}
});
`;
    let fixture;
    try {
      fixture = createMutationProofFixture({
        namedTestPath,
        baseFiles: {
          "scripts/bool-guard.mjs": `export function isAllowed() {
  return false;
}
`,
          [namedTestPath]: hangingTest,
        },
        headFiles: {
          "scripts/bool-guard.mjs": `export function isAllowed() {
  return true;
}
`,
          [namedTestPath]: hangingTest,
        },
      });
      const direct = runNamedTestFile(namedTestPath, fixture.dir, {
        ...directEnv,
        MUTATION_PROOF_MUTANT_TIMEOUT_MS: "1500",
      });
      assert.equal(direct.kind, "timeout");
      assert.equal(existsSync(markerPath), true, "direct hang never started");
      rmSync(markerPath, { force: true });
      await assertNoProcessNaming(token);

      const cli = runExecuteCli(fixture, {
        timeout: 8_000,
        env: { MUTATION_PROOF_MUTANT_TIMEOUT_MS: "60000" },
      });
      assert.equal(
        cli.error?.code === "ETIMEDOUT" ||
          cli.signal === "SIGTERM" ||
          cli.signal === "SIGKILL",
        true,
        `helper did not time out (status=${cli.status} signal=${cli.signal} error=${cli.error?.code})`
      );
      assert.equal(existsSync(markerPath), true, "cli hang never started");
      await assertNoProcessNaming(token);
    } finally {
      if (inheritedGroup === undefined) {
        delete process.env.MUTATION_PROOF_PROCESS_GROUP;
      } else {
        process.env.MUTATION_PROOF_PROCESS_GROUP = inheritedGroup;
      }
      let leftoverError;
      try {
        killProcessesNaming(token);
        await assertNoProcessNaming(token);
      } catch (error) {
        leftoverError = error;
      }
      if (fixture) removeMutationProofFixture(fixture);
      rmSync(markerDir, { recursive: true, force: true });
      if (fixture) assert.equal(existsSync(fixture.dir), false);
      if (leftoverError) throw leftoverError;
    }
  }
);

test(
  "a spawn that never starts returns its error instead of undefined (#2332)",
  { skip: process.platform === "win32" },
  () => {
    const inheritedGroup = process.env.MUTATION_PROOF_PROCESS_GROUP;
    delete process.env.MUTATION_PROOF_PROCESS_GROUP;
    const token = `${process.pid.toString(16)}${Date.now().toString(16)}`;
    const missingCwd = join(tmpdir(), `mutation-proof-missing-cwd-${token}`);
    try {
      const missing = spawnSyncProcessGroup(
        `mutation-proof-no-such-binary-${token}`,
        []
      );
      assert.ok(missing, "spawnSyncProcessGroup returned undefined");
      assert.equal(missing.error?.code, "ENOENT");

      assert.equal(existsSync(missingCwd), false);
      const named = runNamedTestFile(
        "scripts/agent-mutation-proof-execute.test.mjs",
        missingCwd,
        {
          ...process.env,
          MUTATION_PROOF_MUTANT_TIMEOUT_MS: "2000",
        }
      );
      assert.equal(typeof named?.kind, "string");
    } finally {
      if (inheritedGroup === undefined) {
        delete process.env.MUTATION_PROOF_PROCESS_GROUP;
      } else {
        process.env.MUTATION_PROOF_PROCESS_GROUP = inheritedGroup;
      }
    }
  }
);
