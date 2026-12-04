/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { load } from "js-yaml";

import { REQUIRED_CHECK_NAMES as auditRequiredCheckNames } from "./audit-merges.mjs";
import { REQUIRED_CHECK_NAMES as mergeRequiredCheckNames } from "./merge-on-green.mjs";
import {
  DEFAULT_MUTANT_CAP,
  EXECUTE_CLI_PATH,
  EXECUTE_WORKFLOW_PATH,
  deriveMutantPlan,
  gitShow,
  listChangedFiles,
  readUnifiedDiff,
  runNamedTestFile,
} from "./agent-mutation-proof-execute-lib.mjs";
import {
  BOOLEAN_KILL,
  REPO_ROOT,
  createMutationProofFixture,
} from "./agent-mutation-proof-execute-test-helpers.mjs";
import {
  TRUSTED_STATUS_CONTEXT,
  VERIFY_CLI_PATH,
  VERIFY_JOB_NAME,
  VERIFY_WORKFLOW_PATH,
  mutantIdentityKey,
  verifyMutationProof,
} from "./agent-mutation-proof-verify-lib.mjs";

const repoRoot = REPO_ROOT;

function readVerifyWorkflow() {
  return readFileSync(join(repoRoot, VERIFY_WORKFLOW_PATH), "utf8");
}

function planFor(fixture, cap = DEFAULT_MUTANT_CAP) {
  const diffText = readUnifiedDiff(fixture.base, fixture.head, fixture.dir);
  const changedFiles = listChangedFiles(fixture.base, fixture.head, fixture.dir);
  return deriveMutantPlan(
    { changedFiles, diffText, cap },
    (path) => gitShow(fixture.head, path, fixture.dir)
  );
}

function artifactFromPlan(
  fixture,
  plan,
  { verdict = "KILLED", reason = null, mutants } = {}
) {
  const listed =
    mutants ??
    (plan.runnable ?? []).map((mutant) => ({
      operator: mutant.operator,
      path: mutant.path,
      line: mutant.line,
      start: mutant.start,
      status: "killed",
    }));
  return {
    verdict,
    reason,
    baseSha: fixture.base,
    headSha: fixture.head,
    prNumber: 1,
    mutants: listed,
    truncated: plan.truncated ?? 0,
  };
}

