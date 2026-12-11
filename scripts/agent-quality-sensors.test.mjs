/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dump, load } from "js-yaml";

import {
  analyzeMutationProof,
  analyzeSpecTodoDelta,
  analyzeTestIntegrity,
  comparisonInputFromEvent,
  MUTATION_PROOF_ENFORCEMENT_PATHS,
  parseQualityMetadata,
  parseTestSource,
  pathsFromDiffNameStatus,
  resolveComparisonCommits,
} from "./agent-quality-sensors-lib.mjs";

const REPOSITORY = "The-AIE/Conference-OS";
const metadata = (body = "") => parseQualityMetadata(body, REPOSITORY);
const files = (source, path = "tests/spec/example.spec.ts") => ({
  [path]: source,
});

test("spec todo delta blocks an increase without issue-linked new-spec metadata", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files('test.todo("existing");'),
    headFiles: files('test.todo("existing");\ntest.todo("new requirement");'),
    metadata: metadata(),
  });

  assert.equal(result.passed, false);
  assert.equal(result.delta, 1);
  assert.match(result.blockers.join("\n"), /New-spec: #<issue>/);
});

test("spec todo delta accepts an increase with a shorthand or repository issue link", () => {
  for (const marker of [
    "- New-spec: #695",
    "- New-spec: https://github.com/The-AIE/Conference-OS/issues/695",
  ]) {
    const result = analyzeSpecTodoDelta({
      baseFiles: files(""),
      headFiles: files('test.todo("new requirement");'),
      metadata: metadata(marker),
    });

    assert.equal(result.passed, true, marker);
    assert.equal(result.notices.length, 1);
  }
});

test("spec todo delta passes when todo inventory decreases", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files('test.todo("implemented");\ntest.todo("remaining");'),
    headFiles: files('test("implemented", () => {});\ntest.todo("remaining");'),
    metadata: metadata(),
  });

  assert.equal(result.passed, true);
  assert.equal(result.delta, -1);
  assert.deepEqual(result.removed.map(({ title }) => title), ["implemented"]);
});

test("spec todo identity swap blocks even when the net count is zero", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files('test.todo("old requirement");'),
    headFiles: files('test.todo("new requirement");'),
    metadata: metadata(),
  });

  assert.equal(result.delta, 0);
  assert.equal(result.added.length, 1);
  assert.equal(result.passed, false);
});

test("describe.todo participates in executable spec inventory", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files(""),
    headFiles: files('describe.todo("new suite");'),
    metadata: metadata(),
  });

  assert.equal(result.headCount, 1);
  assert.equal(result.passed, false);
});

test("a malformed attempted new-spec marker does not bypass the delta", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files(""),
    headFiles: files('test.todo("new requirement");'),
    metadata: metadata("- New-spec: yes"),
  });

  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /must link an issue/i);
});

test("a regex literal cannot impersonate a removed real test", () => {
  const result = analyzeTestIntegrity({
    baseFiles: files(
      'test("same", () => { expect(true).toBe(true); });',
      "tests/unit/example.test.ts"
    ),
    headFiles: files(
      'const matcher = /test\\("same"\\)/;',
      "tests/unit/example.test.ts"
    ),
    metadata: metadata(),
  });

  assert.equal(result.passed, false);
  assert.deepEqual(
    result.removedDefinitions.map(({ title }) => title),
    ["same"]
  );
});

test("a regex literal cannot remain in executable spec todo inventory", () => {
  const result = analyzeSpecTodoDelta({
    baseFiles: files('test.todo("same");'),
    headFiles: files('const matcher = /test\\.todo\\("same"\\)/;'),
    metadata: metadata(),
  });

  assert.equal(result.headCount, 0);
  assert.equal(result.delta, -1);
  assert.equal(result.passed, true);
});

test("test integrity blocks a removed test even when an unrelated dummy is added", () => {
  const result = analyzeTestIntegrity({
    baseFiles: files('test("protects tenant boundary", () => { expect(1).toBe(1); });'),
    headFiles: files('test("dummy", () => { expect(1).toBe(1); });'),
    metadata: metadata(),
  });

  assert.equal(result.passed, false);
  assert.deepEqual(
    result.removedDefinitions.map(({ title }) => title),
    ["protects tenant boundary"]
  );
});

test("same-title it-to-test replacement or file move is accepted", () => {
  const result = analyzeTestIntegrity({
    baseFiles: files(
      'it("preserves behavior", () => { expect(value).toBe(true); });',
      "tests/unit/old.test.ts"
    ),
    headFiles: files(
      'test("preserves behavior", () => { expect(value).toBe(true); });',
      "tests/unit/new.test.ts"
    ),
    metadata: metadata(),
  });

  assert.equal(result.passed, true);
  assert.equal(result.removedDefinitions.length, 0);
});

