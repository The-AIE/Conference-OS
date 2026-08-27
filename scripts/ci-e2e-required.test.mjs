/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import { evaluateE2ERequired } from "./ci-e2e-required.mjs";
import { classifyChangedFiles } from "./detect-e2e-paths.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8"
);
const gateScript = fileURLToPath(
  new URL("./ci-e2e-required.mjs", import.meta.url)
);

const CONTRACT_FIXTURES = new URL(
  "../tests/fixtures/workflow-contract-1522/",
  import.meta.url
);

function assertStepHasNoIf(step, label) {
  assert.equal(
    Object.hasOwn(step ?? {}, "if"),
    false,
    `${label} must have no if: (unconditional terminal step); got if: ${JSON.stringify(step?.if)}`
  );
}

function enforceRequiredE2EStep(doc) {
  const job = doc?.jobs?.["build-e2e-required"];
  assert.ok(job, "missing jobs.build-e2e-required");
  const steps = job.steps;
  assert.ok(
    Array.isArray(steps) && steps.length > 0,
    "missing build-e2e-required steps"
  );
  const step = steps.find(
    (entry) => entry.name === "Enforce required E2E result"
  );
  assert.ok(step, "missing Enforce required E2E result step");
  return { job, step, steps };
}

test("build-e2e-required is a stable always-running aggregate", () => {
  assert.match(
    workflow,
    /^  build-e2e-required:\n    name: build-e2e-required\n    needs: \[detect-e2e-paths, build-e2e\]\n    if: always\(\)$/m
  );
  assert.match(
    workflow,
    /PATH_DETECTION_RESULT: \$\{\{ needs\.detect-e2e-paths\.result \}\}/
  );
  assert.match(
    workflow,
    /E2E_REQUIRED: \$\{\{ needs\.detect-e2e-paths\.outputs\.e2e \}\}/
  );
  assert.match(workflow, /E2E_RESULT: \$\{\{ needs\.build-e2e\.result \}\}/);
  assert.match(workflow, /run: node scripts\/ci-e2e-required\.mjs/);
});

test("the Enforce required E2E result step is unconditional (executes, not just wired)", () => {
  // The aggregate job runs on `if: always()` so it reports on every path; the
  // preceding test checks that. But `always()` on the job says nothing about
  // the terminal step: `if: false` on "Enforce required E2E result" would skip
  // the gate on every run while the required aggregate stayed green — wiring
  // asserted, execution not. Assert the enforcement step carries no falsy if:.
  const { step, steps } = enforceRequiredE2EStep(load(workflow));
  assertStepHasNoIf(step, "Enforce required E2E result");
  // It is the step that actually invokes the gate, and the last step, so no
  // always() reporter can sit after it masking a disabled enforcement.
  assert.equal(step.run, "node scripts/ci-e2e-required.mjs");
  assert.equal(steps.indexOf(step), steps.length - 1);
});

test("a fixture that disables the Enforce step turns the unconditional assertion red", () => {
  // Non-vacuity (#1450): the exact mutation the assertion exists to catch —
  // `if: false` on the terminal enforcement step — must fail the assertion.
  const fixture = readFileSync(
    new URL("ce1-enforce-disabled.yml", CONTRACT_FIXTURES),
    "utf8"
  );
  const { step } = enforceRequiredE2EStep(load(fixture));
  assert.throws(
    () => assertStepHasNoIf(step, "Enforce required E2E result"),
    /must have no if/
  );
});

test("build-e2e-required accepts only a legitimate skip or shard success", () => {
  const results = ["success", "failure", "cancelled", "skipped"];
  const requiredValues = ["true", "false", ""];

  for (const detection of results) {
    for (const required of requiredValues) {
      for (const e2e of results) {
        const state = `${detection}:${required}:${e2e}`;
        const expected =
          state === "success:false:skipped" ||
          state === "success:true:success";
        assert.equal(
          evaluateE2ERequired({
            pathDetectionResult: detection,
            e2eRequired: required,
            e2eResult: e2e,
          }).accepted,
          expected,
          state
        );
      }
    }
  }
});

test("build-e2e-required rejects missing dependency outputs", () => {
  assert.deepEqual(
    evaluateE2ERequired({
      pathDetectionResult: "success",
      e2eRequired: "",
      e2eResult: "skipped",
    }),
    {
      accepted: false,
      message:
        "build-e2e-required rejected path detection=success, required=<empty>, matrix=skipped.",
    }
  );
});

