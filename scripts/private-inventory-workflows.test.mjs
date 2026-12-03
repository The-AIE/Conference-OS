/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { load } from "js-yaml";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const WORKFLOWS = resolve(ROOT, ".github", "workflows");
const PRIVATE_INVENTORY = "${{ secrets.CONFERENCEOS_DATABASE_IDENTIFIERS }}";
const INVENTORY_LOOKUP = /\bsecrets\s*(?:\.\s*CONFERENCEOS_DATABASE_IDENTIFIERS\b|\[\s*'CONFERENCEOS_DATABASE_IDENTIFIERS'\s*\])/i;
const COMPUTED_SECRET_LOOKUP = /\bsecrets\s*\[(?!\s*'(?:[^']|'')*'\s*\])/i;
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
    const expressions = value.match(/\$\{\{[\s\S]*?\}\}/g) ?? [];
    for (const expression of expressions) assert.doesNotMatch(expression, COMPUTED_SECRET_LOOKUP, "computed secrets indices are forbidden; use a static single-quoted key");
    return expressions.some((expression) => INVENTORY_LOOKUP.test(expression)) ? [path] : [];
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

function assertTrustedJobs(name, document) {
  for (const path of secretReferences(document)) {
    const events = typeof document.on === "string" ? [document.on] : Array.isArray(document.on) ? document.on : Object.keys(document.on ?? {});
    assert.ok(!events.includes("pull_request"), `${name}: pull_request workflow code cannot receive private inventory`);
    if (name === "neon-preview-cleanup.yml") {
      assert.equal(document.jobs.cleanup.if, "github.ref == 'refs/heads/main'", "cleanup must refuse every ref except main");
      assert.deepEqual(document.on.pull_request_target, { types: ["closed"], branches: ["main"] });
      assert.deepEqual(events.sort(), ["pull_request_target", "schedule", "workflow_dispatch"]);
      assert.equal(document.jobs.cleanup.steps.length, 1, "cleanup must execute only its inline trusted sweep");
      assert.equal(document.jobs.cleanup.steps[0].uses, undefined, "cleanup must not check out or execute PR code");
    }
    assert.equal(path[0], "jobs", `${name}: private inventory reference must be inside a job`);
    assert.ok(trustedJobs.get(name)?.has(String(path[1])), `${name}: job is not allowed the private inventory`);
  }
}

test("private operator inventory is referenced only by explicitly trusted jobs", () => {
  const seen = new Set();
  for (const name of workflowFiles) {
    const document = workflow(name);
    assertTrustedJobs(name, document);
    for (const path of secretReferences(document)) {
      assert.equal(path[0], "jobs", `${name}: private inventory reference must be inside a job`);
      const job = String(path[1]);
      assert.ok(trustedJobs.get(name)?.has(job), `${name}:${job} is not allowed the private inventory`);
      seen.add(`${name}:${job}`);
    }
  }
  for (const path of filesUnder(resolve(ROOT, ".github")).filter((entry) => !entry.startsWith(`${WORKFLOWS}/`))) {
    assert.doesNotMatch(readFileSync(path, "utf8"), INVENTORY_LOOKUP, `${path}: private inventory reference outside workflows`);
    assert.doesNotMatch(readFileSync(path, "utf8"), COMPUTED_SECRET_LOOKUP, `${path}: computed secrets indices are forbidden`);
  }
  assert.deepEqual(seen, new Set([...trustedJobs].flatMap(([name, jobs]) => [...jobs].map((job) => `${name}:${job}`))));
});