test("issue-linked intentional marker accepts a renamed or removed test", () => {
  const result = analyzeTestIntegrity({
    baseFiles: files('test("old title", () => {});'),
    headFiles: files('test("clearer title", () => {});'),
    metadata: metadata("- Test-integrity: intentional #695"),
  });

  assert.equal(result.passed, true);
  assert.equal(result.removedDefinitions.length, 1);
  assert.match(result.notices.join("\n"), /#695/);
});

test("test-integrity marker rejects negated or non-exact intentional declarations", () => {
  for (const marker of [
    "- Test-integrity: non-intentional #695",
    "- Test-integrity: un-intentional #695",
    "- Test-integrity: not intentional #695",
    "- Test-integrity: intentional-ish #695",
    "- Test-integrity: intentional because-needed #695",
  ]) {
    const parsed = metadata(marker);
    const result = analyzeTestIntegrity({
      baseFiles: files('test("removed", () => {});'),
      headFiles: files(""),
      metadata: parsed,
    });

    assert.equal(parsed.testIntegrity.valid, false, marker);
    assert.match(parsed.testIntegrity.error, /must exactly match/i, marker);
    assert.equal(result.passed, false, marker);
  }
});

test("test-integrity marker accepts an exact repository issue URL", () => {
  const parsed = metadata(
    "- Test-integrity: intentional https://github.com/The-AIE/Conference-OS/issues/695"
  );
  assert.equal(parsed.testIntegrity.valid, true);
  assert.equal(parsed.testIntegrity.issue, "#695");
});

test("new skip blocks unless an issue-linked intentional marker is present", () => {
  const baseFiles = files('test("works", () => {});', "tests/unit/example.test.ts");
  const headFiles = files('test.skip("works", () => {});', "tests/unit/example.test.ts");

  const blocked = analyzeTestIntegrity({
    baseFiles,
    headFiles,
    metadata: metadata(),
  });
  assert.equal(blocked.passed, false);
  assert.equal(blocked.newlyRestricted[0].modifier, "skip");

  const accepted = analyzeTestIntegrity({
    baseFiles,
    headFiles,
    metadata: metadata("- Test-integrity: intentional #695"),
  });
  assert.equal(accepted.passed, true);
});

test("new only blocks across direct, chained, each, and Playwright suite forms", () => {
  const cases = [
    [
      'test("direct", () => {});',
      'test.only("direct", () => {});',
    ],
    [
      'it.concurrent("concurrent", () => {});',
      'it.concurrent.only("concurrent", () => {});',
    ],
    [
      'test.each([1])("each case", () => {});',
      'test.each([1]).only("each case", () => {});',
    ],
    [
      'test.describe("playwright suite", () => {});',
      'test.describe.only("playwright suite", () => {});',
    ],
    [
      'describe("vitest suite", () => {});',
      'describe.only("vitest suite", () => {});',
    ],
  ];

  for (const [baseSource, headSource] of cases) {
    const blocked = analyzeTestIntegrity({
      baseFiles: files(baseSource, "tests/unit/example.test.ts"),
      headFiles: files(headSource, "tests/unit/example.test.ts"),
      metadata: metadata(),
    });
    assert.equal(blocked.passed, false, headSource);
    assert.equal(blocked.newlyRestricted[0]?.modifier, "only", headSource);

    const accepted = analyzeTestIntegrity({
      baseFiles: files(baseSource, "tests/unit/example.test.ts"),
      headFiles: files(headSource, "tests/unit/example.test.ts"),
      metadata: metadata("- Test-integrity: intentional #695"),
    });
    assert.equal(accepted.passed, true, headSource);
  }
});

test("new tests/spec todo accepts new-spec metadata but other todos require intentional metadata", () => {
  const specResult = analyzeTestIntegrity({
    baseFiles: files(""),
    headFiles: files('test.todo("new contract");'),
    metadata: metadata("- New-spec: #695"),
  });
  assert.equal(specResult.passed, true);

  const unitResult = analyzeTestIntegrity({
    baseFiles: files("", "tests/unit/example.test.ts"),
    headFiles: files(
      'test.todo("temporarily disabled unit");',
      "tests/unit/example.test.ts"
    ),
    metadata: metadata("- New-spec: #695"),
  });
  assert.equal(unitResult.passed, false);
});

test("removed assertions and new suppression directives are advisory, not proof or blockers", () => {
  const result = analyzeTestIntegrity({
    baseFiles: files(
      'test("behavior", () => { expect(value).toBe(true); assert.equal(a, b); });',
      "tests/unit/example.test.ts"
    ),
    headFiles: files(
      '// eslint-disable-next-line\n// @ts-expect-error legacy fixture\ntest("behavior", () => { expect(value).toBe(true); });',
      "tests/unit/example.test.ts"
    ),
    metadata: metadata(),
  });

  assert.equal(result.passed, true);
  assert.equal(result.advisories.length, 3);
  assert.ok(result.advisories.every((message) => /Heuristic only/i.test(message)));
  assert.ok(result.advisories.every((message) => /not proof/i.test(message)));
});

test("parser handles multiline definitions and ignores examples in strings and comments", () => {
  const parsed = parseTestSource(`
    // test.skip("comment only", () => {});
    const example = 'test.todo("string only")';
    const pattern = /example/.test("regular expression method");
    test.todo(
      "real todo"
    );
    describe("suite", () => {
      it(
        "real test",
        () => expect(true).toBe(true)
      );
    });
  `);

  assert.deepEqual(
    parsed.definitions.map(({ title, modifier }) => [title, modifier]),
    [
      ["real todo", "todo"],
      ["suite", "active"],
      ["real test", "active"],
    ]
  );
  assert.equal(parsed.assertionCount, 1);
  assert.equal(parsed.unsupportedDefinitions.length, 0);
});

test("dynamic template-expression titles fail closed when introduced or transformed", () => {
  const dynamicSource =
    'test(`dynamic ${variant}`, () => { expect(true).toBe(true); });';
  const parsed = parseTestSource(dynamicSource, "tests/unit/dynamic.test.ts");
  assert.equal(parsed.definitions.length, 0);
  assert.equal(parsed.unsupportedDefinitions.length, 1);

  const result = analyzeTestIntegrity({
    baseFiles: files(
      'test("static", () => { expect(true).toBe(true); });',
      "tests/unit/dynamic.test.ts"
    ),
    headFiles: files(dynamicSource, "tests/unit/dynamic.test.ts"),
    metadata: metadata(),
  });
  assert.equal(result.passed, false);
  assert.equal(result.addedUnsupportedDefinitions.length, 1);

  const accepted = analyzeTestIntegrity({
    baseFiles: {},
    headFiles: files(dynamicSource, "tests/unit/dynamic.test.ts"),
    metadata: metadata("- Test-integrity: intentional #695"),
  });
  assert.equal(accepted.passed, true);
  const fixture = 'describe.each([{ name: "provider" }])("$name integration", () => { it.each([true, false])("result %s", () => { expect(true).toBe(true); }); });';
  const enumerable = parseTestSource(fixture, "tests/unit/inline.test.ts");
  assert.deepEqual(enumerable.definitions.map(({ title }) => title), ["$name integration", "result %s"]);
  assert.equal(enumerable.unsupportedDefinitions.length, 0);
});

test("computed global test registration is unsupported and fails closed", () => {
  const computedSource = 'test["only"]("computed", () => {});';
  const parsed = parseTestSource(computedSource, "tests/unit/computed.test.ts");
  assert.equal(parsed.definitions.length, 0);
  assert.equal(parsed.unsupportedDefinitions.length, 1);

  const result = analyzeTestIntegrity({
    baseFiles: {},
    headFiles: files(computedSource, "tests/unit/computed.test.ts"),
    metadata: metadata(),
  });
  assert.equal(result.passed, false);
  assert.equal(result.addedUnsupportedDefinitions.length, 1);
});

test("markers hidden in HTML comments cannot approve changes", () => {
  const hiddenIntentional = metadata(
    "<!--\n- Test-integrity: intentional #695\n-->"
  );
  const deletion = analyzeTestIntegrity({
    baseFiles: files('test("removed", () => {});'),
    headFiles: files(""),
    metadata: hiddenIntentional,
  });
  assert.equal(hiddenIntentional.testIntegrity.present, false);
  assert.equal(deletion.passed, false);

  const hiddenNewSpec = metadata("<!-- - New-spec: #695 -->");
  const newTodo = analyzeSpecTodoDelta({
    baseFiles: files(""),
    headFiles: files('test.todo("hidden approval");'),
    metadata: hiddenNewSpec,
  });
  assert.equal(hiddenNewSpec.newSpec.present, false);
  assert.equal(newTodo.passed, false);
});

test("GitHub PR event supplies exact base/head inputs without reading the network", () => {
  const base = "a".repeat(40);
  const head = "b".repeat(40);
  const result = comparisonInputFromEvent({
    repository: { full_name: REPOSITORY },
    pull_request: {
      body: "- New-spec: #695",
      base: { sha: base },
      head: { sha: head },
    },
  });

  assert.deepEqual(result, {
    base,
    head,
    body: "- New-spec: #695",
    repository: REPOSITORY,
    prNumber: null,
  });
  assert.throws(
    () => comparisonInputFromEvent({ push: true }),
    /pull_request event/i
  );
});

test("revision resolution compares head with merge-base, not a moving event base tip", () => {
  const eventBase = "a".repeat(40);
  const head = "b".repeat(40);
  const mergeBase = "c".repeat(40);
  const calls = [];
  const outputs = [eventBase, head, mergeBase];
  const result = resolveComparisonCommits("base-ref", "head-ref", (arguments_) => {
    calls.push(arguments_);
    return outputs.shift();
  });

  assert.deepEqual(result, { eventBase, base: mergeBase, head });
  assert.deepEqual(calls[2], ["merge-base", eventBase, head]);
});

const SENSOR_WORKFLOW_PATH = new URL(
  "../.github/workflows/agent-quality-sensors.yml",
  import.meta.url
);
const CONTRACT_FIXTURES = new URL(
  "../tests/fixtures/workflow-contract-1535/",
  import.meta.url
);

function readSensorWorkflowYaml() {
  return readFileSync(SENSOR_WORKFLOW_PATH, "utf8");
}

function loadContractFixture(name) {
  return readFileSync(new URL(name, CONTRACT_FIXTURES), "utf8");
}

function workflowSteps(workflowDoc) {
  const steps = [];
  for (const job of Object.values(workflowDoc?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      steps.push(step);
    }
  }
  return steps;
}

function integrityJobSteps(workflowDoc) {
  const steps = integrityJob(workflowDoc).steps;
  return Array.isArray(steps) ? steps : [];
}

function findMutationProofWorkflowStep(workflowDoc) {
  const job = integrityJob(workflowDoc);
  return integrityJobSteps(workflowDoc)
    .filter(
      (step) =>
        typeof step?.run === "string" &&
        step.run.includes("agent-mutation-proof.mjs")
    )
    .map((step) => ({ job, step }));
}

const ANALYZER_SCRIPTS = [
  "agent-spec-todo-delta.mjs",
  "agent-test-integrity.mjs",
  "agent-mutation-proof.mjs",
];
const WORKFLOW_SOURCE_REF = "${{ github.sha }}";
const PR_EVENT_BASE_SHA = "${{ github.event.pull_request.base.sha }}";
const PR_EVENT_HEAD_SHA = "${{ github.event.pull_request.head.sha }}";
const GITHUB_SHA_HEAD_ASSERTION =
  'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"';

function trustedBaseCheckoutSteps(workflowDoc) {
  return workflowSteps(workflowDoc).filter(
    (step) => step?.with?.path === "trusted-base"
  );
}

function assertTrustedBaseCheckoutUsesWorkflowSourceCommit(workflowDoc) {
  assertHasNoIf(integrityJob(workflowDoc), "spec-and-test-integrity");
  const steps = trustedBaseCheckoutSteps(workflowDoc);
  assert.ok(
    steps.length > 0,
    "workflow must check out path: trusted-base"
  );
  for (const step of steps) {
    assertHasNoIf(step, "trusted-base checkout");
    const ref = step.with?.ref;
    assert.equal(
      ref,
      WORKFLOW_SOURCE_REF,
      `trusted-base checkout ref must be the workflow-source commit (github.sha); got ${JSON.stringify(ref)}`
    );
    const refText = String(ref ?? "");
    assert.equal(
      refText.includes("pull_request.base.sha") || refText.includes("base.ref"),
      false,
      `trusted-base checkout ref must not reference pull_request.base.sha or base.ref; got ${JSON.stringify(ref)}`
    );
  }
  const jobTrustedBase = integrityJobSteps(workflowDoc).filter(
    (step) => step?.with?.path === "trusted-base"
  );
  assert.ok(
    jobTrustedBase.length > 0,
    "spec-and-test-integrity must check out path: trusted-base"
  );
}

function analyzerWorkflowSteps(workflowDoc) {
  const jobSteps = integrityJobSteps(workflowDoc);
  return ANALYZER_SCRIPTS.map((script) => {
    const steps = jobSteps.filter(
      (candidate) =>
        typeof candidate?.run === "string" && candidate.run.includes(script)
    );
    return { script, steps, step: steps[0] };
  });
}

function assertAnalyzersPassPrEventShas(workflowDoc) {
  for (const { script, steps } of analyzerWorkflowSteps(workflowDoc)) {
    assert.ok(
      steps.length > 0,
      `workflow must contain a step that runs ${script}`
    );
    for (const step of steps) {
      assertHasNoIf(step, script);
      assert.equal(
        step.env?.BASE_SHA,
        PR_EVENT_BASE_SHA,
        `${script} env.BASE_SHA must be the PR event base sha; got ${JSON.stringify(step.env?.BASE_SHA)}`
      );
      assert.equal(
        step.env?.HEAD_SHA,
        PR_EVENT_HEAD_SHA,
        `${script} env.HEAD_SHA must be the PR event head sha; got ${JSON.stringify(step.env?.HEAD_SHA)}`
      );
      assert.match(
        step.run,
        /--base "\$BASE_SHA" --head "\$HEAD_SHA"/,
        `${script} must pass --base "$BASE_SHA" --head "$HEAD_SHA"`
      );
    }
  }
}

function integrityWorkflowStep(workflowDoc) {
  return integrityJobSteps(workflowDoc).filter(
    (step) =>
      typeof step?.run === "string" &&
      step.run.includes(GITHUB_SHA_HEAD_ASSERTION)
  );
}

function assertIntegrityStepKeepsWorkflowSourceCheckout(workflowDoc) {
  const steps = integrityWorkflowStep(workflowDoc);
  assert.ok(steps.length > 0, "integrity step must assert HEAD equals GITHUB_SHA");
  for (const step of steps) {
    assertHasNoIf(step, "integrity step");
    const run = step.run;
    const index = run.indexOf(GITHUB_SHA_HEAD_ASSERTION);
    assert.ok(index >= 0, "integrity step must assert HEAD equals GITHUB_SHA");
    const after = run.slice(index + GITHUB_SHA_HEAD_ASSERTION.length);
    assert.equal(
      /(?:^|\n)\s*git\s+(checkout|switch|reset)\b/.test(after),
      false,
      "integrity step must not git checkout/switch/reset after the GITHUB_SHA assertion"
    );
    assert.match(
      run,
      /git cat-file -e "\$\{BASE_SHA\}\^\{commit\}"/,
      "integrity step must verify BASE_SHA with git cat-file -e"
    );
  }
}

function continueOnErrorEnabled(value) {
  return value !== undefined && value !== false && value !== "false";
}

function assertHasNoIf(node, label) {
  assert.equal(
    Object.hasOwn(node ?? {}, "if"),
    false,
    `${label} must have no if: (unconditional producer); got if: ${JSON.stringify(node?.if)}`,
  );
}

function integrityJob(workflowDoc) {
  const job = workflowDoc?.jobs?.["spec-and-test-integrity"];
  assert.ok(job, "missing spec-and-test-integrity job");
  return job;
}

function neededJobIds(job, label) {
  if (!Object.hasOwn(job ?? {}, "needs") || job.needs == null) {
    return [];
  }
  const needs = job.needs;
  const ids = [];
  if (typeof needs === "string") {
    ids.push(needs);
  } else if (Array.isArray(needs)) {
    for (const [index, entry] of needs.entries()) {
      assert.equal(
        typeof entry,
        "string",
        `${label} needs[${index}] must be a job id string; got ${JSON.stringify(entry)}`
      );
      ids.push(entry);
    }
  } else {
    assert.fail(
      `${label} needs: must be a string or array of job ids; got ${JSON.stringify(needs)}`
    );
  }
  for (const id of ids) {
    assert.ok(id !== "", `${label} needs: must name a job`);
  }
  return ids;
}

// spec-and-test-integrity must not be skippable by ANY job-level skip
// shape — its own, or any prerequisite's. GitHub skips a job when it
// has an empty or cancelled matrix, or when any needed job fails, is
// skipped, is cancelled, is an empty matrix, or is a reusable workflow
// that fails/skips. Step-level no-if checks cannot see that.
//
// Structural rule: the job has no if:, no strategy:, and no needs: —
// it runs unconditionally on the trigger. The live workflow matches
// this. Unconditional needs are not allowed: a needed job that
// `exit 1`s still skips the dependent. Do not grow an if-expression,
// matrix-emptiness, or uses:-skip catalog.
//
// If needs: is present, every job in the transitive graph is still
// inspected so skippable shapes fail with a specific reason (if:,
// strategy:/matrix, job-level uses:) before the no-needs catch-all.
function assertJobHasNoStrategy(job, label) {
  assert.equal(
    Object.hasOwn(job ?? {}, "strategy"),
    false,
    `${label} must not set strategy: (an empty or cancelled matrix skips spec-and-test-integrity); got strategy: ${JSON.stringify(job?.strategy)}`
  );
}

function assertNeededJobCannotSkipDependent(job, id) {
  assertHasNoIf(job, `needed job ${id}`);
  assert.equal(
    Object.hasOwn(job ?? {}, "uses"),
    false,
    `needed job ${id} must not be a reusable workflow (uses: can skip or fail, which skips spec-and-test-integrity); got uses: ${JSON.stringify(job?.uses)}`
  );
  assertJobHasNoStrategy(job, `needed job ${id}`);
}

function assertIntegrityJobIsUnconditionallyReachable(workflowDoc) {
  const jobs = workflowDoc?.jobs;
  assert.ok(jobs && typeof jobs === "object", "missing jobs");
  const start = integrityJob(workflowDoc);
  assertHasNoIf(start, "spec-and-test-integrity");
  assertJobHasNoStrategy(start, "spec-and-test-integrity");

  const visited = new Set();
  const stack = ["spec-and-test-integrity"];
  while (stack.length > 0) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const job = jobs[id];
    assert.ok(
      job,
      `spec-and-test-integrity needs missing job ${id}`
    );
    if (id !== "spec-and-test-integrity") {
      assertNeededJobCannotSkipDependent(job, id);
    }
    for (const dep of neededJobIds(job, id)) {
      stack.push(dep);
    }
  }

  const directNeeds = neededJobIds(start, "spec-and-test-integrity");
  assert.equal(
    directNeeds.length,
    0,
    "spec-and-test-integrity must have no needs: (GitHub skips this job when any needed job fails, is skipped, is cancelled, is an empty matrix, or is a reusable-workflow skip); " +
      `got needs: ${JSON.stringify(start.needs)}`
  );
}

