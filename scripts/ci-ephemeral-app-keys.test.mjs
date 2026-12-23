/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const helperPath = join(repoRoot, "scripts", "ci-ephemeral-app-keys.sh");

const WORKFLOW_CONTRACTS = Object.freeze({
  ".github/workflows/ci.yml": Object.freeze({
    "build-e2e": Object.freeze([
      "SECRETS_ENCRYPTION_KEY",
      "NEXTAUTH_SECRET",
    ]),
  }),
  ".github/workflows/clerk-authz-matrix.yml": Object.freeze({
    "clerk-authz-matrix": Object.freeze(["SECRETS_ENCRYPTION_KEY"]),
  }),
});

const APP_TOUCH_PATTERN =
  /\b(?:npx prisma migrate deploy|npm run (?:seed|build|start))\b/;
const APP_BOOT_PATTERN = /\bnpm run start\b/;
const HELPER_PATTERN =
  /^scripts\/ci-ephemeral-app-keys\.sh(?:\s+([A-Z0-9_ ]+))?$/;

function clone(value) {
  return structuredClone(value);
}

function runText(step) {
  return typeof step?.run === "string" ? step.run.trim() : "";
}

export function assertEphemeralKeyWorkflowContract(workflowPath, document) {
  const expectedJobs = WORKFLOW_CONTRACTS[workflowPath];
  assert.ok(expectedJobs, `unexpected workflow contract: ${workflowPath}`);

  const jobs = document?.jobs ?? {};
  const bootJobs = Object.entries(jobs).filter(([, job]) =>
    job?.steps?.some((step) => APP_BOOT_PATTERN.test(runText(step)))
  );
  assert.deepEqual(
    bootJobs.map(([jobName]) => jobName).sort(),
    Object.keys(expectedJobs).sort(),
    `${workflowPath} production boot job inventory changed`
  );

  for (const [jobName, job] of bootJobs) {
    const steps = job.steps;
    const helperIndexes = steps
      .map((step, index) => (HELPER_PATTERN.test(runText(step)) ? index : -1))
      .filter((index) => index >= 0);
    assert.equal(
      helperIndexes.length,
      1,
      `${workflowPath}:${jobName} must call the ephemeral-key helper exactly once`
    );

    const firstAppTouchIndex = steps.findIndex((step) =>
      APP_TOUCH_PATTERN.test(runText(step))
    );
    assert.ok(
      firstAppTouchIndex >= 0,
      `${workflowPath}:${jobName} must contain a production app step`
    );
    assert.ok(
      helperIndexes[0] < firstAppTouchIndex,
      `${workflowPath}:${jobName} must generate keys before migrate, seed, build, or start`
    );

    const match = runText(steps[helperIndexes[0]]).match(HELPER_PATTERN);
    assert.ok(match, `${workflowPath}:${jobName} helper invocation must be literal`);
    const actualNames = match[1]?.split(/\s+/).filter(Boolean) ?? [];
    assert.deepEqual(
      actualNames,
      expectedJobs[jobName],
      `${workflowPath}:${jobName} ephemeral key names changed`
    );
  }
}

function readWorkflow(workflowPath) {
  return load(readFileSync(join(repoRoot, workflowPath), "utf8"));
}

test("production app jobs generate only their expected ephemeral keys before app access (#534)", () => {
  for (const workflowPath of Object.keys(WORKFLOW_CONTRACTS)) {
    assertEphemeralKeyWorkflowContract(
      workflowPath,
      readWorkflow(workflowPath)
    );
  }
});