function runVerify(
  fixture,
  {
    artifact,
    writeArtifact = true,
    workflowPath = EXECUTE_WORKFLOW_PATH,
    workflowHeadSha = fixture.head,
    pr = 1,
    cap,
    downloadOutcome,
    getPull,
    artifactPath,
  } = {}
) {
  const path = artifactPath ?? join(fixture.dir, "mutation-proof-result.json");
  if (writeArtifact && artifact !== undefined) {
    writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`);
  }
  const posts = [];
  const env = { ...process.env };
  if (downloadOutcome !== undefined) {
    env.ARTIFACT_DOWNLOAD_OUTCOME = downloadOutcome;
  }
  const result = verifyMutationProof({
    argv: [
      "--pr",
      String(pr),
      "--workflow-run-id",
      "99",
      "--workflow-head-sha",
      workflowHeadSha,
      "--workflow-path",
      workflowPath,
      "--artifact-path",
      path,
    ],
    env,
    cwd: fixture.dir,
    deps: {
      getPull:
        getPull ?? (() => ({ baseSha: fixture.base, headSha: fixture.head })),
      postStatus: (body) => {
        posts.push(body);
      },
      fetchPrHead: () => {},
      cap,
    },
  });
  return { result, posts };
}

function sameLineThrowsFixture() {
  const namedTestPath = "scripts/same-line-guard.test.mjs";
  const testSource = `import assert from "node:assert/strict";
import test from "node:test";
import { boom } from "./same-line-guard.mjs";
test("throws", () => {
  assert.throws(() => boom(), /x/);
});
`;
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: {
      "scripts/same-line-guard.mjs": `export function boom() { return 1; }
`,
      [namedTestPath]: testSource,
    },
    headFiles: {
      "scripts/same-line-guard.mjs": `export function boom() { throw new Error("x"); throw new Error("y"); }
`,
      [namedTestPath]: testSource,
    },
  });
}

function manyBooleanFixture() {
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

function yamlOnlyFixture() {
  return createMutationProofFixture({
    namedTestPath: "scripts/agent-quality-sensors.test.mjs",
    baseFiles: {
      ".github/workflows/agent-quality-sensors.yml": "name: sensors\n",
    },
    headFiles: {
      ".github/workflows/agent-quality-sensors.yml": "name: sensors-changed\n",
    },
  });
}

const OPERATOR_IDENTIFIERS_PATH = "scripts/lib/operator-identifiers.mjs";
const OPERATOR_IDENTIFIERS_SOURCE = `/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { resolveOperatorIdentifiers } from "./operator-identifiers-guard.mjs";
export { resolveOperatorIdentifiers, lazyOperatorIdentifiers } from "./operator-identifiers-guard.mjs";

/** @param {string | URL} [mapPath] */
export function loadInstallMap(mapPath = new URL("../../config/install-database-map.json", import.meta.url)) {
  const raw = resolveOperatorIdentifiers(JSON.parse(readFileSync(mapPath, "utf8")));
  if (!raw?.installs || typeof raw.installs !== "object" || Array.isArray(raw.installs)) throw new Error("Install map missing installs object");
  return raw;
}
`;

function operatorIdentifiersFixture() {
  const namedTestPath = "scripts/operator-identifiers-loader.test.mjs";
  return createMutationProofFixture({
    namedTestPath,
    baseFiles: {
      "scripts/lib/operator-identifiers-guard.mjs": `export function resolveOperatorIdentifiers(value) {
  return value;
}
export function lazyOperatorIdentifiers() {}
`,
      [namedTestPath]: `import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import { loadInstallMap } from "./lib/operator-identifiers.mjs";

test("loads only a valid install map", () => {
  writeFileSync("map.json", "{}");
  assert.throws(
    () => loadInstallMap("map.json"),
    /Install map missing installs object/
  );
  const valid = { installs: { fictional: {} } };
  writeFileSync("map.json", JSON.stringify(valid));
  assert.deepEqual(loadInstallMap("map.json"), valid);
});
`,
    },
    headFiles: {
      [OPERATOR_IDENTIFIERS_PATH]: OPERATOR_IDENTIFIERS_SOURCE,
    },
  });
}

test("verify workflow is workflow_run only, not pull_request_target", () => {
  const yaml = readVerifyWorkflow();
  const doc = load(yaml);
  assert.equal(doc.on.pull_request_target, undefined);
  assert.equal(doc.on.pull_request, undefined);
  assert.ok(doc.on.workflow_run);
  assert.deepEqual(Object.keys(doc.on), ["workflow_run"]);
  assert.deepEqual(doc.on.workflow_run.workflows, [
    "Mutation-proof execute (advisory)",
  ]);
});

test("verify workflow pins workflow_run.path to the real execute file", () => {
  const yaml = readVerifyWorkflow();
  const doc = load(yaml);
  const job = doc.jobs["mutation-proof-verify"];
  assert.ok(job, "missing mutation-proof-verify job");
  const ifExpr = String(job.if ?? "");
  assert.match(
    ifExpr,
    /github\.event\.workflow_run\.path\s*==\s*'\.github\/workflows\/agent-mutation-proof-execute\.yml'/
  );
  assert.match(
    ifExpr,
    /github\.event\.workflow_run\.conclusion\s*!=\s*'skipped'/
  );
  assert.equal(
    /github\.event\.workflow_run\.conclusion\s*==\s*'success'/.test(ifExpr),
    false,
    "verify job must not restrict to success; timed_out/cancelled must still run"
  );
  assert.equal(
    /github\.event\.workflow_run\.conclusion\s*==\s*'failure'/.test(ifExpr),
    false,
    "verify job must not restrict to failure; timed_out/cancelled must still run"
  );
});

test("verify workflow checks out main with persist-credentials: false", () => {
  const yaml = readVerifyWorkflow();
  const doc = load(yaml);
  const job = doc.jobs["mutation-proof-verify"];
  const checkout = (job.steps ?? []).find(
    (step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@")
  );
  assert.equal(checkout?.with?.ref, "main");
  assert.equal(checkout?.with?.["persist-credentials"], false);
  assert.equal(yaml.includes("pull_request_target"), false);
  assert.equal(yaml.includes("npx prisma generate"), false);
});

test("verify workflow never checks out or installs the PR head", () => {
  const yaml = readVerifyWorkflow();
  assert.equal(yaml.includes("github.event.pull_request.head"), false);
  assert.equal(yaml.includes("untrusted-head"), false);
  assert.match(yaml, /path:\s*\.\/artifact/);
  assert.match(yaml, /continue-on-error:\s*true/);
  assert.match(yaml, /ARTIFACT_DOWNLOAD_OUTCOME/);
  assert.match(yaml, new RegExp(`node ${VERIFY_CLI_PATH}`));
  const sensors = readFileSync(
    join(repoRoot, ".github/workflows/agent-quality-sensors.yml"),
    "utf8"
  );
  assert.equal(sensors.includes("agent-mutation-proof-verify"), false);
  assert.equal(sensors.includes(VERIFY_CLI_PATH), false);
  assert.equal(sensors.includes(EXECUTE_CLI_PATH), false);
});

test("verify workflow downloads the execute artifact from the triggering run", () => {
  const doc = load(readVerifyWorkflow());
  const job = doc.jobs["mutation-proof-verify"];
  const download = (job.steps ?? []).find(
    (step) =>
      typeof step?.uses === "string" &&
      step.uses.startsWith("actions/download-artifact@")
  );
  assert.ok(download, "missing download-artifact step");
  assert.match(String(download.uses), /^actions\/download-artifact@v\d+$/);
  assert.equal(download.id, "download");
  assert.equal(download["continue-on-error"], true);
  assert.equal(download.with.name, "mutation-proof-result");
  assert.equal(
    String(download.with["run-id"]).includes("github.event.workflow_run.id"),
    true
  );
  assert.equal(download.with.path, "./artifact");
});

test("trusted status context is absent from REQUIRED_CHECK_NAMES", () => {
  assert.equal(auditRequiredCheckNames.includes(TRUSTED_STATUS_CONTEXT), false);
  assert.equal(mergeRequiredCheckNames.includes(TRUSTED_STATUS_CONTEXT), false);
  assert.equal(auditRequiredCheckNames.includes(VERIFY_JOB_NAME), false);
  assert.equal(mergeRequiredCheckNames.includes(VERIFY_JOB_NAME), false);
  assert.equal(auditRequiredCheckNames.includes("mutation-proof-verify"), false);
  assert.equal(mergeRequiredCheckNames.includes("mutation-proof-verify"), false);
});

test("header comment states set completeness and not kill/survive correctness", () => {
  const yaml = readVerifyWorkflow();
  const header = yaml.slice(0, yaml.indexOf("\non:"));
  assert.match(header, /set exactly/);
  assert.match(header, /SKIP\/ERROR/);
  assert.match(header, /does NOT re-verify/);
  assert.match(header, /kill\/survive/);
  assert.match(header, /workflow_run\.path/);
});

test("exact-set match → success", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "ok");
    assert.ok(plan.runnable.length > 0);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, { verdict: "KILLED" }),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "success");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].context, TRUSTED_STATUS_CONTEXT);
    assert.equal(posts[0].sha, fixture.head);
    assert.match(posts[0].description, /mutants match; artifact verdict KILLED/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("artifact drops one mutant → failure names the specific key", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    assert.ok(plan.runnable.length >= 1);
    const dropped = plan.runnable[0];
    const remaining = plan.runnable.slice(1);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "KILLED",
        mutants: remaining.map((mutant) => ({
          operator: mutant.operator,
          path: mutant.path,
          line: mutant.line,
          start: mutant.start,
          status: "killed",
        })),
      }),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.equal(posts.length, 1);
    const key = mutantIdentityKey(dropped);
    assert.match(posts[0].description, /dropped mutant /);
    assert.equal(posts[0].description.includes(key), true);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("artifact reports a phantom mutant → failure names it", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const phantom = {
      operator: "negate-condition",
      path: "scripts/bool-guard.mjs",
      line: 99,
      start: 1234,
      status: "killed",
    };
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "KILLED",
        mutants: [
          ...plan.runnable.map((mutant) => ({
            operator: mutant.operator,
            path: mutant.path,
            line: mutant.line,
            start: mutant.start,
            status: "killed",
          })),
          phantom,
        ],
      }),
    });
    assert.equal(result.state, "failure");
    const key = mutantIdentityKey(phantom);
    assert.match(posts[0].description, /phantom mutant /);
    assert.equal(posts[0].description.includes(key), true);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("two same-line same-operator mutants: reporting only one fails via start", () => {
  const fixture = sameLineThrowsFixture();
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "ok");
    const sameLine = [];
    for (const mutant of plan.runnable) {
      const group = `${mutant.operator}|${mutant.path}|${mutant.line}`;
      const matches = plan.runnable.filter(
        (other) =>
          `${other.operator}|${other.path}|${other.line}` === group &&
          other.start !== mutant.start
      );
      if (matches.length > 0) {
        sameLine.push(mutant, matches[0]);
        break;
      }
    }
    assert.ok(
      sameLine.length >= 2,
      "fixture must produce two same-line same-operator mutants with distinct start"
    );
    assert.equal(sameLine[0].line, sameLine[1].line);
    assert.equal(sameLine[0].operator, sameLine[1].operator);
    assert.notEqual(sameLine[0].start, sameLine[1].start);

    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "KILLED",
        mutants: plan.runnable
          .filter((mutant) => mutant.start !== sameLine[1].start)
          .map((mutant) => ({
            operator: mutant.operator,
            path: mutant.path,
            line: mutant.line,
            start: mutant.start,
            status: "killed",
          })),
      }),
    });
    assert.equal(result.state, "failure");
    const droppedKey = mutantIdentityKey(sameLine[1]);
    assert.equal(posts[0].description.includes(droppedKey), true);
    assert.equal(droppedKey.includes(`|${sameLine[1].start}`), true);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("honest capped run matches the capped prefix, not raw generateMutants", () => {
  const fixture = manyBooleanFixture();
  try {
    const uncapped = planFor(fixture, DEFAULT_MUTANT_CAP);
    assert.ok(uncapped.kind === "ok" && uncapped.runnable.length > 2);
    const cap = 2;
    const capped = planFor(fixture, cap);
    assert.equal(capped.kind, "ok");
    assert.equal(capped.runnable.length, 2);
    assert.equal(capped.truncated, uncapped.runnable.length - 2);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, capped, { verdict: "KILLED" }),
      cap,
    });
    assert.equal(result.state, "success", "honest cap must not false-fail");
    assert.equal(posts[0].state, "success");
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.ok + artifact SKIP → failure naming the expected count", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "SKIP",
        mutants: [],
      }),
    });
    assert.equal(result.state, "failure");
    assert.match(
      posts[0].description,
      new RegExp(`expected ${plan.runnable.length} mutants, artifact reported SKIP`)
    );
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.ok + artifact ERROR → GitHub error state, not success or failure", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "ERROR",
        reason: "red-baseline",
        mutants: [],
      }),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "error");
    assert.notEqual(result.state, "success");
    assert.notEqual(result.state, "failure");
    assert.match(
      posts[0].description,
      new RegExp(`expected ${plan.runnable.length} mutants, artifact reported ERROR`)
    );
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.skip + artifact SKIP → success", () => {
  const fixture = yamlOnlyFixture();
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "skip");
    const { result, posts } = runVerify(fixture, {
      artifact: {
        verdict: "SKIP",
        reason: null,
        baseSha: fixture.base,
        headSha: fixture.head,
        prNumber: 1,
        mutants: [],
        truncated: 0,
      },
    });
    assert.equal(result.state, "success");
    assert.equal(posts.length, 1);
    assert.match(posts[0].description, /trusted skip/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("artifact.headSha mismatch vs confirmed current head → failure, status posted", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const artifact = artifactFromPlan(fixture, plan);
    artifact.headSha = "a".repeat(40);
    const { result, posts } = runVerify(fixture, { artifact });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].sha, fixture.head);
    assert.match(
      posts[0].description,
      /artifact headSha does not match the confirmed current head/
    );
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("workflow-head-sha / apiHeadSha mismatch is stale: no status posted", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan),
      workflowHeadSha: "b".repeat(40),
    });
    assert.equal(result.kind, "noop");
    assert.equal(result.reason, "stale-head");
    assert.equal(posts.length, 0);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("artifact.baseSha mismatch → failure", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const artifact = artifactFromPlan(fixture, plan);
    artifact.baseSha = "c".repeat(40);
    const { result, posts } = runVerify(fixture, { artifact });
    assert.equal(result.state, "failure");
    assert.match(posts[0].description, /baseSha mismatch/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("artifact.prNumber mismatch → failure", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const artifact = artifactFromPlan(fixture, plan);
    artifact.prNumber = 99;
    const { result, posts } = runVerify(fixture, { artifact });
    assert.equal(result.state, "failure");
    assert.match(posts[0].description, /prNumber mismatch/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("--workflow-path not the real execute workflow → no-op, no status", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan),
      workflowPath: ".github/workflows/mp-spoof.yml",
    });
    assert.equal(result.kind, "noop");
    assert.equal(result.reason, "workflow-path");
    assert.equal(posts.length, 0);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("missing artifact file → failure, does not throw", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const { result, posts } = runVerify(fixture, {
      writeArtifact: false,
      artifactPath: join(fixture.dir, "missing-mutation-proof-result.json"),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.match(posts[0].description, /no result artifact found for this run/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("ARTIFACT_DOWNLOAD_OUTCOME not success → failure without reading the file", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const { result, posts } = runVerify(fixture, {
      writeArtifact: false,
      downloadOutcome: "failure",
      artifactPath: join(fixture.dir, "not-there.json"),
    });
    assert.equal(result.state, "failure");
    assert.match(posts[0].description, /no result artifact found for this run/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("unparseable artifact → failure, does not throw", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const path = join(fixture.dir, "mutation-proof-result.json");
    writeFileSync(path, "not-json{");
    const { result, posts } = runVerify(fixture, {
      writeArtifact: false,
      artifactPath: path,
    });
    assert.equal(result.state, "failure");
    assert.match(posts[0].description, /result artifact unreadable/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("malformed artifact.mutants object → failure, does not throw", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    const artifact = artifactFromPlan(fixture, plan);
    artifact.mutants = {};
    const { result, posts } = runVerify(fixture, { artifact });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.equal(posts.length, 1);
    assert.match(posts[0].description, /malformed/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.skip + artifact SKIP with non-empty mutants → failure", () => {
  const fixture = yamlOnlyFixture();
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "skip");
    const { result, posts } = runVerify(fixture, {
      artifact: {
        verdict: "SKIP",
        reason: null,
        baseSha: fixture.base,
        headSha: fixture.head,
        prNumber: 1,
        mutants: [
          {
            operator: "boolean-literal-inversion",
            path: "scripts/bool-guard.mjs",
            line: 1,
            start: 0,
            status: "killed",
          },
        ],
        truncated: 0,
      },
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.equal(posts.length, 1);
    assert.match(
      posts[0].description,
      /artifact reported SKIP but listed 1 mutants/
    );
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.skip + artifact SKIP with mutants field entirely omitted → failure", () => {
  // #1519 review round 3: an artifact missing `mutants` altogether was
  // treated as equivalent to `mutants: []`, which let a malformed/hostile
  // artifact claim SKIP without the field a well-formed toVerifiableResult
  // output always includes. Omission must fail the same way a non-array
  // value does, not be silently normalized to empty.
  const fixture = yamlOnlyFixture();
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "skip");
    const artifact = {
      verdict: "SKIP",
      reason: null,
      baseSha: fixture.base,
      headSha: fixture.head,
      prNumber: 1,
      truncated: 0,
    };
    delete artifact.mutants;
    const { result, posts } = runVerify(fixture, { artifact });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.equal(posts.length, 1);
    assert.match(posts[0].description, /malformed/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("plan.ok + set-matching mutants with unrecognized verdict → failure", () => {
  const fixture = createMutationProofFixture(BOOLEAN_KILL);
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "ok");
    assert.ok(plan.runnable.length > 0);
    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, { verdict: "FORGED" }),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "failure");
    assert.notEqual(result.state, "success");
    assert.equal(posts.length, 1);
    assert.match(posts[0].description, /unrecognized artifact verdict: FORGED/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("mutant identity key includes start", () => {
  const key = mutantIdentityKey({
    operator: "delete-throw",
    path: "scripts/same-line-guard.mjs",
    line: 1,
    start: 40,
  });
  assert.equal(key, "delete-throw|scripts/same-line-guard.mjs|1|40");
});

test("trusted loader mutants", () => {
  const path = "scripts/lib/operator-identifiers.mjs", dep = path.replace(".mjs", "-guard.mjs");
  const src = readFileSync(path, "utf8"), named = "scripts/loader.test.mjs";
  const fx = createMutationProofFixture({ namedTestPath: named, headFiles: {[path]: src}, baseFiles: {
    [dep]: readFileSync(dep, "utf8"),
    [named]: `import assert from "node:assert/strict"; import test from "node:test";
import { writeFileSync } from "node:fs"; import { loadInstallMap } from "./lib/operator-identifiers.mjs";
test("loader", () => {
  writeFileSync("map.json", "{}"); assert.throws(() => loadInstallMap("map.json"), /Install map missing installs object/);
  const valid = {installs: {fictional: {}}}; writeFileSync("map.json", JSON.stringify(valid)); assert.deepEqual(loadInstallMap("map.json"), valid);
});`,
  } });
  try {
    const plan = planFor(fx), run = () => runNamedTestFile(named, fx.dir, {}).kind;
    assert.deepEqual(plan.runnable?.map(mutantIdentityKey), ["negate-condition", "delete-throw"].map((op, i) => `${op}|${path}|13|${i ? 640 : 557}`));
    assert.equal(run(), "passed");
    for (const mutant of plan.runnable) {
      writeFileSync(join(fx.dir, path), mutant.source); assert.equal(run(), "assertion-failure");
    }
    writeFileSync(join(fx.dir, path), src);
    assert.equal(runVerify(fx, { artifact: artifactFromPlan(fx, plan) }).result.state, "success");
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
});

test("trusted verifier evaluates and accepts both killed operator loader mutants", () => {
  const fixture = operatorIdentifiersFixture();
  try {
    const plan = planFor(fixture);
    assert.equal(plan.kind, "ok");
    assert.deepEqual((plan.runnable ?? []).map(mutantIdentityKey), [
      "negate-condition|scripts/lib/operator-identifiers.mjs|13|557",
      "delete-throw|scripts/lib/operator-identifiers.mjs|13|640",
    ]);

    assert.equal(
      runNamedTestFile(fixture.namedTestPath, fixture.dir, process.env).kind,
      "passed"
    );
    const evaluated = [];
    for (const mutant of plan.runnable) {
      writeFileSync(join(fixture.dir, mutant.path), mutant.source);
      const status = runNamedTestFile(
        fixture.namedTestPath,
        fixture.dir,
        process.env
      ).kind;
      assert.equal(status, "assertion-failure", mutantIdentityKey(mutant));
      evaluated.push({
        operator: mutant.operator,
        path: mutant.path,
        line: mutant.line,
        start: mutant.start,
        status: "killed",
      });
    }
    writeFileSync(
      join(fixture.dir, OPERATOR_IDENTIFIERS_PATH),
      OPERATOR_IDENTIFIERS_SOURCE
    );

    const { result, posts } = runVerify(fixture, {
      artifact: artifactFromPlan(fixture, plan, {
        verdict: "KILLED",
        mutants: evaluated,
      }),
    });
    assert.equal(result.kind, "posted");
    assert.equal(result.state, "success");
    assert.match(posts[0].description, /2\/2 mutants match/);
    assert.match(posts[0].description, /artifact verdict KILLED/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});