// Checks YAML facts the structural parse can pin: the mutation-proof
// step (and its job) do not set continue-on-error to a truthy value,
// and they carry no `if:` (so `if: false` cannot skip the producer).
// Locators select every matching step in spec-and-test-integrity, so a
// decoy job or an earlier same-job decoy step cannot hide a disabled
// producer. `|| true` remains out of scope — do not grow this into a
// YAML-pattern catalog of evasions.
//
// `.github/workflows/agent-quality-sensors.yml` is in
// MUTATION_PROOF_ENFORCEMENT_PATHS, so any change to it fires the
// mutation-proof gate: the gate requires a reviewable mutation-proof
// claim. That path was verified by executing a mutation of the workflow
// file. Independent review, and the enforcement tracked in issue #1487,
// are external dependencies; this code does not cause them.
function assertMutationProofStepDoesNotSetContinueOnError(workflowDoc) {
  const found = findMutationProofWorkflowStep(workflowDoc);
  assert.ok(
    found.length > 0,
    "workflow must contain a step that runs scripts/agent-mutation-proof.mjs"
  );
  for (const { job, step } of found) {
    assertHasNoIf(job, "mutation-proof job");
    assertHasNoIf(step, "mutation-proof step");
    assert.equal(
      continueOnErrorEnabled(step["continue-on-error"]),
      false,
      `mutation-proof step does not set continue-on-error (this is not a proof the step is blocking); got ${JSON.stringify(step["continue-on-error"])}`
    );
    assert.equal(
      continueOnErrorEnabled(job["continue-on-error"]),
      false,
      `mutation-proof job does not set continue-on-error (this is not a proof the step is blocking); got ${JSON.stringify(job["continue-on-error"])}`
    );
  }
}

