/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

/**
 * Focused node:test proofs for the production rehearsal guard behaviours
 * that #405 changes: ready readback, expiry mismatch, an unknown child id
 * after a lost create, and a non-zero cleanup exit when that result is
 * unresolved. Fixture ids are oracles. No live Neon, SQL, or network.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

import { readInstallMap } from "./rehearsal-test-fixtures.mjs";
import {
  childExpiryTimestamp,
  cleanupAdmissions,
  createAttestedChild,
  ownedChildName,
  prepareAdmission,
  resolveDownloadDir,
  resolveReceiptDir,
  runCleanupCli,
  runEphemeralLifecycle,
} from "./production-rehearsal-guard.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw new Error("real fetch called");
};

const installMap = readInstallMap(import.meta.url);
const ataProduction = installMap.installs["conference-os-ata"].neon.production;
const PROJECT_ID = ataProduction.projectId;
const FINGERPRINT = ataProduction.endpointFingerprint;
const PARENT_ID = "br-z-parent";
const SIBLING_ID = "br-a-other";
const SIBLING_ENDPOINT = "ep-a-sibling-0001";
const CHILD_ID = "br-child-owned01";
const CHILD_ENDPOINT = "ep-child-owned0001";
const CHILD_HOST = `${CHILD_ENDPOINT}.us-east-2.aws.neon.tech`;
const RUN_ID = "4242";
const ATTEMPT = "3";
const ARTIFACT_ID = "1001";
const NOW = 1_700_000_000_000;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CLEANUP_UNRESOLVED = "cleanup admission is unresolved";

const SCRIPT = fileURLToPath(new URL("./production-rehearsal-guard.mjs", import.meta.url));
// Synthetic committed topology; no lane or private git objects enter this suite.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgSign",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const SOURCE_ROOT = mkdtempSync(join(tmpdir(), "core-source-"));
mkdirSync(join(SOURCE_ROOT, "config"));
writeFileSync(join(SOURCE_ROOT, "config/install-database-map.json"), JSON.stringify(installMap));
for (const args of [["init", "-q"], ["add", "config"], ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "commit", "-q", "-s", "-m", "fixture"]]) {
  execFileSync("git", args, { cwd: SOURCE_ROOT, stdio: "pipe", env: gitEnv });
}


function git(cwd, args) {
  execFileSync("git", args, { cwd, stdio: "pipe", env: gitEnv });
}

function sourceGitObjectsDir(cwd = SOURCE_ROOT) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  }).trim();
  const commonDir = isAbsolute(common) ? common : join(cwd, common);
  return join(commonDir, "objects");
}

function makeRepo(revision) {
  const dir = mkdtempSync(join(tmpdir(), "guard-core-git-"));
  git(dir, ["init", "-q"]);
  mkdirSync(join(dir, ".git", "objects", "info"), { recursive: true });
  writeFileSync(join(dir, ".git", "objects", "info", "alternates"), `${sourceGitObjectsDir()}\n`);
  git(dir, ["sparse-checkout", "init", "--cone"]);
  git(dir, ["sparse-checkout", "set", "config"]);
  git(dir, ["checkout", "--detach", revision]);
  const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  return { dir, head };
}

const sourceHead = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
  cwd: SOURCE_ROOT,
  encoding: "utf8",
}).trim();
const repo = makeRepo(sourceHead);
const temps = [repo.dir, SOURCE_ROOT];

test.after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  globalThis.fetch = realFetch;
});

function baseContext(overrides = {}) {
  return {
    ephemeralMode: "true",
    eventName: "workflow_dispatch",
    repository: "The-AIE/conference-os",
    workflowRef: "The-AIE/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
    ref: "refs/heads/main",
    sha: repo.head,
    job: "apply-production-migrations",
    runId: RUN_ID,
    runAttempt: ATTEMPT,
    install: "conference-os-ata",
    rehearsalTarget: "",
    databaseUrl: "",
    checkoutDir: repo.dir,
    ...overrides,
  };
}

function hostFor(id) {
  return `${id}.us-east-2.aws.neon.tech`;
}

function branchPage() {
  return {
    branches: [
      { id: SIBLING_ID, project_id: PROJECT_ID, name: "docs", default: false, protected: false },
      { id: PARENT_ID, project_id: PROJECT_ID, name: "main", default: true, protected: true },
    ],
    pagination: { next: null },
  };
}

function endpointRow(id, branchId, type) {
  return {
    id,
    host: hostFor(id),
    project_id: PROJECT_ID,
    branch_id: branchId,
    type,
  };
}

function endpointPage(branchId, extra = []) {
  const rows = [];
  if (branchId === PARENT_ID) rows.push(endpointRow(FINGERPRINT, branchId, "read_write"));
  if (branchId === SIBLING_ID) rows.push(endpointRow(SIBLING_ENDPOINT, branchId, "read_only"));
  rows.push(...extra);
  return { endpoints: rows };
}

/**
 * @param {{
 *   onCreate?: (spec: { projectId: string, name: string, parentId: string, expiresAt: string }, ctx: { pushBranch: Function }) => { status: number, body: unknown },
 *   onGet?: (id: string, branches: Array<Record<string, unknown>>) => { status: number, body: unknown },
 * }} [hooks]
 */
