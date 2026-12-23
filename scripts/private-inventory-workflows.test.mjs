/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { load } from "js-yaml";
import { inventoryReferences as secretReferences } from "./lib/workflow-expressions.mjs";
const ROOT = resolve(new URL("..", import.meta.url).pathname);
const WORKFLOWS = resolve(ROOT, ".github", "workflows");
const PRIVATE_INVENTORY = "${{ secrets.CONFERENCEOS_DATABASE_IDENTIFIERS }}";
const INVENTORY_ENV = "CONFERENCEOS_DATABASE_IDENTIFIERS";
const COMPLETE_PIN = "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-complete.yml@bd92e3231e94c6f738930e532053c948272fa66d";
const CALLER = "neon-schema-rehearsal.yml";
const CALLER_JOBS = ["neon-schema-rehearsal", "neon-cow-delete"];
const REHEARSAL_IF = "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]'";
const DELETE_IF = `always() && ${REHEARSAL_IF} && needs.detect-prisma-paths.result == 'success' && needs.neon-schema-rehearsal.result != 'skipped'`;
function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}
const workflowFiles = readdirSync(WORKFLOWS)
  .filter((entry) => entry.endsWith(".yml") || entry.endsWith(".yaml"));
const trustedJobs = new Map([
  [CALLER, new Set(CALLER_JOBS)],
  ["neon-preview-cleanup.yml", new Set(["cleanup"])],
  ["neon-rehearsal-baseline-sync.yml", new Set(["sync-baseline"])],
  ["neon-rehearsal-cow.yml", new Set(["provision", "cleanup"])],
  ["neon-rehearsal-cow-v3.yml", new Set(["provision", "cleanup"])],
  ["neon-rehearsal-cow-complete.yml", new Set(["provision", "cleanup"])],
  ["production-migrate.yml", new Set(["apply-production-migrations", "cleanup-ephemeral-rehearsal"])],
]);
function workflow(name) {
  return load(readFileSync(resolve(WORKFLOWS, name), "utf8"));
}