test("history sensor job can read both issues and pull requests", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assert.deepEqual(integrityJob(workflowDoc).permissions, {
    contents: "read",
    issues: "read",
    "pull-requests": "read",
  });
});

test("sensor workflow executes trusted base code and treats the PR head as data", () => {
  const workflow = readSensorWorkflowYaml();
  const workflowDoc = load(workflow);

  assert.match(workflow, /^\s{2}pull_request_target:\s*$/m);
  assert.doesNotMatch(workflow, /^\s{2}pull_request:\s*$/m);
  assertTrustedBaseCheckoutUsesWorkflowSourceCommit(workflowDoc);
  assert.match(workflow, /path: untrusted-head/);
  assert.match(workflow, /working-directory: trusted-base/g);
  assert.doesNotMatch(workflow, /working-directory: untrusted-head/);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.doesNotMatch(workflow, /npm ci(?! --ignore-scripts)/);
  assert.match(
    workflow,
    /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/
  );
  assert.match(
    workflow,
    /test "\$\(git -C \.\.\/untrusted-head rev-parse HEAD\)" = "\$HEAD_SHA"/
  );
  assert.match(
    workflow,
    /node scripts\/agent-spec-todo-delta\.mjs --base "\$BASE_SHA" --head "\$HEAD_SHA"/
  );
  assert.match(
    workflow,
    /node scripts\/agent-test-integrity\.mjs --base "\$BASE_SHA" --head "\$HEAD_SHA"/
  );
  assert.match(
    workflow,
    /node scripts\/agent-mutation-proof\.mjs --base "\$BASE_SHA" --head "\$HEAD_SHA"/
  );
  assert.doesNotMatch(workflow, /agent-mutation-proof-execute/);
  assert.doesNotMatch(workflow, /node\s+\.\.\/untrusted-head/);
  assertAnalyzersPassPrEventShas(workflowDoc);
  assertIntegrityStepKeepsWorkflowSourceCheckout(workflowDoc);
  assertMutationProofStepDoesNotSetContinueOnError(workflowDoc);
  assertIntegrityJobIsUnconditionallyReachable(workflowDoc);
});

