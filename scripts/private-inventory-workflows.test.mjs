/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { load } from "js-yaml";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const WORKFLOWS = resolve(ROOT, ".github", "workflows");
const PRIVATE_INVENTORY = "${{ secrets.CONFERENCEOS_DATABASE_IDENTIFIERS }}";
const INVENTORY_ENV = "CONFERENCEOS_DATABASE_IDENTIFIERS";

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

const workflowFiles = readdirSync(WORKFLOWS)
  .filter((entry) => entry.endsWith(".yml") || entry.endsWith(".yaml"));

const trustedJobs = new Map([
  ["neon-preview-cleanup.yml", new Set(["cleanup"])],
  ["neon-rehearsal-baseline-sync.yml", new Set(["sync-baseline"])],
  ["neon-rehearsal-cow.yml", new Set(["provision", "cleanup"])],
  ["neon-rehearsal-cow-v3.yml", new Set(["provision", "cleanup"])],
  ["production-migrate.yml", new Set(["apply-production-migrations", "cleanup-ephemeral-rehearsal"])],
]);

function workflow(name) {
  return load(readFileSync(resolve(WORKFLOWS, name), "utf8"));
}

function secretReferences(value, path = []) {
  if (typeof value === "string") {
    return value.includes(PRIVATE_INVENTORY) ? [path] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => secretReferences(entry, [...path, index]));
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) => secretReferences(entry, [...path, key]));
  }
  return [];
}

function stepByName(job, name) {
  const step = job.steps?.find((entry) => entry?.name === name);
  assert.ok(step, `missing step ${name}`);
  return step;
}

test("private operator inventory is referenced only by explicitly trusted jobs", () => {
  const seen = new Set();
  for (const name of workflowFiles) {
    const document = workflow(name);
    for (const path of secretReferences(document)) {
      assert.equal(path[0], "jobs", `${name}: private inventory reference must be inside a job`);
      const job = String(path[1]);
      assert.ok(trustedJobs.get(name)?.has(job), `${name}:${job} is not allowed the private inventory`);
      seen.add(`${name}:${job}`);
    }
  }
  for (const path of filesUnder(resolve(ROOT, ".github")).filter((entry) => !entry.startsWith(`${WORKFLOWS}/`))) {
    assert.doesNotMatch(readFileSync(path, "utf8"), /secrets\.CONFERENCEOS_DATABASE_IDENTIFIERS/, `${path}: private inventory reference outside workflows`);
  }
  assert.deepEqual(seen, new Set([...trustedJobs].flatMap(([name, jobs]) => [...jobs].map((job) => `${name}:${job}`))));
});

test("trusted readers receive the private inventory at step scope", () => {
  const expectedSteps = {
    "neon-preview-cleanup.yml": { cleanup: ["Delete Neon branches with no open PR"] },
    "neon-rehearsal-baseline-sync.yml": { "sync-baseline": ["Resolve schema-rehearsal-baseline and migrate deploy"] },
    "neon-rehearsal-cow.yml": {
      provision: ["Create Neon COW branch off the clean rehearsal baseline", "Initialize rehearsal child from the trusted commit", "Publish rehearsal database_url"],
      cleanup: ["Delete Neon rehearsal branch"],
    },
    "neon-rehearsal-cow-v3.yml": {
      provision: ["Create Neon COW branch off the clean rehearsal baseline", "Initialize rehearsal child from the trusted commit", "Publish rehearsal database_url"],
      cleanup: ["Delete Neon rehearsal branch"],
    },
    "production-migrate.yml": {
      "apply-production-migrations": [
        "Assert install choice list matches the trusted map",
        "Resolve the install's controlled apply branch",
        "Assert pinned migrations are a trusted prefix",
        "Stage pinned migration.sql over the trusted lock file",
        "Prepare ephemeral production rehearsal",
        "Apply production migrations",
      ],
      "cleanup-ephemeral-rehearsal": ["Stage keyless admission provenance", "Cleanup ephemeral production rehearsal"],
    },
  };

  for (const [name, jobs] of Object.entries(expectedSteps)) {
    const document = workflow(name);
    assert.equal(document.env?.[INVENTORY_ENV], undefined, `${name}: workflow-wide inventory is forbidden`);
    for (const [jobName, stepNames] of Object.entries(jobs)) {
      const job = document.jobs[jobName];
      assert.equal(job.env?.[INVENTORY_ENV], undefined, `${name}:${jobName}: job-wide inventory is forbidden`);
      assert.deepEqual(
        job.steps.filter((step) => step.env?.[INVENTORY_ENV] === PRIVATE_INVENTORY).map((step) => step.name),
        stepNames,
        `${name}:${jobName}: inventory must be limited to the named reader steps`,
      );
      for (const stepName of stepNames) {
        assert.equal(stepByName(job, stepName).env?.[INVENTORY_ENV], PRIVATE_INVENTORY, `${name}:${jobName}:${stepName}`);
      }
    }
  }
});

test("reusable rehearsal boundary stages the private inventory without changing the active pin", () => {
  for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) {
    const declaration = workflow(name).on.workflow_call.secrets[INVENTORY_ENV];
    assert.equal(declaration.required, true, `${name}: reusable secret must be required`);
  }
  const callerSource = readFileSync(resolve(WORKFLOWS, "neon-schema-rehearsal.yml"), "utf8");
  assert.match(callerSource, /neon-rehearsal-cow-v2\.yml@[0-9a-f]{40}/);
  assert.doesNotMatch(callerSource, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  const caller = workflow("neon-schema-rehearsal.yml");
  for (const jobName of ["neon-schema-rehearsal", "neon-cow-delete"]) {
    assert.equal(caller.jobs[jobName].secrets?.[INVENTORY_ENV], undefined);
  }
});

test("untrusted database setup and build steps use only the fictional inventory", () => {
  for (const [name, jobName] of [["ci.yml", "build-e2e"], ["clerk-authz-matrix.yml", "clerk-authz-matrix"]]) {
    const job = workflow(name).jobs[jobName];
    assert.equal(job.env?.[INVENTORY_ENV], undefined, `${name}:${jobName}: inventory must not be job-wide`);
    for (const command of ["npm run seed", "npm run build"]) {
      const step = job.steps.find((entry) => typeof entry?.run === "string" && entry.run.includes(command));
      assert.ok(step, `${name}:${jobName}: missing ${command}`);
      assert.match(step.run, /config\/database-identifiers\.example\.json/, `${name}:${jobName}:${command} must load the fictional inventory`);
      assert.doesNotMatch(step.run, /secrets\.CONFERENCEOS_DATABASE_IDENTIFIERS/);
    }
  }
});

test("preview cleanup resolves project ids at runtime and workflows contain no real Neon identifier pattern", () => {
  const cleanup = stepByName(workflow("neon-preview-cleanup.yml").jobs.cleanup, "Delete Neon branches with no open PR");
  assert.match(cleanup.run, /canonicalPreviewProject/);
  assert.match(cleanup.run, /pinnedProject/);
  assert.equal(workflow("neon-preview-cleanup.yml").jobs.cleanup.strategy, undefined);

  const realIdentifierPattern = /\b(?:[a-z]+-[a-z]+-[0-9]{8}|org-[a-z0-9-]+-[0-9]{8}|ep-[a-z]+-[a-z]+-[a-z0-9]+)\b/g;
  for (const path of filesUnder(resolve(ROOT, ".github"))) {
    const source = readFileSync(path, "utf8");
    assert.deepEqual(source.match(realIdentifierPattern), null, `${path}: real Neon identifier pattern found`);
  }
});