test("the workflow CLI fails closed and accepts only honest terminal states", () => {
  const run = (overrides) =>
    spawnSync(process.execPath, [gateScript], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH_DETECTION_RESULT: "success",
        E2E_REQUIRED: "true",
        E2E_RESULT: "failure",
        ...overrides,
      },
    });

  const failure = run({});
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /::error::build-e2e-required rejected/);

  const shardSuccess = run({ E2E_RESULT: "success" });
  assert.equal(shardSuccess.status, 0);
  assert.match(shardSuccess.stdout, /matrix shards succeeded/);

  const legitimateSkip = run({
    E2E_REQUIRED: "false",
    E2E_RESULT: "skipped",
  });
  assert.equal(legitimateSkip.status, 0);
  assert.match(legitimateSkip.stdout, /legitimately path-skipped/);
});

test("e2e path detection includes deployment build controls", () => {
  assert.match(workflow, /node scripts\/detect-e2e-paths\.mjs/);
  for (const path of [
    "scripts/build.mjs",
    "scripts/schema-diff-guard.mjs",
    "scripts/database-env-guard.mjs",
    "vercel.json",
  ]) {
    assert.equal(
      classifyChangedFiles([path]).e2e,
      true,
      `${path} must trigger build-e2e`
    );
  }
});

// ---------------------------------------------------------------------------
// Issue #648 — CI cost contracts (paths gate, 2 shards, PR-only cancel)
// ---------------------------------------------------------------------------

test("CI cancels in-progress runs only for pull_request (never main push)", () => {
  assert.match(
    workflow,
    /concurrency:\n  group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n(?:  #[^\n]*\n)*  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/
  );
});

test("build-e2e is gated by detect-e2e-paths and uses exactly 2 shards", () => {
  assert.match(workflow, /^  detect-e2e-paths:\n/m);
  assert.match(
    workflow,
    /^  build-e2e:\n    name: build-e2e \(\$\{\{ matrix\.shard \}\}\/2\)\n    needs: detect-e2e-paths\n    if: needs\.detect-e2e-paths\.outputs\.e2e == 'true'$/m
  );
  assert.match(workflow, /shard: \[1, 2\]/);
  assert.match(
    workflow,
    /npx playwright test --shard=\$\{\{ matrix\.shard \}\}\/2/
  );
  // Do not regress back to 4 shards (pre-#648 burn rate).
  assert.doesNotMatch(workflow, /shard:\s*\[1,\s*2,\s*3,\s*4\]/);
  assert.doesNotMatch(workflow, /--shard=\$\{\{ matrix\.shard \}\}\/4/);
});

test("quality is not path-gated; only build-e2e is (active-work gate)", () => {
  // Isolate the quality job body (until the next top-level job key).
  const qualityBlock = workflow.match(
    /^  quality:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n)/m
  );
  assert.ok(qualityBlock, "quality job must exist");
  assert.doesNotMatch(qualityBlock[0], /\bneeds:\s*detect-e2e-paths\b/);
  assert.doesNotMatch(qualityBlock[0], /\bif:\s*needs\.detect-e2e-paths\b/);
  assert.match(workflow, /quality is intentionally NOT path-filtered/);
});

test("Lighthouse runs only on shard 1 so the matrix does not double LHCI minutes", () => {
  const lhIf =
    "if: needs.detect-e2e-paths.outputs.lighthouse == 'true' && matrix.shard == 1";
  const lhSteps = [
    "Warm Lighthouse routes",
    "Pin Lighthouse browser to Playwright Chromium",
    "Validate Lighthouse configuration",
    "Lighthouse CI (Core Web Vitals + a11y + SEO budgets)",
  ];
  for (const name of lhSteps) {
    assert.ok(
      workflow.includes(`- name: ${name}\n        ${lhIf}`),
      `${name} must be shard-1 only`
    );
  }
  // No Lighthouse step should still run on every shard (pre-#648 double burn).
  assert.doesNotMatch(
    workflow,
    /name: Lighthouse CI[\s\S]*?if: needs\.detect-e2e-paths\.outputs\.lighthouse == 'true'\n/
  );
});