test("mutation-proof workflow step that sets continue-on-error fails the continue-on-error assertion", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assertMutationProofStepDoesNotSetContinueOnError(workflowDoc);

  const withContinueOnError = structuredClone(workflowDoc);
  const [continueOnErrorStep] = findMutationProofWorkflowStep(withContinueOnError);
  continueOnErrorStep.step["continue-on-error"] = true;
  assert.throws(
    () => assertMutationProofStepDoesNotSetContinueOnError(withContinueOnError),
    /does not set continue-on-error/
  );
});

test("mutation-proof workflow step that sets if: false fails the no-if assertion", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assertMutationProofStepDoesNotSetContinueOnError(workflowDoc);

  const disabled = structuredClone(workflowDoc);
  const [found] = findMutationProofWorkflowStep(disabled);
  found.step.if = false;
  assert.throws(
    () => assertMutationProofStepDoesNotSetContinueOnError(disabled),
    /must have no if/,
  );

  const disabledJob = structuredClone(workflowDoc);
  integrityJob(disabledJob).if = false;
  assert.throws(
    () => assertMutationProofStepDoesNotSetContinueOnError(disabledJob),
    /must have no if/,
  );
});

test("trusted-base checkout of the frozen PR base.sha fails the workflow-source assertion", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assertTrustedBaseCheckoutUsesWorkflowSourceCommit(workflowDoc);

  const reverted = structuredClone(workflowDoc);
  const [trustedBase] = trustedBaseCheckoutSteps(reverted);
  trustedBase.with.ref = PR_EVENT_BASE_SHA;
  assert.throws(
    () => assertTrustedBaseCheckoutUsesWorkflowSourceCommit(reverted),
    /trusted-base checkout ref must be the workflow-source commit/
  );
});

test("analyzer steps that drop PR event SHAs fail the comparison-data assertion", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assertAnalyzersPassPrEventShas(workflowDoc);

  const mutatedEnv = structuredClone(workflowDoc);
  const [firstAnalyzer] = analyzerWorkflowSteps(mutatedEnv);
  firstAnalyzer.step.env.BASE_SHA = WORKFLOW_SOURCE_REF;
  assert.throws(
    () => assertAnalyzersPassPrEventShas(mutatedEnv),
    /env\.BASE_SHA must be the PR event base sha/
  );

  const mutatedRun = structuredClone(workflowDoc);
  const [firstRun] = analyzerWorkflowSteps(mutatedRun);
  firstRun.step.run = firstRun.step.run.replace(
    '--base "$BASE_SHA" --head "$HEAD_SHA"',
    '--base "$GITHUB_SHA" --head "$HEAD_SHA"'
  );
  assert.throws(
    () => assertAnalyzersPassPrEventShas(mutatedRun),
    /must pass --base "\$BASE_SHA" --head "\$HEAD_SHA"/
  );
});

function locatorTargetSteps(job) {
  return (job?.steps ?? []).filter((step) => {
    if (typeof step?.run !== "string") return false;
    return (
      ANALYZER_SCRIPTS.some((script) => step.run.includes(script)) ||
      step.run.includes(GITHUB_SHA_HEAD_ASSERTION)
    );
  });
}

function assertCompleteLocatorClone(steps, label) {
  for (const script of ANALYZER_SCRIPTS) {
    const step = steps.find(
      (candidate) =>
        typeof candidate?.run === "string" && candidate.run.includes(script)
    );
    assert.ok(step, `${label} must clone a step that runs ${script}`);
    assert.equal(
      Object.hasOwn(step, "if"),
      false,
      `${label} ${script} clone must be unconditional`
    );
    assert.equal(
      step.env?.BASE_SHA,
      PR_EVENT_BASE_SHA,
      `${label} ${script} env.BASE_SHA must be the PR event base sha`
    );
    assert.equal(
      step.env?.HEAD_SHA,
      PR_EVENT_HEAD_SHA,
      `${label} ${script} env.HEAD_SHA must be the PR event head sha`
    );
    assert.match(
      step.run,
      /--base "\$BASE_SHA" --head "\$HEAD_SHA"/,
      `${label} ${script} must pass --base "$BASE_SHA" --head "$HEAD_SHA"`
    );
  }
  const integrity = steps.find(
    (candidate) =>
      typeof candidate?.run === "string" &&
      candidate.run.includes(GITHUB_SHA_HEAD_ASSERTION)
  );
  assert.ok(integrity, `${label} must clone the integrity HEAD=GITHUB_SHA step`);
  assert.equal(
    Object.hasOwn(integrity, "if"),
    false,
    `${label} integrity clone must be unconditional`
  );
  assert.match(
    integrity.run,
    /git cat-file -e "\$\{BASE_SHA\}\^\{commit\}"/,
    `${label} integrity clone must verify BASE_SHA with git cat-file -e`
  );
  assert.equal(
    /(?:^|\n)\s*git\s+(checkout|switch|reset)\b/.test(
      integrity.run.slice(
        integrity.run.indexOf(GITHUB_SHA_HEAD_ASSERTION) +
          GITHUB_SHA_HEAD_ASSERTION.length
      )
    ),
    false,
    `${label} integrity clone must not git checkout/switch/reset after the GITHUB_SHA assertion`
  );
}

function yamlRoundTrip(doc) {
  return load(dump(doc, { lineWidth: -1, noRefs: true }));
}

function withPrecedingDecoyJob(workflowDoc) {
  const clone = structuredClone(workflowDoc);
  const realJob = integrityJob(clone);
  const targets = locatorTargetSteps(realJob);
  assert.ok(
    targets.length >= 4,
    "spec-and-test-integrity must contain the locator target steps"
  );
  const decoySteps = targets.map((step) => structuredClone(step));
  for (const step of targets) {
    step.if = false;
  }
  clone.jobs = {
    "decoy-producer": {
      name: "decoy producer",
      "runs-on": "ubuntu-latest",
      steps: decoySteps,
    },
    ...clone.jobs,
  };
  return yamlRoundTrip(clone);
}

function withNeedsPrerequisite(workflowDoc, prerequisiteJob) {
  const clone = structuredClone(workflowDoc);
  clone.jobs = {
    "disable-sensors": prerequisiteJob,
    ...clone.jobs,
  };
  integrityJob(clone).needs = "disable-sensors";
  return yamlRoundTrip(clone);
}

function withDisabledNeedsPrerequisite(workflowDoc) {
  return withNeedsPrerequisite(workflowDoc, {
    if: "${{ false }}",
    "runs-on": "ubuntu-latest",
    steps: [{ run: "echo skipped" }],
  });
}

function withFailingNeedsPrerequisite(workflowDoc) {
  return withNeedsPrerequisite(workflowDoc, {
    "runs-on": "ubuntu-latest",
    steps: [{ run: "exit 1" }],
  });
}

function withMatrixSkipNeedsPrerequisite(workflowDoc) {
  return withNeedsPrerequisite(workflowDoc, {
    strategy: { matrix: { os: [] } },
    "runs-on": "ubuntu-latest",
    steps: [{ run: "echo skipped" }],
  });
}

function withEmptyMatrixOnIntegrityJob(workflowDoc) {
  const clone = structuredClone(workflowDoc);
  integrityJob(clone).strategy = { matrix: { os: [] } };
  return yamlRoundTrip(clone);
}