function stateClient(hooks = {}) {
  const branches = branchPage().branches.map((row) => ({ ...row }));
  /** @type {Record<string, Array<Record<string, unknown>>>} */
  const endpoints = {
    [PARENT_ID]: endpointPage(PARENT_ID).endpoints,
    [SIBLING_ID]: endpointPage(SIBLING_ID).endpoints,
  };
  const calls = [];
  function pushBranch(row, endpoint) {
    branches.push(row);
    endpoints[row.id] = [endpoint];
  }
  return {
    calls,
    pushBranch,
    async listBranches() {
      calls.push({ method: "listBranches" });
      return { status: 200, body: { branches: branches.map((row) => ({ ...row })), pagination: { next: null } } };
    },
    async listEndpoints(branchId) {
      calls.push({ method: "listEndpoints", branchId });
      return { status: 200, body: { endpoints: (endpoints[branchId] ?? []).map((row) => ({ ...row })) } };
    },
    async createBranch(spec) {
      calls.push({ method: "createBranch", spec });
      if (hooks.onCreate) return hooks.onCreate(spec, { pushBranch });
      pushBranch(
        {
          id: CHILD_ID,
          project_id: spec.projectId,
          name: spec.name,
          parent_id: spec.parentId,
          default: false,
          protected: false,
          expires_at: spec.expiresAt,
          current_state: "ready",
        },
        endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write"),
      );
      return {
        status: 201,
        body: {
          branch: {
            id: CHILD_ID,
            project_id: spec.projectId,
            name: spec.name,
            parent_id: spec.parentId,
            default: false,
            protected: false,
            expires_at: spec.expiresAt,
            current_state: "init",
          },
        },
      };
    },
    async getBranch(id) {
      calls.push({ method: "getBranch", id });
      if (hooks.onGet) return hooks.onGet(id, branches);
      const row = branches.find((item) => item.id === id);
      if (!row) return { status: 404, body: {} };
      return {
        status: 200,
        body: {
          branch: {
            id: row.id,
            project_id: row.project_id,
            name: row.name,
            parent_id: row.parent_id ?? PARENT_ID,
            default: row.default,
            protected: row.protected,
            current_state: typeof row.current_state === "string" ? row.current_state : "ready",
            ...(typeof row.expires_at === "string" ? { expires_at: row.expires_at } : {}),
          },
        },
      };
    },
    async deleteBranch(id) {
      calls.push({ method: "deleteBranch", id });
      const index = branches.findIndex((item) => item.id === id);
      if (index >= 0) {
        branches.splice(index, 1);
        delete endpoints[id];
      }
      return { status: 200, body: {} };
    },
  };
}

