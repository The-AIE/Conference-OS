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

import { evaluateE2ERequired } from "./ci-e2e-required.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8"
);
const gateScript = fileURLToPath(
  new URL("./ci-e2e-required.mjs", import.meta.url)
);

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
  for (const path of [
    "scripts/build.mjs",
    "scripts/schema-diff-guard.mjs",
    "scripts/database-env-guard.mjs",
    "vercel.json",
  ]) {
    assert.ok(
      workflow.includes(path.replaceAll(".", "\\.")),
      `${path} must trigger build-e2e`
    );
  }
});