function stepByName(job, name) {
  const step = job.steps?.find((entry) => entry?.name === name);
  assert.ok(step, `missing step ${name}`);
  return step;
}
function assertTrustedJobs(name, document) {
  if (name === CALLER) assertCallerInventory(document);
  for (const path of secretReferences(document)) {
    const events = typeof document.on === "string" ? [document.on] : Array.isArray(document.on) ? document.on : Object.keys(document.on ?? {});
    assert.ok(!events.includes("pull_request"), `${name}: pull_request workflow code cannot receive private inventory`);
    if (name === "neon-preview-cleanup.yml") {
      assert.equal(document.jobs.cleanup.if, "github.ref == 'refs/heads/main'", "cleanup must refuse every ref except main");
      assert.deepEqual(document.on.pull_request_target, { types: ["closed"] });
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
    assert.deepEqual(secretReferences(readFileSync(path, "utf8")), [], `${path}: private inventory reference outside workflows`);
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
  "neon-rehearsal-cow-complete.yml": {
    provision: ["Create Neon COW branch off the clean rehearsal baseline", "Initialize rehearsal child from the trusted commit"],
    cleanup: ["Delete Neon rehearsal branch"],
  },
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
test("complete callee inventory admits only the exact file and three authenticated reader steps", () => {
  const name = "neon-rehearsal-cow-complete.yml", original = workflow(name);
  assertTrustedJobs(name, original);
  assertReaderScope(name, original);
  for (const other of [name.replace(".yml", ".yaml"), `${name}.extra`, "neon-rehearsal-cow-completed.yml"]) {
    assert.throws(() => assertTrustedJobs(other, original), /not allowed/);
  }
  for (const jobId of Object.keys(original.jobs)) {
    const doc = structuredClone(original);
    doc.jobs[jobId].steps.unshift({ name: "Unapproved reader", env: { [INVENTORY_ENV]: PRIVATE_INVENTORY } });
    assert.throws(() => { assertTrustedJobs(name, doc); assertReaderScope(name, doc); });
  }
  for (const [jobId, readers] of Object.entries(expectedSteps[name])) for (const reader of readers) {
    const doc = structuredClone(original);
    delete stepByName(doc.jobs[jobId], reader).env[INVENTORY_ENV];
    assert.throws(() => assertReaderScope(name, doc));
  }
});
function assertCallerInventory(document) {
  assert.deepEqual(Object.keys(document.on), ["pull_request_target"]);
  assert.deepEqual(document.on.pull_request_target.branches, ["main", "release"]);
  assert.equal(document.jobs[CALLER_JOBS[0]].if, REHEARSAL_IF, "create must exclude forks and Dependabot");
  assert.equal(document.jobs[CALLER_JOBS[1]].if, DELETE_IF, "cleanup requires an eligible attempted rehearsal");
  assert.equal(document.jobs[CALLER_JOBS[0]].needs, "detect-prisma-paths");
  assert.deepEqual(document.jobs[CALLER_JOBS[1]].needs, ["detect-prisma-paths", "neon-schema-rehearsal"]);
  for (const id of CALLER_JOBS) {
    const job = document.jobs[id];
    assert.equal(job.uses, COMPLETE_PIN, `${id}: exact complete callee pin required`);
    assert.equal(job.secrets?.[INVENTORY_ENV], PRIVATE_INVENTORY, `${id}: private inventory must be forwarded`);
    assert.equal(job.steps, undefined, `${id}: caller must not execute steps`);
    assert.deepEqual(job.secrets, {
      NEON_API_KEY: "${{ secrets.NEON_API_KEY }}",
      NEON_PROJECT_ID: "${{ secrets.NEON_PROJECT_ID }}",
      [INVENTORY_ENV]: PRIVATE_INVENTORY,
    }, `${id}: only the three named secrets may cross the guarded boundary`);
  }
  assert.deepEqual(secretReferences(document).map(path => path.join(".")).sort(),
    CALLER_JOBS.map(id => `jobs.${id}.secrets.${INVENTORY_ENV}`).sort(),
    "private inventory must appear only at the trusted callee boundary");
}
// Interpret the caller's deliberately small expression grammar, including the
// implicit success() GitHub adds when a job has no status-check function.
function callerJobRuns(job, context) {
  const clauses = job.if.split(" && ");
  const dependencies = [job.needs].flat();
  if (!clauses.includes("always()") && dependencies.some(id => context.needs[id].result !== "success")) return false;
  const operand = text => text.startsWith("'") ? text.slice(1, -1) : text.split(".").reduce((value, key) => value[key], context);
  return clauses.every(clause => {
    if (clause === "always()") return true;
    const match = clause.match(/^(.+) (==|!=) (.+)$/);
    assert.ok(match, `unsupported caller clause: ${clause}`);
    const equal = String(operand(match[1])).toLowerCase() === String(operand(match[3])).toLowerCase();
    return match[2] === "==" ? equal : !equal;
  });
}
test("caller secret reachability excludes Dependabot and forks across dependency result matrices", () => {
  const document = workflow(CALLER);
  const results = ["success", "failure", "cancelled", "skipped"];
  for (const schema of ["true", "false", ""]) for (const sameRepo of [true, false]) {
    for (const dependabot of [true, false]) for (const detection of results) for (const rehearsal of results) {
      const context = {
        github: { repository: "fixture/repo", event: { pull_request: {
          head: { repo: { full_name: sameRepo ? "fixture/repo" : "fixture/fork" } },
          user: { login: dependabot ? "dependabot[bot]" : "fixture-contributor" },
        } } },
        needs: {
          "detect-prisma-paths": { result: detection, outputs: { schema } },
          "neon-schema-rehearsal": { result: rehearsal },
        },
      };
      const eligible = schema === "true" && sameRepo && !dependabot && detection === "success";
      const expected = [eligible, eligible && rehearsal !== "skipped"];
      for (const [index, id] of CALLER_JOBS.entries()) {
        const job = document.jobs[id];
        const reachableSecrets = callerJobRuns(job, context) ? Object.keys(job.secrets).sort() : [];
        assert.deepEqual(reachableSecrets, expected[index] ? [INVENTORY_ENV, "NEON_API_KEY", "NEON_PROJECT_ID"] : [],
          `${id}: schema=${schema}, sameRepo=${sameRepo}, dependabot=${dependabot}, detection=${detection}, rehearsal=${rehearsal}`);
      }
    }
  }
});
test("caller secret boundary rejects eligibility and dependency mutations for both operations", () => {
  const original = workflow(CALLER);
  assertCallerInventory(original);
  for (const id of CALLER_JOBS) {
    for (const clause of original.jobs[id].if.split(" && ")) {
      const doc = structuredClone(original);
      doc.jobs[id].if = doc.jobs[id].if.split(" && ").filter(value => value !== clause).join(" && ");
      assert.throws(() => assertCallerInventory(doc), undefined, `${id}: removing ${clause}`);
    }
    for (const condition of ["always()", "true", `${original.jobs[id].if} || true`]) {
      const doc = structuredClone(original);
      doc.jobs[id].if = condition;
      assert.throws(() => assertCallerInventory(doc));
    }
    for (const needs of [[], "detect-prisma-paths", "neon-schema-rehearsal"]) {
      if (needs === original.jobs[id].needs) continue;
      const doc = structuredClone(original);
      doc.jobs[id].needs = needs;
      assert.throws(() => assertCallerInventory(doc));
    }
  }
  for (const on of [{ pull_request: {} }, { workflow_dispatch: {} }, { pull_request_target: { branches: ["**"] } }]) {
    const doc = structuredClone(original);
    doc.on = on;
    assert.throws(() => assertCallerInventory(doc));
  }
});
test("reusable rehearsal boundary forwards the private inventory to the exact complete pin", () => {
  for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml", "neon-rehearsal-cow-complete.yml"]) {
    const declaration = workflow(name).on.workflow_call.secrets[INVENTORY_ENV];
    assert.equal(declaration.required, true, `${name}: reusable secret must be required`);
  }
  assertCallerInventory(workflow(CALLER));
});
test("caller inventory rejects mutable or wrong pins and omitted forwarding for either operation", () => {
  const original = workflow(CALLER);
  assertCallerInventory(original);
  for (const id of CALLER_JOBS) {
    for (const pin of ["main", "refs/heads/main", "deadbeef", "a".repeat(40)]) {
      const doc = structuredClone(original);
      doc.jobs[id].uses = COMPLETE_PIN.replace(/@.*/, `@${pin}`);
      assert.throws(() => assertCallerInventory(doc), /exact complete callee pin/);
    }
    for (const mutate of [
      job => { delete job.secrets[INVENTORY_ENV]; },
      job => { job.secrets = "inherit"; },
      job => { job.secrets[INVENTORY_ENV] = "${{ secrets.NEON_PROJECT_ID }}"; },
      job => { job.uses = COMPLETE_PIN.replace("-complete", "-v2"); },
      job => { job.uses = COMPLETE_PIN.replace("The-AIE", "other"); },
      job => { job.steps = [{ run: "true" }]; },
    ]) {
      const doc = structuredClone(original);
      mutate(doc.jobs[id]);
      assert.notDeepEqual(doc, original);
      assert.throws(() => assertCallerInventory(doc));
    }
  }
});
test("caller inventory rejects references outside the trusted callee secrets maps", () => {
  const original = workflow(CALLER);
  assertCallerInventory(original);
  for (const mutate of [
    doc => { doc.env = { [INVENTORY_ENV]: PRIVATE_INVENTORY }; },
    doc => { doc.jobs[CALLER_JOBS[0]].env = { [INVENTORY_ENV]: PRIVATE_INVENTORY }; },
    doc => { doc.jobs[CALLER_JOBS[1]].with.inventory = PRIVATE_INVENTORY; },
    doc => { doc.jobs["detect-prisma-paths"].steps.push({ env: { [INVENTORY_ENV]: PRIVATE_INVENTORY }, run: "true" }); },
    doc => { doc.on = { pull_request: {} }; },
  ]) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.notDeepEqual(doc, original);
    assert.throws(() => assertTrustedJobs(CALLER, doc));
  }
});
test("untrusted database setup and build steps use only the fictional inventory", () => {
  const fixture = resolve(ROOT, "config/database-identifiers.example.json");
  assert.ok(existsSync(fixture), "fictional inventory must exist");
  const inventory = JSON.parse(readFileSync(fixture, "utf8"));
  assert.equal(runSweep({ inventory }).status, 0, "documented inventory must be accepted by cleanup");
  for (const [name, jobName] of [["ci.yml", "build-e2e"], ["clerk-authz-matrix.yml", "clerk-authz-matrix"]]) {
    const job = workflow(name).jobs[jobName];
    assert.equal(job.env?.[INVENTORY_ENV], undefined, `${name}:${jobName}: inventory must not be job-wide`);
    const setup = job.steps.findIndex(step => step.run === "bash scripts/ci-fictional-inventory.sh");
    assert.ok(setup >= 0, "one shared setup must populate the job environment");
    for (const command of ["npm run seed", "npm run build"]) {
      const consumer = job.steps.findIndex(step => step.run?.includes(command));
      assert.ok(consumer > setup, `${name}:${command} must receive the fictional inventory`);
      assert.doesNotMatch(job.steps[consumer].run, /secrets\.CONFERENCEOS_DATABASE_IDENTIFIERS/);
    }
    const dir = mkdtempSync(resolve(ROOT, "tmp/fictional-contract-"));
    try {
      const env = { PATH: process.env.PATH, GITHUB_ENV: `${dir}/env` };
      const run = cwd => spawnSync("bash", [resolve(ROOT, "scripts/ci-fictional-inventory.sh")], { cwd, env, encoding: "utf8" });
      assert.equal(run(ROOT).status, 0);
      const programs = JSON.parse(readFileSync(resolve(ROOT, "config/examples/scholarship-programs.example.json"), "utf8"));
      programs["example-conf-2026"] = programs["example-conf-2027"];
      assert.equal(readFileSync(env.GITHUB_ENV, "utf8"), `${INVENTORY_ENV}=${JSON.stringify(inventory)}\nSCHOLARSHIP_PROGRAMS_JSON=${JSON.stringify(programs)}\n`);
      writeFileSync(env.GITHUB_ENV, "");
      assert.notEqual(run(dir).status, 0, "missing input must fail"); assert.equal(readFileSync(env.GITHUB_ENV, "utf8"), "");
    } finally { rmSync(dir, { recursive: true, force: true }); }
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
  trusted.on = { pull_request_target: { types: ["closed"] }, schedule: [{ cron: "31 */6 * * *" }], workflow_dispatch: {} };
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
function runSweep({ inventory = { canonicalPreviewProject: "project-alpha", pinnedProject: "project-beta" }, key = "fixture", failure = 0, status = 401, branches = [] } = {}) {
  mkdirSync(resolve(ROOT, "tmp"), { recursive: true });
  const dir = mkdtempSync(resolve(ROOT, "tmp/preview-contract-"));
  try {
    const result = spawnSync("bash", ["-c", `
      gh() { echo 'open'; }
      sleep() { :; }
      curl() {
        local url="\${!#}" project=second output="" method=GET
        while [ "$#" -gt 0 ]; do case "$1" in -o) output="$2"; shift;; -X) method="$2"; shift;; esac; shift; done
        [[ "$url" != *project-alpha/* ]] || project=first
        if [[ "$method" = DELETE ]]; then echo "$url" >> "$RUNNER_TEMP/deleted"; [[ -z "$output" ]] || echo '{}' > "$output"; echo 200; return; fi
        local count=0; [[ ! -f "$RUNNER_TEMP/$project" ]] || read -r count < "$RUNNER_TEMP/$project"
        count=$((count + 1)); echo "$count" > "$RUNNER_TEMP/$project"
        local body="$BRANCHES" code=200
        if [[ "$project" = first && "$count" = "$FAILURE" ]]; then body='private-response'; code="$STATUS"; fi
        if [[ -n "$output" ]]; then printf '%s' "$body" > "$output"; echo "$code"; else echo "$body"; fi
        [[ "$code" = 200 ]]
      }
      ${workflow("neon-preview-cleanup.yml").jobs.cleanup.steps[0].run.replaceAll("/tmp/", `${dir}/`)}
    `], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: `${dir}/summary`, NEON_API_KEY: key, REPO: "fixture", PROTECTED_BRANCHES: "preview/main", MAX_AGE_DAYS: "7", FAILURE: String(failure), STATUS: String(status), BRANCHES: JSON.stringify({ branches }), [INVENTORY_ENV]: typeof inventory === "string" ? inventory : JSON.stringify(inventory) } });
    const read = (name) => existsSync(`${dir}/${name}`) ? readFileSync(`${dir}/${name}`, "utf8") : "";
    const output = result.stdout + result.stderr + read("summary");
    assert.doesNotMatch(output, /project-alpha|project-beta|private-response|branch-fixture|preview\/closed/);
    return { status: result.status, output, first: read("first"), second: read("second"), deleted: read("deleted") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test("preview sweep attempts later projects after first-project list or count failures", async (t) => {
  for (const failure of [0, 1, 2]) await t.test(`failure ${failure}`, () => {
    const result = runSweep({ failure });
    assert.ok(result.second, "second project must be attempted");
    assert.equal(result.second, "2\n", "second project must list and count");
    assert.equal(result.status, failure ? 1 : 0, result.output);
  });
});
test("cleanup validates configured inventory and sweeps every available managed project", () => {
  assert.equal(runSweep({ key: "", inventory: "" }).status, 0);
  for (const inventory of ["", "{}", "null", "private-response"]) {
    const result = runSweep({ inventory }); assert.equal(result.status, 1); assert.equal(result.first + result.second, "");
    assert.match(result.output, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  }
  for (const missing of ["canonicalPreviewProject", "pinnedProject"]) {
    const inventory = { canonicalPreviewProject: "project-alpha", pinnedProject: "project-beta" }; delete inventory[missing];
    const result = runSweep({ inventory }); assert.equal(result.status, 1); assert.match(result.output, new RegExp(missing));
    assert.equal(result.first + result.second, "2\n", "available project must still be swept");
  }
  const result = runSweep({ branches: [
    { id: "branch-fixture-closed", name: "preview/closed", created_at: new Date().toISOString() },
    { id: "branch-fixture-old", name: "preview/open", created_at: "2000-01-01" },
    ...["preview/main", "not-preview", "preview/open"].map(name => ({ id: "keep", name, created_at: new Date().toISOString() })),
    { id: "keep", name: "preview/default", default: true, created_at: "2000-01-01" },
  ] });
  assert.equal(result.status, 0, result.output); assert.equal(result.deleted.trim().split("\n").length, 4); assert.doesNotMatch(result.deleted, /keep/);
});
test("cleanup reports HTTP status without disclosing response bodies or identifiers", () => {
  for (const status of [401, 429, 500]) for (const failure of [1, 2]) {
    const result = runSweep({ status, failure }); assert.equal(result.status, 1); assert.match(result.output, new RegExp(`HTTP ${status}`)); assert.equal(result.second, "2\n");
  }
});
test("close events include non-main bases while execution stays on the trusted base", () => {
  const doc = workflow("neon-preview-cleanup.yml");
  for (const base of ["main", "demo", "release", "stacked/feature"]) {
    assert.ok(!doc.on.pull_request_target.branches || doc.on.pull_request_target.branches.includes(base), `${base} closes must trigger`);
  }
  assert.equal(doc.jobs.cleanup.if, "github.ref == 'refs/heads/main'");
  assert.equal(doc.jobs.cleanup.steps.length, 1); assert.equal(doc.jobs.cleanup.steps[0].uses, undefined);
  assert.doesNotMatch(doc.jobs.cleanup.steps[0].run, /git (?:checkout|switch)|github\.event\.pull_request|github\.head_ref/);
});

test("all secret-context reads fail closed through the production scanner", async (t) => {
  const expressions = ["(secrets).CONFERENCEOS_DATABASE_IDENTIFIERS", "(secrets)['CONFERENCEOS_DATABASE_IDENTIFIERS']", "(SeCrEtS).conferenceos_database_identifiers", "toJSON(secrets)", "tojson(secrets)", "fromJSON(toJSON(secrets)).CONFERENCEOS_DATABASE_IDENTIFIERS", "fromJSON(toJSON(secrets))['CONFERENCEOS_DATABASE_IDENTIFIERS']", "toJSON(secrets.*)", "(secrets).*", "secrets.*", "secrets", "secrets[env.KEY]", 'secrets["CONFERENCEOS_DATABASE_IDENTIFIERS"]', "secrets[format('{0}', 'CONFERENCEOS_DATABASE_IDENTIFIERS')]"];
  for (const raw of expressions) for (const prefix of ["", "'secrets' == 'secrets' && ", "'}}' == '}}' && "]) for (const name of ["neon-preview-cleanup.yml", "ci.yml", "schema-migration-guard.yml"]) {
    const expression = prefix + raw;
    await t.test(`${name}: ${expression}`, () => {
      const doc = workflow(name), id = name === "ci.yml" ? "build-e2e" : Object.keys(doc.jobs)[0];
      const step = doc.jobs[id].steps[0];
      step.env = { ...step.env, [INVENTORY_ENV]: `\${{ ${expression} }}` };
      assert.throws(() => { assertTrustedJobs(name, doc); if (expectedSteps[name]) assertReaderScope(name, doc); });
    });
  }
  for (const literal of ["'secrets'", "'toJSON(secrets)'", "'secrets.CONFERENCEOS_DATABASE_IDENTIFIERS'", "'it''s secrets'"]) {
    assert.deepEqual(secretReferences(`\${{ ${literal} }}`), []);
    assert.deepEqual(secretReferences(`\${{ ${literal} == 'literal' && secrets['CONFERENCEOS_DATABASE_IDENTIFIERS'] }}`), [[]]);
  }
  for (const expression of ["secrets.CONFERENCEOS_DATABASE_IDENTIFIERS", "secrets['CONFERENCEOS_DATABASE_IDENTIFIERS']", "(secrets.CONFERENCEOS_DATABASE_IDENTIFIERS)", "((SeCrEtS['conferenceos_database_identifiers']))"]) {
    const doc = workflow("neon-preview-cleanup.yml"); doc.jobs.cleanup.steps[0].env[INVENTORY_ENV] = `\${{ ${expression} }}`;
    assert.doesNotThrow(() => { assertTrustedJobs("neon-preview-cleanup.yml", doc); assertReaderScope("neon-preview-cleanup.yml", doc); });
  }
});
test("inherited inventory cannot reach an unallowlisted reusable workflow", () => {
  for (const name of ["release.yml", "ci.yml", "neon-preview-cleanup.yml"]) {
    const doc = workflow(name); doc.jobs.forward = { uses: "./.github/workflows/untrusted.yml", secrets: "inherit" };
    assert.throws(() => assertTrustedJobs(name, doc), /inherit/);
  }
});
test("aggregate script glob never imports another discovered test suite", () => {
  for (const file of readdirSync(resolve(ROOT, "scripts")).filter(name => name.endsWith(".test.mjs"))) {
    assert.doesNotMatch(readFileSync(resolve(ROOT, "scripts", file), "utf8"), /import\s+["']\.\/(?:private-inventory-workflows|neon-rehearsal-trust)\.test\.mjs["']/, `${file}: duplicate suite runner`);
  }
});

test("fictional fixture and Vitest import from main plus the PR diff without the example", async () => {
  const { execFileSync } = await import("node:child_process"), { symlinkSync } = await import("node:fs"), join = resolve;
  const root = new URL("../", import.meta.url); const paths = ["config", "tests", "scripts", "src", "package.json",
    "tsconfig.json", "vitest.config.ts"]; const patch = execFileSync("git", ["diff", "--binary", "origin/main", "--", ...paths], { cwd: root, maxBuffer: 16 * 1024 * 1024 }); const archive = execFileSync("git", ["archive", "origin/main", ...paths], { cwd: root, maxBuffer: 64 * 1024 * 1024 }); mkdirSync(new URL("../tmp/", import.meta.url), { recursive: true }); const isolated = mkdtempSync(new URL("../tmp/fictional-inventory-", import.meta.url)); try {
    execFileSync("tar", ["-x", "-C", isolated], { input: archive }); execFileSync("git", ["init", "--quiet", isolated]); if (patch.length) execFileSync("git", ["apply"], { cwd: isolated, input: patch }); symlinkSync(new URL("../node_modules", import.meta.url), join(isolated, "node_modules"), "dir"); mkdirSync(join(isolated, "src/generated"), { recursive: true }); symlinkSync(new URL("../src/generated/prisma", import.meta.url), join(isolated, "src/generated/prisma"), "dir"); const env = { PATH: process.env.PATH, NODE_ENV: "test" }; const checkImports = () => {
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import { identifiers } from "./tests/fixtures/operator-identifiers.mjs";
        import { loadConfigFromFile } from "vite";
        assert.ok(Object.keys(identifiers).length > 0);
        for (const value of Object.values(identifiers)) assert.match(value, /example/);
        const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, "vitest.config.ts");
        assert.ok(loaded.config.test.include.includes("tests/unit/**/*.test.ts"));
        assert.deepEqual(JSON.parse(process.env.${INVENTORY_ENV}), identifiers);
      `], { cwd: isolated, env, encoding: "utf8", timeout: 30_000 }); assert.equal(child.status, 0, child.stderr);
    }; checkImports(); rmSync(join(isolated, "config/database-identifiers.example.json")); checkImports(); const focused = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2",
      "tests/unit/bootstrap-production-keys.test.ts", "tests/unit/status.test.ts",
      "tests/unit/status-route.test.ts", "tests/unit/resend.test.ts"],
    { cwd: isolated, env, encoding: "utf8", timeout: 180_000 }); assert.equal(focused.status, 0, focused.stdout + focused.stderr);
  } finally { rmSync(isolated, { recursive: true, force: true }); }
});

test("complete publisher cannot receive private operator inventory", () => {
  const name = "neon-rehearsal-cow-complete.yml", doc = workflow(name);
  const publish = stepByName(doc.jobs.provision, "Publish rehearsal database_url");
  assert.equal(publish.env[INVENTORY_ENV], undefined);
  publish.env[INVENTORY_ENV] = PRIVATE_INVENTORY;
  assert.throws(() => assertReaderScope(name, doc), /approved reader-step path/);
});