function createdBranch(spec, expiresAt = spec.expiresAt, currentState = "init") {
  return {
    status: 201,
    body: {
      branch: {
        id: CHILD_ID,
        project_id: spec.projectId,
        name: spec.name,
        parent_id: spec.parentId,
        default: false,
        protected: false,
        expires_at: expiresAt,
        current_state: currentState,
      },
    },
  };
}

async function prepareFixture(attempt = ATTEMPT) {
  const runnerTemp = mkdtempSync(join(tmpdir(), "guard-core-runner-"));
  temps.push(runnerTemp);
  const admissionPath = join(runnerTemp, "production-rehearsal", `admission-${attempt}.json`);
  const context = baseContext({ runAttempt: attempt });
  const prepared = await prepareAdmission({
    context,
    client: stateClient(),
    admissionPath,
  });
  return {
    context,
    attempt,
    runnerTemp,
    bytes: readFileSync(admissionPath, "utf8"),
    sha256: prepared.sha256,
    childName: ownedChildName(RUN_ID, attempt),
  };
}

function stageDownload(fixture, childId = undefined) {
  const dir = resolveDownloadDir(fixture.runnerTemp);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `admission-${fixture.attempt}.json`), fixture.bytes);
  /** @type {Record<string, string>} */
  const sidecar = { sha256: fixture.sha256, artifactId: ARTIFACT_ID };
  if (typeof childId === "string") sidecar.childId = childId;
  writeFileSync(join(dir, `admission-${fixture.attempt}.artifact.json`), `${JSON.stringify(sidecar)}\n`);
}

function absenceFetch() {
  return async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/endpoints")) {
      const branchId = path.split("/").at(-2);
      return new Response(JSON.stringify(endpointPage(branchId)), { status: 200 });
    }
    if (path.endsWith("/branches")) {
      return new Response(JSON.stringify(branchPage()), { status: 200 });
    }
    if (/\/branches\/br-[a-z0-9-]+$/.test(path)) {
      return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    }
    return new Response(JSON.stringify({ message: "unexpected" }), { status: 500 });
  };
}

function cleanupEnv(fixture) {
  return {
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    PRODUCTION_MIGRATE_EPHEMERAL_REHEARSAL: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REPOSITORY: "The-AIE/conference-os",
    GITHUB_WORKFLOW_REF: "The-AIE/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: repo.head,
    GITHUB_JOB: "cleanup-ephemeral-rehearsal",
    GITHUB_RUN_ID: RUN_ID,
    GITHUB_RUN_ATTEMPT: fixture.attempt,
    PRODUCTION_MIGRATE_INSTALL: "conference-os-ata",
    PRODUCTION_MIGRATE_REHEARSAL_TARGET: "",
    RUNNER_TEMP: fixture.runnerTemp,
    NEON_API_KEY: "fixture-token",
  };
}

function neonFetch() {
  return async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/endpoints")) {
      const branchId = path.split("/").at(-2);
      return new Response(JSON.stringify(endpointPage(branchId)), { status: 200 });
    }
    if (path.endsWith("/branches")) {
      return new Response(JSON.stringify(branchPage()), { status: 200 });
    }
    return new Response(JSON.stringify({ message: "unexpected" }), { status: 500 });
  };
}

function assertUnresolved(row, childName) {
  assert.equal(row.outcome, "unresolved");
  assert.equal(row.outcome === "already-absent", false);
  assert.equal(row.childId ?? null, null);
  assert.equal(row.childName, childName);
  assert.match(row.recordedAt, ISO_MS);
  const recorded = Date.parse(row.recordedAt);
  assert.equal(Number.isNaN(recorded), false);
  assert.equal(Math.abs(Date.now() - recorded) < 60_000, true);
}