function withUsesSkipNeedsPrerequisite(workflowDoc) {
  return withNeedsPrerequisite(workflowDoc, {
    uses: "./.github/workflows/ci.yml",
  });
}

function withTransitiveDisabledNeedsPrerequisite(workflowDoc) {
  const clone = structuredClone(workflowDoc);
  clone.jobs = {
    "disable-sensors": {
      if: "${{ false }}",
      "runs-on": "ubuntu-latest",
      steps: [{ run: "echo skipped" }],
    },
    intermediate: {
      "runs-on": "ubuntu-latest",
      needs: "disable-sensors",
      steps: [{ run: "echo ok" }],
    },
    ...clone.jobs,
  };
  integrityJob(clone).needs = "intermediate";
  return yamlRoundTrip(clone);
}

function withSameJobDecoySteps(workflowDoc) {
  const clone = structuredClone(workflowDoc);
  const job = integrityJob(clone);
  const targets = locatorTargetSteps(job);
  assert.ok(
    targets.length >= 4,
    "spec-and-test-integrity must contain the locator target steps"
  );
  const decoys = targets.map((step) => structuredClone(step));
  for (const step of targets) {
    step.if = false;
  }
  job.steps = [...decoys, ...job.steps];
  return yamlRoundTrip(clone);
}

test("a preceding decoy job cannot hide a disabled spec-and-test-integrity producer", () => {
  const doc = withPrecedingDecoyJob(load(readSensorWorkflowYaml()));
  assert.equal(Object.keys(doc.jobs)[0], "decoy-producer");
  assert.ok(
    Object.keys(doc.jobs).includes("spec-and-test-integrity"),
    "fixture must keep spec-and-test-integrity"
  );
  assertCompleteLocatorClone(
    doc.jobs["decoy-producer"].steps,
    "preceding decoy job"
  );
  const realTargets = locatorTargetSteps(integrityJob(doc));
  assert.ok(realTargets.length >= 4);
  for (const step of realTargets) {
    assert.equal(step.if, false);
  }

  assert.throws(
    () => assertAnalyzersPassPrEventShas(doc),
    /must have no if/
  );
  assert.throws(
    () => assertIntegrityStepKeepsWorkflowSourceCheckout(doc),
    /must have no if/
  );
  assert.throws(
    () => assertMutationProofStepDoesNotSetContinueOnError(doc),
    /must have no if/
  );
});

test("a same-job decoy step cannot hide a later disabled producer", () => {
  const doc = withSameJobDecoySteps(load(readSensorWorkflowYaml()));
  const job = integrityJob(doc);
  const steps = job.steps ?? [];
  const decoys = [];
  const disabled = [];
  for (const step of steps) {
    if (!locatorTargetSteps({ steps: [step] }).length) continue;
    if (Object.hasOwn(step, "if")) disabled.push(step);
    else decoys.push(step);
  }
  assert.ok(decoys.length >= 4, "same-job fixture must prepend unconditional clones");
  assert.ok(disabled.length >= 4, "same-job fixture must keep later disabled producers");
  const firstDecoyIndex = steps.indexOf(decoys[0]);
  const firstDisabledIndex = steps.indexOf(disabled[0]);
  assert.ok(firstDecoyIndex >= 0);
  assert.ok(firstDisabledIndex > firstDecoyIndex);
  assertCompleteLocatorClone(decoys, "same-job decoy steps");
  for (const step of disabled) {
    assert.equal(step.if, false);
  }

  assert.throws(
    () => assertAnalyzersPassPrEventShas(doc),
    /must have no if/
  );
  assert.throws(
    () => assertIntegrityStepKeepsWorkflowSourceCheckout(doc),
    /must have no if/
  );
  assert.throws(
    () => assertMutationProofStepDoesNotSetContinueOnError(doc),
    /must have no if/
  );
});

function assertExistingProducerContractPasses(workflowDoc) {
  assertTrustedBaseCheckoutUsesWorkflowSourceCommit(workflowDoc);
  assertAnalyzersPassPrEventShas(workflowDoc);
  assertIntegrityStepKeepsWorkflowSourceCheckout(workflowDoc);
  assertMutationProofStepDoesNotSetContinueOnError(workflowDoc);
}

function assertRejectedNeedsFixture(name, inspect, errorPattern) {
  const fixtureYaml = loadContractFixture(name);
  const fixture = load(fixtureYaml);
  assert.equal(typeof fixtureYaml, "string");
  assert.ok(fixture.jobs?.["disable-sensors"]);
  assert.equal(integrityJob(fixture).needs, "disable-sensors");
  assertHasNoIf(integrityJob(fixture), "spec-and-test-integrity");
  inspect(fixture.jobs["disable-sensors"]);
  assertExistingProducerContractPasses(fixture);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(fixture),
    errorPattern
  );
}

test("a skipped needs: prerequisite cannot hide an otherwise-wired spec-and-test-integrity job", () => {
  assertRejectedNeedsFixture(
    "aq-needs-disabled-prerequisite.yml",
    (job) => {
      assert.ok(Object.hasOwn(job, "if"));
    },
    /needed job disable-sensors must have no if/
  );

  const mutatedLive = withDisabledNeedsPrerequisite(
    load(readSensorWorkflowYaml())
  );
  assertExistingProducerContractPasses(mutatedLive);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(mutatedLive),
    /needed job disable-sensors must have no if/
  );
});

test("a matrix needs: prerequisite cannot hide spec-and-test-integrity", () => {
  assertRejectedNeedsFixture(
    "aq-needs-matrix-skip.yml",
    (job) => {
      assert.ok(job.strategy?.matrix);
      assert.deepEqual(job.strategy.matrix.os, []);
      assert.equal(Object.hasOwn(job, "if"), false);
    },
    /needed job disable-sensors must not set strategy:/
  );

  const mutatedLive = withMatrixSkipNeedsPrerequisite(
    load(readSensorWorkflowYaml())
  );
  assertExistingProducerContractPasses(mutatedLive);
  assert.equal(Object.hasOwn(mutatedLive.jobs["disable-sensors"], "if"), false);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(mutatedLive),
    /needed job disable-sensors must not set strategy:/
  );
});

test("a uses: needs: prerequisite cannot hide spec-and-test-integrity", () => {
  assertRejectedNeedsFixture(
    "aq-needs-uses-skip.yml",
    (job) => {
      assert.equal(job.uses, "./.github/workflows/ci.yml");
      assert.equal(Object.hasOwn(job, "if"), false);
      assert.equal(Object.hasOwn(job, "strategy"), false);
    },
    /needed job disable-sensors must not be a reusable workflow/
  );

  const mutatedLive = withUsesSkipNeedsPrerequisite(
    load(readSensorWorkflowYaml())
  );
  assertExistingProducerContractPasses(mutatedLive);
  assert.equal(Object.hasOwn(mutatedLive.jobs["disable-sensors"], "if"), false);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(mutatedLive),
    /needed job disable-sensors must not be a reusable workflow/
  );
});