test("workflow contract rejects a missing, late, or broadened helper call (#534)", () => {
  const workflowPath = ".github/workflows/ci.yml";
  const original = readWorkflow(workflowPath);

  const missing = clone(original);
  missing.jobs["build-e2e"].steps = missing.jobs["build-e2e"].steps.filter(
    (step) => !HELPER_PATTERN.test(runText(step))
  );
  assert.throws(
    () => assertEphemeralKeyWorkflowContract(workflowPath, missing),
    /exactly once/
  );

  const late = clone(original);
  const lateSteps = late.jobs["build-e2e"].steps;
  const helperIndex = lateSteps.findIndex((step) =>
    HELPER_PATTERN.test(runText(step))
  );
  const [helper] = lateSteps.splice(helperIndex, 1);
  lateSteps.push(helper);
  assert.throws(
    () => assertEphemeralKeyWorkflowContract(workflowPath, late),
    /before migrate, seed, build, or start/
  );

  const broadened = clone(original);
  const broadenedStep = broadened.jobs["build-e2e"].steps.find((step) =>
    HELPER_PATTERN.test(runText(step))
  );
  broadenedStep.run += " CLERK_SECRET_KEY";
  assert.throws(
    () => assertEphemeralKeyWorkflowContract(workflowPath, broadened),
    /ephemeral key names changed/
  );
});

test("Clerk job cannot shadow its signing path with NEXTAUTH_SECRET (#534)", () => {
  const workflowPath = ".github/workflows/clerk-authz-matrix.yml";
  const document = readWorkflow(workflowPath);
  const helperStep = document.jobs["clerk-authz-matrix"].steps.find((step) =>
    HELPER_PATTERN.test(runText(step))
  );
  helperStep.run += " NEXTAUTH_SECRET";
  assert.throws(
    () => assertEphemeralKeyWorkflowContract(workflowPath, document),
    /ephemeral key names changed/
  );
});

test("helper writes distinct masked 32-byte base64 values to GITHUB_ENV (#534)", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "ci-ephemeral-app-keys-"));
  const githubEnv = join(tempDir, "github-env");
  writeFileSync(githubEnv, "", { mode: 0o600 });

  try {
    const result = spawnSync(
      helperPath,
      ["SECRETS_ENCRYPTION_KEY", "NEXTAUTH_SECRET"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, GITHUB_ENV: githubEnv },
      }
    );
    assert.equal(result.status, 0, "helper must exit successfully");
    assert.equal(result.stderr, "", "helper must not write to stderr");

    const assignments = readFileSync(githubEnv, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      });
    assert.deepEqual(
      assignments.map(([name]) => name),
      ["SECRETS_ENCRYPTION_KEY", "NEXTAUTH_SECRET"],
      "helper must write only the requested variable names"
    );
    assert.ok(
      assignments.every(([, value]) =>
        /^[A-Za-z0-9+/]{43}=$/.test(value)
      ),
      "every generated value must be canonical base64 for 32 bytes"
    );
    assert.ok(
      assignments.every(([, value]) => Buffer.from(value, "base64").length === 32),
      "every generated value must decode to 32 bytes"
    );
    assert.equal(
      new Set(assignments.map(([, value]) => value)).size,
      assignments.length,
      "each requested variable must receive a distinct value"
    );

    const maskLines = result.stdout.trim().split("\n");
    assert.equal(
      maskLines.length,
      assignments.length,
      "helper must emit exactly one masking command per value"
    );
    assert.ok(
      assignments.every(([, value]) =>
        maskLines.includes(`::add-mask::${value}`)
      ),
      "every value must be masked before GITHUB_ENV receives it"
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("helper rejects unapproved names without writing key material (#534)", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "ci-ephemeral-app-keys-"));
  const githubEnv = join(tempDir, "github-env");
  writeFileSync(githubEnv, "", { mode: 0o600 });

  try {
    const result = spawnSync(helperPath, ["CLERK_SECRET_KEY"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ENV: githubEnv },
    });
    assert.notEqual(result.status, 0, "unapproved names must fail closed");
    assert.equal(result.stdout, "", "rejection must not emit key material");
    assert.equal(
      readFileSync(githubEnv, "utf8"),
      "",
      "rejection must not modify GITHUB_ENV"
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