test("ready readback refuses init and a non-200, and uses getBranchReady when present", async () => {
  const fixture = await prepareFixture();
  const requested = childExpiryTimestamp(NOW);
  const initClient = stateClient({
    onCreate(spec, ctx) {
      ctx.pushBranch(
        {
          id: CHILD_ID,
          project_id: spec.projectId,
          name: spec.name,
          parent_id: spec.parentId,
          default: false,
          protected: false,
          expires_at: spec.expiresAt,
          current_state: "init",
        },
        endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write"),
      );
      return createdBranch(spec);
    },
    onGet() {
      return {
        status: 200,
        body: {
          branch: {
            id: CHILD_ID,
            project_id: PROJECT_ID,
            name: fixture.childName,
            parent_id: PARENT_ID,
            default: false,
            protected: false,
            expires_at: requested,
            current_state: "init",
          },
        },
      };
    },
  });
  await assert.rejects(
    () => createAttestedChild({
      context: fixture.context,
      client: initClient,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
    }),
    (err) => err instanceof Error && err.message === "child readback is not ready" && err.childId === CHILD_ID,
  );

  const missing = stateClient({
    onCreate(spec) {
      return createdBranch(spec);
    },
    onGet() {
      return { status: 404, body: {} };
    },
  });
  await assert.rejects(
    () => createAttestedChild({
      context: fixture.context,
      client: missing,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
    }),
    (err) => err instanceof Error && err.message === "child readback status refused" && err.childId == null,
  );

  const polled = stateClient({
    onCreate(spec, ctx) {
      ctx.pushBranch(
        {
          id: CHILD_ID,
          project_id: spec.projectId,
          name: spec.name,
          parent_id: spec.parentId,
          default: false,
          protected: false,
          expires_at: spec.expiresAt,
          current_state: "init",
        },
        endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write"),
      );
      return createdBranch(spec);
    },
  });
  let readyCalls = 0;
  polled.getBranch = async () => {
    throw new Error("plain getBranch was used for the ready readback");
  };
  polled.getBranchReady = async () => {
    readyCalls += 1;
    return {
      status: 200,
      body: {
        branch: {
          id: CHILD_ID,
          project_id: PROJECT_ID,
          name: fixture.childName,
          parent_id: PARENT_ID,
          default: false,
          protected: false,
          expires_at: requested,
          current_state: "ready",
        },
      },
    };
  };
  const created = await createAttestedChild({
    context: fixture.context,
    client: polled,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
  });
  assert.equal(readyCalls, 1);
  assert.equal(created.child.id, CHILD_ID);
  assert.equal(created.expiresAt, requested);
  assert.equal(created.endpoint.host, CHILD_HOST);
});

test("provider expiry mismatch refuses the create body and the fresh readback", async () => {
  const fixture = await prepareFixture();
  const requested = childExpiryTimestamp(NOW);
  const wrongCreate = stateClient({
    onCreate(spec, ctx) {
      ctx.pushBranch(
        {
          id: CHILD_ID,
          project_id: spec.projectId,
          name: spec.name,
          parent_id: spec.parentId,
          default: false,
          protected: false,
          expires_at: "2099-01-01T00:00:00Z",
          current_state: "ready",
        },
        endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write"),
      );
      return createdBranch(spec, "2099-01-01T00:00:00Z");
    },
  });
  await assert.rejects(
    () => createAttestedChild({
      context: fixture.context,
      client: wrongCreate,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
    }),
    (err) => err instanceof Error && err.message === "create expiry does not match the request" && err.childId === CHILD_ID,
  );

  const wrongReadback = stateClient({
    onCreate(spec, ctx) {
      ctx.pushBranch(
        {
          id: CHILD_ID,
          project_id: spec.projectId,
          name: spec.name,
          parent_id: spec.parentId,
          default: false,
          protected: false,
          expires_at: "2099-01-01T00:00:00Z",
          current_state: "ready",
        },
        endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write"),
      );
      return createdBranch(spec, requested);
    },
    onGet() {
      return {
        status: 200,
        body: {
          branch: {
            id: CHILD_ID,
            project_id: PROJECT_ID,
            name: fixture.childName,
            parent_id: PARENT_ID,
            default: false,
            protected: false,
            expires_at: "2099-01-01T00:00:00Z",
            current_state: "ready",
          },
        },
      };
    },
  });
  await assert.rejects(
    () => createAttestedChild({
      context: fixture.context,
      client: wrongReadback,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
    }),
    (err) => err instanceof Error && err.message === "readback expiry does not match the request" && err.childId === CHILD_ID,
  );
  assert.equal(requested !== "2099-01-01T00:00:00Z", true);
});