test("an unconditional failing needs: prerequisite cannot hide spec-and-test-integrity", () => {
  assertRejectedNeedsFixture(
    "aq-needs-failing-prerequisite.yml",
    (job) => {
      assert.equal(Object.hasOwn(job, "if"), false);
      assert.equal(Object.hasOwn(job, "strategy"), false);
      assert.equal(Object.hasOwn(job, "uses"), false);
      assert.equal(job.steps?.[0]?.run, "exit 1");
    },
    /spec-and-test-integrity must have no needs:/
  );

  const mutatedLive = withFailingNeedsPrerequisite(
    load(readSensorWorkflowYaml())
  );
  assertExistingProducerContractPasses(mutatedLive);
  assertHasNoIf(mutatedLive.jobs["disable-sensors"], "disable-sensors");
  assert.equal(Object.hasOwn(mutatedLive.jobs["disable-sensors"], "strategy"), false);
  assert.equal(Object.hasOwn(mutatedLive.jobs["disable-sensors"], "uses"), false);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(mutatedLive),
    /spec-and-test-integrity must have no needs:/
  );
});

test("a transitive skipped needs: ancestor cannot hide spec-and-test-integrity", () => {
  const doc = withTransitiveDisabledNeedsPrerequisite(
    load(readSensorWorkflowYaml())
  );
  assert.equal(integrityJob(doc).needs, "intermediate");
  assertHasNoIf(doc.jobs.intermediate, "intermediate");
  assertExistingProducerContractPasses(doc);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(doc),
    /needed job disable-sensors must have no if/
  );
});

test("spec-and-test-integrity must have no needs; a missing needed job is not allowed", () => {
  const workflowDoc = load(readSensorWorkflowYaml());
  assertIntegrityJobIsUnconditionallyReachable(workflowDoc);
  assert.equal(
    Object.hasOwn(integrityJob(workflowDoc), "needs"),
    false,
    "live spec-and-test-integrity must have no needs:"
  );
  assert.equal(
    Object.hasOwn(integrityJob(workflowDoc), "strategy"),
    false,
    "live spec-and-test-integrity must have no strategy:"
  );

  const missing = structuredClone(workflowDoc);
  integrityJob(missing).needs = "ghost";
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(missing),
    /needs missing job ghost/
  );
});

test("an empty matrix on spec-and-test-integrity cannot skip the job", () => {
  const fixtureYaml = loadContractFixture("aq-integrity-empty-matrix.yml");
  const fixture = load(fixtureYaml);
  assert.equal(typeof fixtureYaml, "string");
  assert.ok(integrityJob(fixture).strategy?.matrix);
  assert.deepEqual(integrityJob(fixture).strategy.matrix.os, []);
  assert.equal(Object.hasOwn(integrityJob(fixture), "if"), false);
  assert.equal(Object.hasOwn(integrityJob(fixture), "needs"), false);
  assertExistingProducerContractPasses(fixture);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(fixture),
    /spec-and-test-integrity must not set strategy:/
  );

  const mutatedLive = withEmptyMatrixOnIntegrityJob(
    load(readSensorWorkflowYaml())
  );
  assertExistingProducerContractPasses(mutatedLive);
  assertHasNoIf(integrityJob(mutatedLive), "spec-and-test-integrity");
  assert.equal(Object.hasOwn(integrityJob(mutatedLive), "needs"), false);
  assert.throws(
    () => assertIntegrityJobIsUnconditionallyReachable(mutatedLive),
    /spec-and-test-integrity must not set strategy:/
  );
});

const GUARD_FILE = "scripts/database-env-guard.mjs";
const NAMED_TEST = "tests/unit/database-env-guard.test.ts";
const mutationProof = (body, changedFiles) =>
  analyzeMutationProof({
    changedFiles,
    metadata: metadata(body),
  });

test("mutation-proof blocks a guard change with no marker", () => {
  const result = mutationProof("", [GUARD_FILE]);
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /database-env-guard\.mjs/);
  assert.match(result.blockers.join("\n"), /Mutation-proof:/);
});

test("mutation-proof blocks when the named test is not in the diff", () => {
  const result = mutationProof(
    `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
    [GUARD_FILE]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /not in this PR's changed files/);
  assert.match(result.blockers.join("\n"), /database-env-guard\.test\.ts/);
  assert.doesNotMatch(result.blockers.join("\n"), /Add "- Mutation-proof:/);
});

test("mutation-proof accepts a named test that is also in the diff", () => {
  const result = mutationProof(
    `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
    [GUARD_FILE, NAMED_TEST]
  );
  assert.equal(result.passed, true);
  assert.equal(result.notices.length, 1);
  assert.match(result.notices.join("\n"), /database-env-guard\.test\.ts/);
  assert.match(result.notices.join("\n"), /#1485/);
});

test("mutation-proof blocks when the marker names the changed guard file itself", () => {
  const guard = "src/lib/seed-fixture-guards.ts";
  const result = mutationProof(
    `- Mutation-proof: broke it -> ${guard} #1485`,
    [guard]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /must be a test file/);
  assert.doesNotMatch(
    result.blockers.join("\n"),
    /not in this PR's changed files/
  );
});

test("mutation-proof blocks when the marker names a non-test file present in the diff", () => {
  const result = mutationProof(
    "- Mutation-proof: broke it -> README.md #1485",
    ["src/lib/seed-fixture-guards.ts", "README.md"]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /must be a test file/);
  assert.doesNotMatch(
    result.blockers.join("\n"),
    /not in this PR's changed files/
  );
});

test("mutation-proof prefers the test-file message when the named path is neither a test nor in the diff", () => {
  const result = mutationProof(
    "- Mutation-proof: broke it -> docs/README.md #1485",
    [GUARD_FILE]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /must be a test file/);
  assert.doesNotMatch(
    result.blockers.join("\n"),
    /not in this PR's changed files/
  );
});

test("mutation-proof blocks two markers", () => {
  const result = mutationProof(
    `- Mutation-proof: first -> ${NAMED_TEST} #1485\n- Mutation-proof: second -> ${NAMED_TEST} #1485`,
    [GUARD_FILE, NAMED_TEST]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /at most one/);
  assert.match(result.blockers.join("\n"), /database-env-guard\.mjs/);
});

test("mutation-proof blocks a marker with no issue link", () => {
  const result = mutationProof(
    `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST}`,
    [GUARD_FILE, NAMED_TEST]
  );
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /must link an issue/);
});

test("mutation-proof does not fire for unrelated paths", () => {
  const result = mutationProof("", [
    "src/lib/event-identity.ts",
    "tests/unit/event-identity.test.ts",
  ]);
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.notices, []);
  assert.deepEqual(result.guardFiles, []);
});

test("a test file whose name contains guard is not a guard file change", () => {
  const result = mutationProof("", [
    "tests/unit/seed-fixture-guards.test.ts",
  ]);
  assert.equal(result.passed, true);
  assert.deepEqual(result.guardFiles, []);
});

test("scripts/*.test.mjs next to a guard is not itself a guard file change", () => {
  const result = mutationProof("", ["scripts/database-env-guard.test.mjs"]);
  assert.equal(result.passed, true);
  assert.deepEqual(result.guardFiles, []);
});