const rehearsalReaders = {
  provision: ["Create Neon COW branch off the clean rehearsal baseline", "Initialize rehearsal child from the trusted commit", "Publish rehearsal database_url"],
  cleanup: ["Delete Neon rehearsal branch"],
};
const expectedSteps = {
  "neon-preview-cleanup.yml": { cleanup: ["Delete Neon branches with no open PR"] },
  "neon-rehearsal-baseline-sync.yml": { "sync-baseline": ["Resolve schema-rehearsal-baseline and migrate deploy"] },
  "neon-rehearsal-cow.yml": rehearsalReaders,
  "neon-rehearsal-cow-v3.yml": rehearsalReaders,
  "production-migrate.yml": {
    "apply-production-migrations": [
      "Assert install choice list matches the trusted map", "Resolve the install's controlled apply branch",
      "Assert pinned migrations are a trusted prefix", "Stage pinned migration.sql over the trusted lock file",
      "Prepare ephemeral production rehearsal", "Apply production migrations",
    ],
    "cleanup-ephemeral-rehearsal": ["Stage keyless admission provenance", "Cleanup ephemeral production rehearsal"],
  },
};

function assertReaderScope(name, document) {
  const jobs = expectedSteps[name];
  for (const path of secretReferences(document)) {
    const [root, job, steps, index, env, key] = path;
    assert.ok(path.length === 6 && root === "jobs" && steps === "steps" && env === "env" && key === INVENTORY_ENV && jobs?.[job]?.includes(document.jobs[job].steps[index]?.name), `${name}: inventory must be at an approved reader-step path`);
  }
  assert.equal(document.env?.[INVENTORY_ENV], undefined, `${name}: workflow-wide inventory is forbidden`);
  for (const [jobName, stepNames] of Object.entries(jobs)) {
    const job = document.jobs[jobName];
    assert.equal(job.env?.[INVENTORY_ENV], undefined, `${name}:${jobName}: job-wide inventory is forbidden`);
    assert.deepEqual(
      job.steps.filter((step) => secretReferences(step.env?.[INVENTORY_ENV]).length === 1).map((step) => step.name),
      stepNames,
      `${name}:${jobName}: inventory must be limited to the named reader steps`,
    );
    for (const stepName of stepNames) {
      assert.deepEqual(secretReferences(stepByName(job, stepName).env?.[INVENTORY_ENV]), [[]], `${name}:${jobName}:${stepName}`);
    }
  }
}
test("trusted readers receive the private inventory at step scope", () => {
  for (const name of Object.keys(expectedSteps)) assertReaderScope(name, workflow(name));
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


test("inventory lookup mutations reject bracket references and aliases outside reader paths", async (t) => {
  const name = "neon-preview-cleanup.yml";
  for (const expression of [PRIVATE_INVENTORY, "${{ secrets['CONFERENCEOS_DATABASE_IDENTIFIERS'] }}", "${{ secrets.conferenceos_database_identifiers }}", "${{ secrets['conferenceos_database_identifiers'] }}", "${{ SeCrEtS.ConferenceOS_Database_Identifiers }}"]) {
    await t.test(expression, async (t) => {
      assert.deepEqual(secretReferences(expression), [[]]);
      const trusted = workflow(name);
      trusted.jobs.cleanup.steps[0].env[INVENTORY_ENV] = expression;
      assert.doesNotThrow(() => { assertTrustedJobs(name, trusted); assertReaderScope(name, trusted); });
      for (const scope of ["unknown-job", "workflow", "job", "step"]) {
        await t.test(scope, () => {
          const doc = workflow(name);
          const env = { EXTRA_INVENTORY: expression };
          if (scope === "unknown-job") doc.jobs.untrusted = { env };
          if (scope === "workflow") doc.env = { ...doc.env, ...env };
          if (scope === "job") doc.jobs.cleanup.env = env;
          if (scope === "step") doc.jobs.cleanup.steps.push({ name: "Unapproved reader", env });
          assert.throws(() => { assertTrustedJobs(name, doc); assertReaderScope(name, doc); }, undefined, scope);
        });
      }
    });
  }
  for (const expression of ["${{ secrets.CONFERENCEOS_DATABASE_IDENTIFIERS_EXTRA }}", "${{ secrets['OTHER_CONFERENCEOS_DATABASE_IDENTIFIERS'] }}", "${{ othersecrets.CONFERENCEOS_DATABASE_IDENTIFIERS }}"]) assert.deepEqual(secretReferences(expression), []);
});

test("inventory event mutations reject PR code and arbitrary manual refs", async (t) => {
  const name = "neon-preview-cleanup.yml";
  const trusted = workflow(name);
  trusted.on = { pull_request_target: { types: ["closed"], branches: ["main"] }, schedule: [{ cron: "31 */6 * * *" }], workflow_dispatch: {} };
  trusted.jobs.cleanup.if = "github.ref == 'refs/heads/main'";
  assert.doesNotThrow(() => assertTrustedJobs(name, trusted));
  for (const on of ["pull_request", ["pull_request"], { ...trusted.on, pull_request: { types: ["closed"] } }]) {
    await t.test(JSON.stringify(on), () => assert.throws(() => assertTrustedJobs(name, { ...trusted, on }), /pull_request/, "allowlisted reader must reject PR workflow code"));
  }
  for (const condition of [undefined, "true", "github.event_name == 'workflow_dispatch'", "github.ref != 'refs/heads/main'"]) {
    const doc = structuredClone(trusted);
    doc.jobs.cleanup.if = condition;
    await t.test(String(condition), () => assert.throws(() => assertTrustedJobs(name, doc), /main/, "manual runs must refuse non-main refs"));
  }
});

test("computed secrets indices fail closed even in trusted inventory readers", async (t) => {
  for (const key of ["format('CONFERENCEOS_DATABASE_IDENTIFIERS')", "format('{0}', 'conferenceos_database_identifiers')", "env.INVENTORY_KEY", '"CONFERENCEOS_DATABASE_IDENTIFIERS"']) {
    for (const name of workflowFiles) {
      const doc = workflow(name);
      for (const id of Object.keys(doc.jobs)) {
        const mutated = structuredClone(doc);
        mutated.jobs[id].env = { EXTRA_INVENTORY: `\${{ secrets[${key}] }}` };
        await t.test(`${name}:${id}:${key}`, () => assert.throws(() => assertTrustedJobs(name, mutated), /computed secrets/));
      }
    }
  }
});

test("preview sweep attempts later projects after first-project list or count failures", async (t) => {
  const run = workflow("neon-preview-cleanup.yml").jobs.cleanup.steps[0].run;
  for (const failure of [0, 1, 2]) {
    await t.test(`failure ${failure}`, () => {
      mkdirSync(resolve(ROOT, "tmp"), { recursive: true });
      const dir = mkdtempSync(resolve(ROOT, "tmp/preview-contract-"));
      try {
        const result = spawnSync("bash", ["-c", `
          gh() { :; }
          curl() {
            local url="\${!#}" project="second"
            [[ "$url" != *project-alpha/branches ]] || project=first
            local count=0
            [[ ! -f "$RUNNER_TEMP/$project" ]] || read -r count < "$RUNNER_TEMP/$project"
            count=$((count + 1)); echo "$count" > "$RUNNER_TEMP/$project"
            if [[ "$project" = first && "$count" = "$FAILURE" ]]; then echo 'private-response' >&2; return 22; fi
            echo '{"branches":[]}'
          }
          ${run.replaceAll("/tmp/", `${dir}/`)}
        `], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: `${dir}/summary`, NEON_API_KEY: "fixture", REPO: "fixture", PROTECTED_BRANCHES: "main", MAX_AGE_DAYS: "7", FAILURE: String(failure), [INVENTORY_ENV]: JSON.stringify({ canonicalPreviewProject: "project-alpha", pinnedProject: "project-beta" }) } });
        assert.ok(existsSync(`${dir}/second`), "second project must be attempted");
        assert.equal(readFileSync(`${dir}/second`, "utf8"), "2\n", "second project must list and count");
        assert.equal(result.status, failure ? 1 : 0, result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr + readFileSync(`${dir}/summary`, "utf8"), /project-alpha|project-beta|private-response/);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
});