test("unknown child id after a lost create records unresolved with the admitted name and time", async () => {
  const fixture = await prepareFixture();
  const client = stateClient({
    onCreate() {
      throw new Error("API request failed");
    },
  });
  await assert.rejects(
    () => runEphemeralLifecycle({
      context: fixture.context,
      client,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
      runnerTemp: fixture.runnerTemp,
      resolveChildUri() {
        return `postgresql://neondb_owner:secret@${CHILD_HOST}/neondb`;
      },
      apply() {
        throw new Error("apply must not run");
      },
    }),
    /create response lost and child is absent/,
  );
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(client.calls.some((call) => call.method === "getBranch"), false);
  const absence = JSON.parse(readFileSync(join(resolveReceiptDir(fixture.runnerTemp), `inner-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(absence.phase, "INNER_ABSENCE");
  assertUnresolved(absence, fixture.childName);

  const outer = await prepareFixture();
  const outerClient = stateClient();
  const cleaned = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: outerClient,
    runnerTemp: outer.runnerTemp,
    admissions: [{ bytes: outer.bytes, sha256: outer.sha256, artifactId: ARTIFACT_ID }],
  });
  assertUnresolved(cleaned.results[0], outer.childName);
  assert.equal(cleaned.results[0].phase, "OUTER_ABSENCE");
  assert.equal(cleaned.results[0].deleteStatus, null);
  assert.equal(cleaned.results[0].readbackStatus, null);
  assert.equal(outerClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(outerClient.calls.some((call) => call.method === "getBranch"), false);
  const receipt = JSON.parse(readFileSync(join(resolveReceiptDir(outer.runnerTemp), `outer-absence-${ATTEMPT}.json`), "utf8"));
  assertUnresolved(receipt, outer.childName);
  assert.equal(receipt.recordedAt, cleaned.results[0].recordedAt);

  const known = await prepareFixture();
  const knownClient = stateClient();
  const knownResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: knownClient,
    runnerTemp: known.runnerTemp,
    admissions: [{
      bytes: known.bytes,
      sha256: known.sha256,
      artifactId: ARTIFACT_ID,
      createdReceipt: { childId: CHILD_ID },
    }],
  });
  assert.equal(knownResult.results[0].outcome, "already-absent");
  assert.equal(knownResult.results[0].childId, CHILD_ID);
  assert.equal(knownResult.results[0].readbackStatus, 404);
  assert.equal(Object.hasOwn(knownResult.results[0], "recordedAt"), false);
});

test("unresolved cleanup exits non-zero from runCleanupCli and the module entry point", async () => {
  const fixture = await prepareFixture();
  stageDownload(fixture);
  await assert.rejects(
    () => runCleanupCli(cleanupEnv(fixture), { fetchImpl: neonFetch(), checkoutDir: repo.dir }),
    (err) => err instanceof Error && err.message === CLEANUP_UNRESOLVED,
  );
  const receiptPath = join(resolveReceiptDir(fixture.runnerTemp), `outer-absence-${ATTEMPT}.json`);
  assert.equal(existsSync(receiptPath), true);
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  assertUnresolved(receipt, fixture.childName);
  assert.equal(readFileSync(receiptPath, "utf8").includes("fixture-token"), false);

  const spawned = await prepareFixture();
  stageDownload(spawned);
  const preload = join(spawned.runnerTemp, "fetch-preload.mjs");
  writeFileSync(preload, `
const pages = ${JSON.stringify({ branches: branchPage(), endpoints: { [PARENT_ID]: endpointPage(PARENT_ID), [SIBLING_ID]: endpointPage(SIBLING_ID) } })};
globalThis.fetch = async (url) => {
  const path = new URL(url).pathname;
  if (path.endsWith("/endpoints")) {
    const branchId = path.split("/").at(-2);
    return new Response(JSON.stringify(pages.endpoints[branchId] ?? { endpoints: [] }), { status: 200 });
  }
  if (path.endsWith("/branches")) {
    return new Response(JSON.stringify(pages.branches), { status: 200 });
  }
  return new Response(JSON.stringify({ message: "unexpected" }), { status: 500 });
};
`);
  const child = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, SCRIPT, "cleanup"], {
    cwd: repo.dir,
    env: cleanupEnv(spawned),
    encoding: "utf8",
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr ?? "", new RegExp(CLEANUP_UNRESOLVED));
  const spawnedReceipt = JSON.parse(readFileSync(join(resolveReceiptDir(spawned.runnerTemp), `outer-absence-${ATTEMPT}.json`), "utf8"));
  assertUnresolved(spawnedReceipt, spawned.childName);
});

test("a staged child id is already-absent and a missing id stays unresolved", async () => {
  const known = await prepareFixture();
  stageDownload(known, CHILD_ID);
  const knownResult = await runCleanupCli(cleanupEnv(known), {
    fetchImpl: absenceFetch(),
    checkoutDir: repo.dir,
  });
  assert.equal(knownResult.results[0].outcome, "already-absent");
  assert.equal(knownResult.results[0].childId, CHILD_ID);
  assert.equal(knownResult.results[0].readbackStatus, 404);
  assert.equal(knownResult.results[0].outcome === "unresolved", false);
  const knownReceipt = JSON.parse(readFileSync(join(resolveReceiptDir(known.runnerTemp), `outer-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(knownReceipt.outcome, "already-absent");
  assert.equal(knownReceipt.childId, CHILD_ID);

  const unknown = await prepareFixture();
  stageDownload(unknown);
  await assert.rejects(
    () => runCleanupCli(cleanupEnv(unknown), { fetchImpl: absenceFetch(), checkoutDir: repo.dir }),
    (err) => err instanceof Error && err.message === CLEANUP_UNRESOLVED,
  );
});

test("a child endpoint that appears after absence proof blocks the outer receipt", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const baseList = client.listEndpoints.bind(client);
  let childLists = 0;
  client.listEndpoints = async (branchId) => {
    if (branchId === CHILD_ID) {
      childLists += 1;
      if (childLists > 1) {
        return {
          status: 200,
          body: {
            endpoints: [endpointRow(CHILD_ENDPOINT, CHILD_ID, "read_write")],
          },
        };
      }
    }
    return baseList(branchId);
  };
  await assert.rejects(
    () => cleanupAdmissions({
      context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
      client,
      runnerTemp: fixture.runnerTemp,
      admissions: [{
        bytes: fixture.bytes,
        sha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        createdReceipt: { childId: CHILD_ID },
      }],
    }),
    /owned child remains unresolved/,
  );
  assert.equal(childLists >= 2, true);
  const receiptPath = join(resolveReceiptDir(fixture.runnerTemp), `outer-absence-${ATTEMPT}.json`);
  assert.equal(existsSync(receiptPath), false);
});

test("fixture initialization ignores inherited commit signing configuration", () => {
  for (const file of ["production-rehearsal-guard.core.test.mjs", "production-rehearsal-guard.test.mjs"]) {
    const child = spawnSync(process.execPath, ["--test", "--test-name-pattern=^initialization-only-no-tests$", fileURLToPath(new URL(file, import.meta.url))], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "commit.gpgSign", GIT_CONFIG_VALUE_0: "true",
        GIT_CONFIG_KEY_1: "gpg.program", GIT_CONFIG_VALUE_1: "/bin/false" }, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr + child.stdout);
  }
});