test("enforcement-chain lists the analyzer, workflow, and tests that police the gate", () => {
  assert.deepEqual(
    [...MUTATION_PROOF_ENFORCEMENT_PATHS],
    [
      "scripts/lib/operator-identifiers.mjs",
      "scripts/check-middleware-split.mjs",
      "src/lib/marketing-consent-contract.ts",
      "scripts/agent-mutation-proof.mjs",
      "scripts/agent-quality-sensors-lib.mjs",
      ".github/workflows/agent-quality-sensors.yml",
      "scripts/agent-quality-sensors.test.mjs",
      "tests/unit/agent-mutation-proof.test.ts",
      ".github/workflows/agent-mutation-proof-execute.yml",
      "scripts/agent-mutation-proof-execute.mjs",
      "scripts/agent-mutation-proof-execute-lib.mjs",
      "scripts/agent-mutation-proof-execute.test.mjs",
      "tests/unit/agent-mutation-proof-execute.test.ts",
      "tests/unit/agent-mutation-proof-execute-kill.test.ts",
      ".github/workflows/agent-mutation-proof-verify.yml",
      "scripts/agent-mutation-proof-verify.mjs",
      "scripts/agent-mutation-proof-verify-lib.mjs",
      "scripts/agent-mutation-proof-verify.test.mjs",
    ]
  );
});

for (const path of MUTATION_PROOF_ENFORCEMENT_PATHS) {
  test(`mutation-proof fires for enforcement-chain path ${path}`, () => {
    const result = mutationProof("", [path]);
    assert.equal(result.passed, false);
    assert.deepEqual(result.guardFiles, [path]);
    assert.match(
      result.blockers.join("\n"),
      /stated, reviewable claim that a mutation proof exists/
    );
  });
}

test("enforcement-chain test files remain valid named proofs", () => {
  for (const path of [
    "scripts/agent-quality-sensors.test.mjs",
    "tests/unit/agent-mutation-proof.test.ts",
    "scripts/agent-mutation-proof-execute.test.mjs",
    "tests/unit/agent-mutation-proof-execute.test.ts",
    "tests/unit/agent-mutation-proof-execute-kill.test.ts",
    "scripts/agent-mutation-proof-verify.test.mjs",
  ]) {
    const selfNamed = mutationProof(
      `- Mutation-proof: inverted the continue-on-error assertion -> ${path} #1485`,
      [path]
    );
    assert.equal(selfNamed.passed, true, path);
    assert.equal(selfNamed.guardFiles.length, 1);

    const otherNamed = mutationProof(
      `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
      [path, NAMED_TEST]
    );
    assert.equal(otherNamed.passed, true, path);
  }
});

test("a sensors.yml outside the explicit enforcement list does not fire", () => {
  const result = mutationProof("", [
    ".github/workflows/other-quality-sensors.yml",
  ]);
  assert.equal(result.passed, true);
  assert.deepEqual(result.guardFiles, []);
});

test("pathsFromDiffNameStatus includes rename source and destination", () => {
  const output = [
    "R100",
    "scripts/database-env-guard.mjs",
    "scripts/database-env-check.mjs",
    "",
  ].join("\0");
  assert.deepEqual(pathsFromDiffNameStatus(output), [
    "scripts/database-env-guard.mjs",
    "scripts/database-env-check.mjs",
  ]);
});

test("mutation-proof fires when a rename source was a guard file", () => {
  const destOnly = mutationProof("", ["scripts/database-env-check.mjs"]);
  assert.equal(destOnly.passed, true);
  assert.deepEqual(destOnly.guardFiles, []);

  const changedFiles = pathsFromDiffNameStatus(
    [
      "R096",
      "scripts/database-env-guard.mjs",
      "scripts/database-env-check.mjs",
      "",
    ].join("\0")
  );
  const result = mutationProof("", changedFiles);
  assert.equal(result.passed, false);
  assert.deepEqual(result.guardFiles, ["scripts/database-env-guard.mjs"]);
});

test("pathsFromDiffNameStatus still reports ordinary modifications", () => {
  const output = ["M", "src/lib/event-identity.ts", "A", "README.md", ""].join(
    "\0"
  );
  assert.deepEqual(pathsFromDiffNameStatus(output), [
    "src/lib/event-identity.ts",
    "README.md",
  ]);
});

test("mutation-proof missing-marker message is a stated claim not a proof", () => {
  const result = mutationProof("", [GUARD_FILE]);
  assert.match(
    result.blockers.join("\n"),
    /stated, reviewable claim that a mutation proof exists, not a mutation proof \(#1487\)/
  );
});

test("mutation-proof accepted notice is a stated claim not a proof", () => {
  const result = mutationProof(
    `- Mutation-proof: inverted predicate never failed -> ${NAMED_TEST} #1485`,
    [GUARD_FILE, NAMED_TEST]
  );
  assert.match(
    result.notices.join("\n"),
    /stated, reviewable claim that a mutation proof exists/
  );
  assert.match(result.notices.join("\n"), /not a mutation proof \(#1487\)/);
});

test("privacy verification guard requires mutation evidence without widening ordinary tests", () => {
  const guard = analyzeMutationProof({ changedFiles: ["tests/unit/data-subject-erasure-verification-closure.test.ts"], metadata: metadata() });
  assert.deepEqual(guard.guardFiles, ["tests/unit/data-subject-erasure-verification-closure.test.ts"]);
  assert.equal(guard.passed, false);
  const ordinary = analyzeMutationProof({ changedFiles: ["tests/unit/data-subject-copied-identity.test.ts"], metadata: metadata() });
  assert.deepEqual(ordinary.guardFiles, []);
  assert.equal(ordinary.passed, true);
});

 test("operator identifier mutation scope is exact", () => {
   for (const path of ["scripts/lib/operator-identifiers.mjs.bak", "scripts/lib/operator-identifiers.test.mjs", "other/operator-identifiers.mjs"]) {
     const result = mutationProof("", [path]);
     assert.equal(result.passed, true, path);
     assert.deepEqual(result.guardFiles, [], path);
   }
 });

test("operator identifier mutation subject classification is exact", () => {
  const subject = mutationProof("", ["scripts/lib/operator-identifiers.mjs"]);
  assert.equal(subject.passed, false);
  assert.deepEqual(subject.guardFiles, ["scripts/lib/operator-identifiers.mjs"]);

  for (const path of [
    "scripts/lib/operator-identifiers.mjs.bak",
    "scripts/lib/operator-identifiers.test.mjs",
    "scripts/lib/operator-identifiers/loader.mjs",
    "other/scripts/lib/operator-identifiers.mjs",
  ]) {
    const lookalike = mutationProof("", [path]);
    assert.equal(lookalike.passed, true, path);
    assert.deepEqual(lookalike.guardFiles, [], path);
  }
});

// Real registrations must remain readable by the same contract used in CI.
test("venue MCP table registrations have enumerable literal titles (#172)", () => {
  for (const path of ["tests/unit/mcp-venues.test.ts", "tests/integration/mcp-venues.integration.ts"]) {
    const parsed = parseTestSource(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), path);
    assert.deepEqual(parsed.unsupportedDefinitions, [], path);
    assert.ok(parsed.definitions.some(({ title }) => title.includes("%s") || title.includes("$name")), path);
  }
});
