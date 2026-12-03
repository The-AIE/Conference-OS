/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

/**
 * Mocked Stage 1 proofs for production-rehearsal-guard.mjs.
 * Fixture ids are independent oracles. No live Neon, SQL, or network.
 *
 * The Stage 1a "pending capabilities are absent" case is replaced on
 * purpose: those functions are now exported. The security cases from
 * that run stay. The checkout fixture reuses the source HEAD and does
 * not invent an author. The no-install-map fixture has no commit to
 * reuse, so it commits as stage1b@example.com inside that empty repo.
 *
 * The project id and endpoint fingerprint are read from
 * `git show HEAD:config/install-database-map.json`, the object the guard
 * seals. A dirty worktree copy of that file must not move the oracle.
 *
 * Zip fixtures call python3 because the guard's archive reader does.
 * A missing interpreter fails these cases. They do not skip: a skip
 * would leave that reader untested.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { load as loadYaml } from "js-yaml";
import { createHash } from "node:crypto";
import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

import {
  CHILD_EXPIRY_MS,
  MAX_BRANCH_LIST_PAGES,
  POLICY,
  USAGE,
  assertSealedInstallMap,
  bindSealedInstall,
  assertStrictCleanupContext,
  assertStrictProducerContext,
  bindChildUri,
  childExpiryTimestamp,
  classifyMissingAdmission,
  cleanupAdmissions,
  createAttestedChild,
  ownedChildName,
  parseEphemeralRehearsalFlag,
  prepareAdmission,
  readCheckoutHead,
  readTrustedInstallMap,
  requireSealedInstall,
  workflowRefFor,
  resolveAdmissionPath,
  runCleanupCli,
  runCli,
  runEphemeralLifecycle,
  runPrepareCli,
  stageKeylessAdmissionProvenance,
} from "./production-rehearsal-guard.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw new Error("real fetch called");
};

// Self-contained git fixture: never borrow the lane HEAD or private repository objects.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgSign",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const SOURCE_ROOT = mkdtempSync(join(tmpdir(), "rehearsal-source-"));
mkdirSync(join(SOURCE_ROOT, "config"));
const mapTemplate = readFileSync(new URL("../config/install-database-map.json", import.meta.url), "utf8");
writeFileSync(join(SOURCE_ROOT, "config/install-database-map.json"), mapTemplate);
for (const args of [["init", "-q"], ["add", "config"], ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "commit", "-q", "-s", "-m", "fixture"]]) {
  execFileSync("git", args, { cwd: SOURCE_ROOT, stdio: "pipe", env: gitEnv });
}

const installMap = resolveOperatorIdentifiers(JSON.parse(mapTemplate));
const ataProduction = installMap.installs["conference-os-ata"].neon.production;
const canonicalProduction = installMap.installs["conference-os-vercel"].neon.production;
const PROJECT_ID = ataProduction.projectId;
const PARENT_ID = "br-z-parent";
const SIBLING_ID = "br-a-other";
const PAGE2_ID = "br-m-page2";
const FINGERPRINT = ataProduction.endpointFingerprint;
const PRODUCTION_HOST = `${FINGERPRINT}.us-east-2.aws.neon.tech`;
const SIBLING_ENDPOINT = "ep-a-sibling-0001";
const PAGE2_ENDPOINT = "ep-m-page2-0001";
const CANARY_URI = "postgresql://neondb_owner:canary-password@evil.example/neondb";
const CANARY_PASSWORD = "canary-password";
const CANARY_KEY = "canary-api-key";
const OPAQUE_CURSOR = "opaque/cursor+1";
const RUN_ID = "4242";
const ATTEMPT = "3";
const FORBIDDEN = [
  "createBranch",
  "deleteBranch",
  "resetPassword",
  "connectionUri",
  "getBranch",
  "waitForResetOperations",
];

function git(cwd, args) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: gitEnv,
  });
}

/**
 * Objects live in the common git dir. A linked worktree has a `.git`
 * file, so `SOURCE_ROOT/.git/objects` is not a directory there.
 *
 * @param {string} [cwd]
 */
function sourceGitObjectsDir(cwd = SOURCE_ROOT) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  if (common === "") {
    throw new Error("git common dir is missing");
  }
  const commonDir = isAbsolute(common) ? common : join(cwd, common);
  return join(commonDir, "objects");
}

function makeRepoWithoutInstallMap() {
  const dir = trackTemp("stage1b-nomap-");
  git(dir, ["-c", "init.defaultBranch=main", "init", "-q"]);
  writeFileSync(join(dir, "README"), "no install map\n");
  git(dir, ["add", "README"]);
  git(dir, ["-c", "user.email=stage1b@example.com", "-c", "user.name=stage1b", "commit", "-q", "-m", "no install map"]);
  const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  return { dir, head };
}

function makeRepo(revision) {
  const dir = mkdtempSync(join(tmpdir(), "stage1b-git-"));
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
  env: gitEnv,
}).trim();
const repo = makeRepo(sourceHead);
const repos = [repo, { dir: SOURCE_ROOT }];

function trackTemp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  repos.push({ dir });
  return dir;
}

test.after(() => {
  for (const fixture of repos) rmSync(fixture.dir, { recursive: true, force: true });
  globalThis.fetch = realFetch;
});

function baseContext(overrides = {}) {
  return {
    ephemeralMode: "true",
    eventName: "workflow_dispatch",
    repository: "The-AIE/conference-os",
    workflowRef:
      "The-AIE/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
    ref: "refs/heads/main",
    sha: repo.head,
    job: "apply-production-migrations",
    runId: RUN_ID,
    runAttempt: ATTEMPT,
    install: "conference-os-ata",
    rehearsalTarget: "",
    databaseUrl: "",
    checkoutDir: repo.dir,
    gitVerified: true,
    attested: true,
    skipGit: true,
    ...overrides,
  };
}

function branch(overrides = {}) {
  return {
    id: PARENT_ID,
    project_id: PROJECT_ID,
    name: "main",
    default: true,
    protected: true,
    connection_uri: CANARY_URI,
    password: CANARY_PASSWORD,
    api_key: CANARY_KEY,
    ...overrides,
  };
}

function endpoint(overrides = {}) {
  return {
    id: FINGERPRINT,
    host: PRODUCTION_HOST,
    project_id: PROJECT_ID,
    branch_id: PARENT_ID,
    type: "read_write",
    connection_uri: CANARY_URI,
    password: CANARY_PASSWORD,
    api_key: CANARY_KEY,
    ...overrides,
  };
}

function hostFor(id) {
  return `${id}.us-east-2.aws.neon.tech`;
}

function recordingClient(handlers) {
  const calls = [];
  return {
    calls,
    async listBranches(cursor) {
      calls.push({ method: "listBranches", cursor: cursor ?? null });
      return handlers.listBranches(cursor, calls);
    },
    async listEndpoints(branchId) {
      calls.push({ method: "listEndpoints", branchId });
      return handlers.listEndpoints(branchId, calls);
    },
    async createBranch() {
      calls.push({ method: "createBranch" });
    },
    async deleteBranch() {
      calls.push({ method: "deleteBranch" });
    },
    async resetPassword() {
      calls.push({ method: "resetPassword" });
    },
    async connectionUri() {
      calls.push({ method: "connectionUri" });
    },
    async getBranch() {
      calls.push({ method: "getBranch" });
    },
    async waitForResetOperations() {
      calls.push({ method: "waitForResetOperations" });
    },
  };
}

function assertNoForbidden(calls) {
  for (const name of FORBIDDEN) {
    assert.equal(calls.some((call) => call.method === name), false, name);
  }
}

function assertNoCanary(text) {
  assert.equal(text.includes(CANARY_PASSWORD), false);
  assert.equal(text.includes(CANARY_KEY), false);
  assert.equal(text.includes(CANARY_URI), false);
  assert.equal(text.includes("postgresql://"), false);
  assert.equal(text.includes("connection_uri"), false);
  assert.equal(text.includes("password"), false);
  assert.equal(text.includes("api_key"), false);
}

function newAdmissionPath(attempt = ATTEMPT) {
  const runnerTemp = trackTemp("stage1b-runner-");
  return join(runnerTemp, "production-rehearsal", `admission-${attempt}.json`);
}

function successHandlers(pages = null) {
  const branchPages = pages ?? [
    {
      status: 200,
      body: {
        branches: [branch({ id: SIBLING_ID, name: "docs", default: false, protected: false })],
        pagination: { next: OPAQUE_CURSOR },
      },
    },
    {
      status: 200,
      body: {
        branches: [
          branch({ id: PARENT_ID, name: "main" }),
          branch({ id: PAGE2_ID, name: "notes", default: false, protected: false }),
        ],
        pagination: { next: "" },
      },
    },
  ];
  return {
    listBranches(_cursor, calls) {
      const seen = calls.filter((call) => call.method === "listBranches").length;
      const page = branchPages[seen - 1];
      if (!page) throw new Error("unexpected branch page");
      return page;
    },
    listEndpoints(branchId) {
      if (branchId === SIBLING_ID) {
        return {
          status: 200,
          body: {
            endpoints: [
              endpoint({
                id: SIBLING_ENDPOINT,
                host: hostFor(SIBLING_ENDPOINT),
                branch_id: SIBLING_ID,
                type: "read_only",
              }),
            ],
          },
        };
      }
      if (branchId === PARENT_ID) {
        return { status: 200, body: { endpoints: [endpoint({ branch_id: PARENT_ID })] } };
      }
      if (branchId === PAGE2_ID) {
        return {
          status: 200,
          body: {
            endpoints: [
              endpoint({
                id: PAGE2_ENDPOINT,
                host: hostFor(PAGE2_ENDPOINT),
                branch_id: PAGE2_ID,
              }),
            ],
          },
        };
      }
      throw new Error("unexpected endpoint branch");
    },
  };
}

test("sealed install comes from the trusted map and starts unbound", () => {
  const guardUrl = pathToFileURL(fileURLToPath(new URL("./production-rehearsal-guard.mjs", import.meta.url))).href;
  const child = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import { requireSealedInstall } from ${JSON.stringify(guardUrl)};
     try { requireSealedInstall(); }
     catch (err) {
       if (err instanceof Error && err.message === "sealed install target is unbound") process.exit(0);
       console.error(err);
       process.exit(1);
     }
     process.exit(2);`,
  ], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  assert.equal(POLICY.repository, "The-AIE/conference-os");
  assert.equal(POLICY.eventName, "workflow_dispatch");
  assert.equal(POLICY.ref, "refs/heads/main");
  assert.equal(POLICY.gitBranch, "main");
  assert.equal(POLICY.producerJob, "apply-production-migrations");
  assert.equal(POLICY.cleanupJob, "cleanup-ephemeral-rehearsal");
  assert.equal(POLICY.database, "neondb");
  assert.equal(POLICY.role, "neondb_owner");
  assert.equal(POLICY.expiryHours, 24);
  assert.equal(
    workflowRefFor(),
    "The-AIE/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
  );
  assert.equal(CHILD_EXPIRY_MS, 24 * 60 * 60 * 1000);
  assert.equal(MAX_BRANCH_LIST_PAGES, 50);
  assert.equal(ownedChildName(RUN_ID, ATTEMPT), "prod-rehearsal/the-aie/conference-os/4242/3");
  const sealed = bindSealedInstall(installMap, "conference-os-ata");
  assert.equal(sealed.install, "conference-os-ata");
  assert.equal(sealed.projectId, ataProduction.projectId);
  assert.equal(sealed.parentBranchName, ataProduction.branch);
  assert.equal(sealed.productionEndpointFingerprint, ataProduction.endpointFingerprint);
  assert.equal(sealed.gitBranch, POLICY.gitBranch);
  assert.notEqual(canonicalProduction.projectId, ataProduction.projectId);
  assert.notEqual(canonicalProduction.endpointFingerprint, ataProduction.endpointFingerprint);
  const canonical = assertSealedInstallMap(installMap, "conference-os-vercel");
  assert.equal(canonical.projectId, canonicalProduction.projectId);
  assert.equal(canonical.productionEndpointFingerprint, canonicalProduction.endpointFingerprint);
  assert.notEqual(canonicalProduction.projectName, "conference-os-vercel");
  assert.equal(requireSealedInstall().install, "conference-os-ata");
  assert.equal(requireSealedInstall().projectId, ataProduction.projectId);
  assert.throws(
    () => assertSealedInstallMap(installMap, "no-such-install"),
    /trusted install map does not match the sealed target/,
  );
  const broken = structuredClone(installMap);
  broken.installs["conference-os-ata"].neon.production.endpointFingerprint = "";
  assert.throws(
    () => assertSealedInstallMap(broken, "conference-os-ata"),
    /trusted install map does not match the sealed target/,
  );
  assert.equal(requireSealedInstall().projectId, ataProduction.projectId);
  const folded = assertStrictProducerContext(baseContext({
    repository: "the-aie/CONFERENCE-OS",
    workflowRef: "the-aie/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
    install: "conference-os-vercel",
  }));
  assert.equal(folded.repository, POLICY.repository);
  assert.equal(folded.workflowRef, workflowRefFor());
  assert.equal(folded.install, "conference-os-vercel");
  assert.equal(parseEphemeralRehearsalFlag(undefined), false);
  assert.equal(parseEphemeralRehearsalFlag(null), false);
  assert.equal(parseEphemeralRehearsalFlag(""), false);
  assert.equal(parseEphemeralRehearsalFlag("false"), false);
  assert.equal(parseEphemeralRehearsalFlag("true"), true);
  for (const value of ["TRUE", "1", " true", "true ", false, true, 0]) {
    assert.throws(() => parseEphemeralRehearsalFlag(value), /strict context refused: ephemeral mode/);
  }
});

test("exported capabilities replace the temporary pending-absence assertion", async () => {
  const loaded = await import("./production-rehearsal-guard.mjs");
  for (const name of [
    "prepareAdmission",
    "createAttestedChild",
    "bindChildUri",
    "runEphemeralLifecycle",
    "cleanupAdmissions",
    "parseEphemeralRehearsalFlag",
  ]) {
    assert.equal(typeof loaded[name], "function", name);
  }
  assert.equal(loaded.PENDING_CAPABILITIES, undefined);
  const source = readFileSync(new URL("./production-rehearsal-guard.mjs", import.meta.url), "utf8");
  for (const token of [
    "createRehearsalChild",
    "resetPassword",
    "waitForResetOperations",
    "connectionUri",
    "applyProductionMigrations",
    "prisma",
    installMap.installs["conference-os-ata"].neon.production.projectId,
    FINGERPRINT,
    "example-private-install",
    "example-production-rehearsal",
    "allthingsai",
    "export const TARGET",
  ]) {
    assert.equal(source.includes(token), false, token);
  }
});

test("strict context refusals happen before any API call and do not echo canaries", async () => {
  const cases = [
    ["event", { eventName: "push" }, /strict context refused: event/],
    ["repository", { repository: "evil/other" }, /strict context refused: repository/],
    [
      "workflow ref suffix",
      { workflowRef: "production-migrate.yml@refs/heads/main" },
      /strict context refused: workflow ref/,
    ],
    [
      "workflow dot segment",
      {
        workflowRef:
          "The-AIE/conference-os/.github/workflows/production-migrate.yml/../../evil.yml@refs/heads/main",
      },
      /strict context refused: workflow ref/,
    ],
    ["ref", { ref: "refs/heads/main/../release" }, /strict context refused: ref/],
    ["sha", { sha: "not-a-sha" }, /strict context refused: sha/],
    ["display job name", { job: "Apply production migrations" }, /strict context refused: job/],
    ["cleanup job", { job: "cleanup-ephemeral-rehearsal" }, /strict context refused: job/],
    ["run id", { runId: "0" }, /strict context refused: run id/],
    ["run attempt", { runAttempt: "01" }, /strict context refused: run attempt/],
    ["install", { install: "Conference-OS" }, /strict context refused: install/],
    ["rehearsal target", { rehearsalTarget: "main" }, /strict context refused: rehearsal target/],
    ["database url", { databaseUrl: CANARY_URI }, /strict context refused: database url/],
    ["role", { role: "other_role" }, /strict context refused: role/],
  ];
  for (const [label, patch, pattern] of cases) {
    const client = recordingClient(successHandlers());
    const admissionPath = newAdmissionPath();
    await assert.rejects(
      () =>
        prepareAdmission({
          context: baseContext({ ...patch, checkoutDir: "/tmp/stage1a-not-a-repo" }),
          client,
          admissionPath,
        }),
      (err) => {
        assert.match(err.message, pattern);
        assert.equal(err.message.includes("canary"), false);
        assert.equal(err.message.includes("postgresql"), false);
        return true;
      },
      label,
    );
    assert.equal(client.calls.length, 0, label);
    assert.equal(existsSync(admissionPath), false, label);
  }
});

test("non-true ephemeral values refuse before git and before any API call", async () => {
  for (const ephemeralMode of ["false", "TRUE", "1", "", " true", "true ", undefined]) {
    const client = recordingClient(successHandlers());
    await assert.rejects(
      () =>
        prepareAdmission({
          context: baseContext({
            ephemeralMode,
            checkoutDir: "/tmp/stage1a-not-a-repo",
          }),
          client,
        }),
      /strict context refused: ephemeral mode/,
    );
    assert.equal(client.calls.length, 0);
  }
});

test("real git HEAD mismatch refuses with zero API calls", async () => {
  const client = recordingClient(successHandlers());
  const admissionPath = newAdmissionPath();
  const wrongSha = "0123456789abcdef0123456789abcdef01234567";
  assert.notEqual(readCheckoutHead(repo.dir), wrongSha);
  await assert.rejects(
    () =>
      prepareAdmission({
        context: baseContext({ sha: wrongSha, gitVerified: true, attested: true }),
        client,
        admissionPath,
      }),
    /strict context refused: checkout head/,
  );
  assert.equal(client.calls.length, 0);
  assert.equal(existsSync(admissionPath), false);
  const missing = trackTemp("stage1a-nongit-");
  await assert.rejects(
    () => prepareAdmission({ context: baseContext({ checkoutDir: missing }), client }),
    /strict context refused: checkout head/,
  );
  assert.equal(client.calls.length, 0);
});

test("readCheckoutHead matches an independent git rev-parse of the fixture", () => {
  const independent = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repo.dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  const author = execFileSync("git", ["log", "-1", "--format=%ae"], {
    cwd: repo.dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  assert.equal(readCheckoutHead(repo.dir), independent);
  assert.equal(independent, sourceHead);
  assert.equal(author.includes("stage1a@example.com"), false);
  assert.match(independent, /^[0-9a-f]{40}$/);
  const identity = assertStrictProducerContext(baseContext());
  assert.equal(identity.checkoutHead, independent);
  assert.equal(identity.sha, independent);
  assert.equal(identity.childName, "prod-rehearsal/the-aie/conference-os/4242/3");
  const sealed = readTrustedInstallMap(repo.dir, "conference-os-ata");
  assert.equal(sealed.projectId, PROJECT_ID);
  assert.equal(sealed.database, "neondb");
  assert.equal(sealed.role, "neondb_owner");
  assert.equal(sealed.productionEndpointFingerprint, FINGERPRINT);
});

test("prepareAdmission paginates, binds the parent endpoint, and hashes data only", async () => {
  const client = recordingClient(successHandlers());
  const admissionPath = newAdmissionPath();
  const result = await prepareAdmission({
    context: baseContext(),
    client,
    admissionPath,
  });
  assert.deepEqual(
    client.calls.filter((call) => call.method === "listBranches").map((call) => call.cursor),
    [null, OPAQUE_CURSOR],
  );
  assert.deepEqual(
    client.calls.filter((call) => call.method === "listEndpoints").map((call) => call.branchId),
    [SIBLING_ID, PARENT_ID, PAGE2_ID],
  );
  assertNoForbidden(client.calls);
  assert.equal(result.phase, "PREPARE_READ");
  assert.equal(result.artifactName, "production-rehearsal-admission-4242-3");
  assert.equal(result.fileName, "admission-3.json");
  assert.equal(result.admission.childName, "prod-rehearsal/the-aie/conference-os/4242/3");
  assert.equal(result.admission.expiryHours, 24);
  assert.deepEqual(result.admission.parent, {
    id: PARENT_ID,
    name: "main",
    default: true,
    protected: true,
  });
  assert.deepEqual(result.admission.productionEndpoint, {
    id: FINGERPRINT,
    host: PRODUCTION_HOST,
    branchId: PARENT_ID,
    projectId: PROJECT_ID,
    type: "read_write",
  });
  assert.deepEqual(result.admission.prior.branchIds, [SIBLING_ID, PAGE2_ID, PARENT_ID].sort());
  assert.deepEqual(result.admission.prior.endpointIds, [SIBLING_ENDPOINT, PAGE2_ENDPOINT, FINGERPRINT].sort());
  assert.equal(result.admission.identity.checkoutHead, repo.head);
  assert.equal(result.admission.identity.job, "apply-production-migrations");
  assert.equal(result.admission.identity.runId, RUN_ID);
  assert.equal(result.admission.identity.runAttempt, ATTEMPT);
  const bytes = readFileSync(admissionPath);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), result.sha256);
  assert.equal(bytes.subarray(-1).toString(), "\n");
  assert.deepEqual(JSON.parse(bytes.toString("utf8")), result.admission);
  assertNoCanary(bytes.toString("utf8"));
  const again = recordingClient(successHandlers());
  await assert.rejects(
    () =>
      prepareAdmission({
        context: baseContext(),
        client: again,
        admissionPath,
      }),
    (err) => err.code === "EEXIST",
  );
});

test("parent protected false is recorded and not rewritten", async () => {
  const client = recordingClient({
    listBranches() {
      return {
        status: 200,
        body: {
          branches: [branch({ protected: false })],
          pagination: { next: null },
        },
      };
    },
    listEndpoints(branchId) {
      assert.equal(branchId, PARENT_ID);
      return { status: 200, body: { endpoints: [endpoint()] } };
    },
  });
  const result = await prepareAdmission({ context: baseContext(), client });
  assert.equal(result.admission.parent.protected, false);
  assert.equal(result.admission.parent.default, true);
  assertNoForbidden(client.calls);
});

test("repeated cursor, bad status, and page cap do not read endpoints or write", async () => {
  const repeated = recordingClient({
    listBranches(_cursor, calls) {
      const seen = calls.filter((call) => call.method === "listBranches").length;
      if (seen === 1) {
        return { status: 200, body: { branches: [branch({ id: SIBLING_ID, name: "docs" })], pagination: { next: "again" } } };
      }
      return { status: 200, body: { branches: [branch()], pagination: { next: "again" } } };
    },
    listEndpoints() {
      return { status: 200, body: { endpoints: [] } };
    },
  });
  const repeatedPath = newAdmissionPath();
  await assert.rejects(
    () => prepareAdmission({ context: baseContext(), client: repeated, admissionPath: repeatedPath }),
    /pagination cursor repeated/,
  );
  assert.equal(repeated.calls.some((call) => call.method === "listEndpoints"), false);
  assert.equal(existsSync(repeatedPath), false);

  const rejected = recordingClient({
    listBranches() {
      return { status: 423, body: { message: CANARY_URI } };
    },
    listEndpoints() {
      return { status: 200, body: { endpoints: [] } };
    },
  });
  await assert.rejects(
    () => prepareAdmission({ context: baseContext(), client: rejected, admissionPath: newAdmissionPath() }),
    /branch list page status refused/,
  );
  assert.equal(rejected.calls.filter((call) => call.method === "listBranches").length, 1);
  assert.equal(rejected.calls.some((call) => call.method === "listEndpoints"), false);

  let pages = 0;
  const capped = recordingClient({
    listBranches() {
      pages += 1;
      return {
        status: 200,
        body: {
          branches: [branch({ id: `br-page-${String(pages).padStart(2, "0")}`, name: `n${pages}`, default: false, protected: false })],
          pagination: { next: `cursor-${pages}` },
        },
      };
    },
    listEndpoints() {
      return { status: 200, body: { endpoints: [] } };
    },
  });
  await assert.rejects(
    () => prepareAdmission({ context: baseContext(), client: capped }),
    /branch list pagination exhausted the page cap/,
  );
  assert.equal(pages, MAX_BRANCH_LIST_PAGES);
  assert.equal(capped.calls.some((call) => call.method === "listEndpoints"), false);
  assertNoForbidden(capped.calls);
});

test("malformed inventory rows refuse without echoing secrets", async () => {
  const cases = [
    [
      "duplicate branch",
      [
        { status: 200, body: { branches: [branch({ id: SIBLING_ID, name: "docs" })], pagination: { next: "more" } } },
        { status: 200, body: { branches: [branch({ id: SIBLING_ID, name: "other" })], pagination: { next: "" } } },
      ],
      /duplicate branch id/,
    ],
    [
      "wrong project",
      [{ status: 200, body: { branches: [branch({ project_id: canonicalProduction.projectId })], pagination: { next: null } } }],
      /inventory branch project does not match the selected project/,
    ],
    [
      "control char",
      [{ status: 200, body: { branches: [branch({ name: "docs\nowned" })], pagination: { next: null } } }],
      /inventory branch is malformed/,
    ],
    [
      "dot segment",
      [{ status: 200, body: { branches: [branch({ name: "release/../main" })], pagination: { next: null } } }],
      /inventory branch is malformed/,
    ],
    [
      "secret-shaped name",
      [{ status: 200, body: { branches: [branch({ name: CANARY_PASSWORD })], pagination: { next: null } } }],
      /inventory branch is malformed/,
    ],
    [
      "non-boolean protected",
      [{ status: 200, body: { branches: [branch({ protected: "true" })], pagination: { next: null } } }],
      /inventory branch is malformed/,
    ],
  ];
  for (const [label, pages, pattern] of cases) {
    const client = recordingClient({
      listBranches(_cursor, calls) {
        const seen = calls.filter((call) => call.method === "listBranches").length;
        return pages[seen - 1];
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [endpoint()] } };
      },
    });
    let caught = null;
    await assert.rejects(
      () => prepareAdmission({ context: baseContext(), client, admissionPath: newAdmissionPath() }),
      (err) => {
        caught = err;
        return pattern.test(err.message);
      },
      label,
    );
    assert.equal(String(caught?.message).includes(CANARY_PASSWORD), false, label);
    assert.equal(String(caught?.message).includes("postgresql"), false, label);
    assert.equal(client.calls.some((call) => call.method === "listEndpoints"), false, label);
    assertNoForbidden(client.calls);
  }
});

test("parent, endpoint, and owned-name failures are distinct and read-only", async () => {
  async function fail(handlers, pattern) {
    const client = recordingClient(handlers);
    const admissionPath = newAdmissionPath();
    let caught = null;
    await assert.rejects(
      () => prepareAdmission({ context: baseContext(), client, admissionPath }),
      (err) => {
        caught = err;
        return pattern.test(err.message);
      },
    );
    assert.equal(existsSync(admissionPath), false);
    assert.equal(String(caught?.message).includes(CANARY_PASSWORD), false);
    assertNoForbidden(client.calls);
    return client;
  }

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch({ id: SIBLING_ID, name: "docs" })], pagination: { next: null } } };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [] } };
      },
    },
    /parent branch is missing/,
  );

  await fail(
    {
      listBranches() {
        return {
          status: 200,
          body: {
            branches: [branch({ id: PARENT_ID }), branch({ id: SIBLING_ID, name: "main" })],
            pagination: { next: null },
          },
        };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [] } };
      },
    },
    /parent branch is ambiguous/,
  );

  await fail(
    {
      listBranches() {
        const row = branch();
        delete row.default;
        return { status: 200, body: { branches: [row], pagination: { next: null } } };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [endpoint()] } };
      },
    },
    /parent branch flags are missing/,
  );

  const missingEndpoint = await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return {
          status: 200,
          body: {
            endpoints: [endpoint({ id: SIBLING_ENDPOINT, host: hostFor(SIBLING_ENDPOINT) })],
          },
        };
      },
    },
    /production endpoint is missing/,
  );
  assert.equal(missingEndpoint.calls.some((call) => call.method === "listEndpoints"), true);

  await fail(
    {
      listBranches() {
        return {
          status: 200,
          body: {
            branches: [
              branch({ id: SIBLING_ID, name: "docs", default: false, protected: false }),
              branch(),
            ],
            pagination: { next: null },
          },
        };
      },
      listEndpoints(branchId) {
        if (branchId === SIBLING_ID) {
          return {
            status: 200,
            body: {
              endpoints: [
                endpoint({
                  id: FINGERPRINT,
                  host: PRODUCTION_HOST,
                  branch_id: SIBLING_ID,
                }),
              ],
            },
          };
        }
        return {
          status: 200,
          body: {
            endpoints: [endpoint({ id: PAGE2_ENDPOINT, host: hostFor(PAGE2_ENDPOINT), branch_id: PARENT_ID })],
          },
        };
      },
    },
    /production endpoint binding refused/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [endpoint({ type: "read_only" })] } };
      },
    },
    /production endpoint binding refused/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return {
          status: 200,
          body: {
            endpoints: [endpoint({ host: `${FINGERPRINT}-pooler.us-east-2.aws.neon.tech` })],
          },
        };
      },
    },
    /production endpoint binding refused/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [endpoint()], pagination: { next: "more" } } };
      },
    },
    /endpoint list pagination is partial/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return {
          status: 200,
          body: { endpoints: [endpoint({ project_id: canonicalProduction.projectId })] },
        };
      },
    },
    /endpoint project binding refused/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        return { status: 200, body: { endpoints: [endpoint({ branch_id: SIBLING_ID })] } };
      },
    },
    /endpoint branch binding refused/,
  );

  await fail(
    {
      listBranches() {
        return {
          status: 200,
          body: {
            branches: [branch({ name: ownedChildName(RUN_ID, "1"), id: SIBLING_ID, default: false, protected: false }), branch()],
            pagination: { next: null },
          },
        };
      },
      listEndpoints(branchId) {
        if (branchId === PARENT_ID) return { status: 200, body: { endpoints: [endpoint()] } };
        return {
          status: 200,
          body: { endpoints: [endpoint({ id: SIBLING_ENDPOINT, host: hostFor(SIBLING_ENDPOINT), branch_id: SIBLING_ID, type: "read_only" })] },
        };
      },
    },
    /owned child is already present/,
  );

  await fail(
    {
      listBranches() {
        return { status: 200, body: { branches: [branch()], pagination: { next: null } } };
      },
      listEndpoints() {
        throw new Error(CANARY_URI);
      },
    },
    /endpoint list failed/,
  );
});

test("client transport errors do not leak response text", async () => {
  const client = recordingClient({
    listBranches() {
      throw new Error(`boom ${CANARY_URI}`);
    },
    listEndpoints() {
      return { status: 200, body: { endpoints: [] } };
    },
  });
  await assert.rejects(
    () => prepareAdmission({ context: baseContext(), client }),
    (err) => err.message === "branch list page failed",
  );
  const redirect = recordingClient({
    listBranches() {
      throw new Error("API redirect was refused");
    },
    listEndpoints() {
      return { status: 200, body: { endpoints: [] } };
    },
  });
  await assert.rejects(
    () => prepareAdmission({ context: baseContext(), client: redirect }),
    /API redirect was refused/,
  );
  assert.equal(redirect.calls.length, 1);
});

test("CLI prepare uses only fixed-origin GETs and writes the admission hash", async () => {
  const calls = [];
  const apiKey = "stage1a-canary-token";
  const runnerTemp = trackTemp("stage1b-cli-");
  const admissionPath = join(runnerTemp, "production-rehearsal", `admission-${ATTEMPT}.json`);
  const outputPath = join(trackTemp("stage1a-output-"), "github-output.txt");
  const fetchImpl = async (url, init) => {
    const parsed = url instanceof URL ? url : new URL(String(url));
    const method = String(init?.method ?? "GET");
    calls.push({
      method,
      origin: parsed.origin,
      pathname: parsed.pathname,
      cursor: parsed.searchParams.get("cursor"),
      limit: parsed.searchParams.get("limit"),
      includeDeleted: parsed.searchParams.get("include_deleted"),
      authorization: init?.headers?.Authorization ?? "",
    });
    assert.equal(method, "GET");
    assert.equal(parsed.origin, "https://console.neon.tech");
    assert.equal(parsed.pathname.startsWith(`/api/v2/projects/${PROJECT_ID}/`), true);
    if (parsed.pathname.endsWith("/branches")) {
      if (parsed.searchParams.get("cursor") == null) {
        return jsonResponse({
          branches: [branch({ id: SIBLING_ID, name: "docs", default: false, protected: false })],
          pagination: { next: OPAQUE_CURSOR },
        });
      }
      assert.equal(parsed.searchParams.get("cursor"), OPAQUE_CURSOR);
      return jsonResponse({
        branches: [branch(), branch({ id: PAGE2_ID, name: "notes", default: false, protected: false })],
        pagination: { next: null },
      });
    }
    if (parsed.pathname.endsWith("/endpoints")) {
      const branchId = parsed.pathname.split("/").at(-2);
      if (branchId === SIBLING_ID) {
        return jsonResponse({
          endpoints: [endpoint({ id: SIBLING_ENDPOINT, host: hostFor(SIBLING_ENDPOINT), branch_id: SIBLING_ID, type: "read_only" })],
        });
      }
      if (branchId === PARENT_ID) return jsonResponse({ endpoints: [endpoint()] });
      if (branchId === PAGE2_ID) {
        return jsonResponse({
          endpoints: [endpoint({ id: PAGE2_ENDPOINT, host: hostFor(PAGE2_ENDPOINT), branch_id: PAGE2_ID })],
        });
      }
    }
    throw new Error(`unexpected ${method} ${parsed.pathname}`);
  };
  const env = cliEnv({
    NEON_API_KEY: apiKey,
    RUNNER_TEMP: runnerTemp,
    PRODUCTION_REHEARSAL_ADMISSION_FILE: admissionPath,
    GITHUB_OUTPUT: outputPath,
  });
  const result = await runPrepareCli(["prepare"], env, { fetchImpl, checkoutDir: repo.dir });
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.map((call) => call.method), ["GET", "GET", "GET", "GET", "GET"]);
  assert.equal(calls[0].cursor, null);
  assert.equal(calls[1].cursor, OPAQUE_CURSOR);
  assert.equal(calls[0].limit, "100");
  assert.equal(calls[0].includeDeleted, "false");
  assert.equal(calls.every((call) => call.authorization === `Bearer ${apiKey}`), true);
  const text = readFileSync(admissionPath, "utf8");
  assert.equal(text.includes(apiKey), false);
  assertNoCanary(text);
  assert.equal(readFileSync(outputPath, "utf8"), `admission_sha256=${result.sha256}\n`);
  assert.equal(readFileSync(outputPath, "utf8").includes(apiKey), false);
});

test("CLI refuses unauthorized commands and bad context without calling fetch", async () => {
  const calls = [];
  const fetchImpl = async () => {
    calls.push("fetch");
    throw new Error("real fetch called");
  };
  await assert.rejects(() => runCli(["create"], cliEnv(), { fetchImpl, checkoutDir: repo.dir }), new RegExp(USAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await assert.rejects(() => runCli(["bind"], cliEnv(), { fetchImpl }), /usage: production-rehearsal-guard\.mjs/);
  await assert.rejects(() => runCli(["lifecycle"], cliEnv(), { fetchImpl }), /usage: production-rehearsal-guard\.mjs/);
  await assert.rejects(() => runCli(["prepare", "extra"], cliEnv(), { fetchImpl }), /usage: production-rehearsal-guard\.mjs/);
  await assert.rejects(
    () => runPrepareCli(["prepare"], cliEnv({ DATABASE_URL: CANARY_URI, NEON_API_KEY: "stage1a-canary-token" }), { fetchImpl, checkoutDir: repo.dir }),
    (err) => err.message === "strict context refused: database url",
  );
  await assert.rejects(
    () => runPrepareCli(["prepare"], cliEnv(), { fetchImpl, checkoutDir: repo.dir }),
    /API key is missing/,
  );
  const runnerTemp = trackTemp("stage1b-cli-path-");
  await assert.rejects(
    () =>
      runPrepareCli(["prepare"], cliEnv({
        NEON_API_KEY: "stage1a-canary-token",
        RUNNER_TEMP: runnerTemp,
        PRODUCTION_REHEARSAL_ADMISSION_FILE: join(runnerTemp, "elsewhere.json"),
      }), { fetchImpl, checkoutDir: repo.dir }),
    /admission path is missing/,
  );
  assert.equal(calls.length, 0);
});

test("CLI process refuses unauthorized argv and a missing prepare context", () => {
  const script = fileURLToPath(new URL("./production-rehearsal-guard.mjs", import.meta.url));
  const cleanup = spawnSync(process.execPath, [script, "cleanup"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
  assert.equal(cleanup.status, 1);
  assert.match(cleanup.stderr, /strict context refused: ephemeral mode/);
  assertNoCanary(`${cleanup.stdout}${cleanup.stderr}`);
  const prepare = spawnSync(process.execPath, [script, "prepare"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: CANARY_URI },
  });
  assert.equal(prepare.status, 1);
  assert.equal(prepare.stderr.includes(CANARY_URI), false);
  assert.equal(prepare.stderr.includes(CANARY_PASSWORD), false);
  assert.match(prepare.stderr, /strict context refused: ephemeral mode/);
  const create = spawnSync(process.execPath, [script, "create"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
  assert.equal(create.status, 1);
  assert.match(create.stderr, /usage: production-rehearsal-guard\.mjs <prepare\|cleanup>/);
});

test("isolated checkout imports the guard and runs never-admitted cleanup with no pg package", () => {
  const isolated = mkdtempSync(join(tmpdir(), "stage1b-depfree-"));
  repos.push({ dir: isolated });
  const scriptDir = join(isolated, "scripts");
  mkdirSync(join(scriptDir, "lib"), { recursive: true });
  const sourceModule = fileURLToPath(new URL("./production-rehearsal-guard.mjs", import.meta.url));
  const sourceHelper = fileURLToPath(new URL("./lib/is-main.mjs", import.meta.url));
  const script = join(scriptDir, "production-rehearsal-guard.mjs");
  const helper = join(scriptDir, "lib", "is-main.mjs");
  copyFileSync(sourceModule, script);
  copyFileSync(sourceHelper, helper);
  copyFileSync(new URL("./lib/operator-identifiers.mjs", import.meta.url), join(scriptDir, "lib/operator-identifiers.mjs"));
  copyFileSync(new URL("./lib/operator-identifiers-guard.mjs", import.meta.url), join(scriptDir, "lib/operator-identifiers-guard.mjs"));
  assert.equal(readFileSync(script, "utf8"), readFileSync(sourceModule, "utf8"));
  assert.equal(readFileSync(helper, "utf8"), readFileSync(sourceHelper, "utf8"));
  assert.equal(existsSync(join(isolated, "node_modules")), false);
  let ancestor = isolated;
  for (;;) {
    assert.equal(existsSync(join(ancestor, "node_modules", "pg-connection-string")), false);
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  assert.equal(repo.head, sourceHead);

  const cleanEnv = {
    CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS,
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const imported = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(script).href)})`],
    { encoding: "utf8", env: cleanEnv, cwd: isolated },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(`${imported.stdout}${imported.stderr}`.includes("ERR_MODULE_NOT_FOUND"), false);
  assert.equal(`${imported.stdout}${imported.stderr}`.includes("pg-connection-string"), false);

  const runnerTemp = mkdtempSync(join(tmpdir(), "stage1b-depfree-runner-"));
  repos.push({ dir: runnerTemp });
  const downloads = join(runnerTemp, "production-rehearsal", "downloads");
  mkdirSync(downloads, { recursive: true });
  writeFileSync(
    join(downloads, "producer-evidence.json"),
    `${JSON.stringify({
      admissionUpload: { conclusion: "failure", artifactId: null },
      createStep: { conclusion: "skipped", started: false },
    })}\n`,
  );
  const cleanupEnv = {
    ...cleanEnv,
    ...cliEnv({
      GITHUB_JOB: "cleanup-ephemeral-rehearsal",
      RUNNER_TEMP: runnerTemp,
    }),
  };
  assert.equal(Object.hasOwn(cleanupEnv, "NEON_API_KEY"), false);
  assert.equal(Object.hasOwn(cleanupEnv, "DATABASE_URL"), false);
  const cleanup = spawnSync(process.execPath, [script, "cleanup"], {
    encoding: "utf8",
    cwd: repo.dir,
    env: cleanupEnv,
  });
  assert.equal(cleanup.status, 0, `${cleanup.stderr}`);
  assert.equal(`${cleanup.stdout}${cleanup.stderr}`.includes("ERR_MODULE_NOT_FOUND"), false);
  assert.equal(`${cleanup.stdout}${cleanup.stderr}`.includes("pg-connection-string"), false);
  const receiptPath = join(runnerTemp, "production-rehearsal", "receipts", "outer-never-admitted.json");
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  assert.equal(receipt.outcome, "provably-never-admitted");
  assert.equal(receipt.phase, "OUTER_ABSENCE");
  assert.equal(receipt.liveProof, false);
  assert.equal(receipt.rehearsalPassed, undefined);

  const refused = spawnSync(process.execPath, [script, "cleanup"], {
    encoding: "utf8",
    cwd: repo.dir,
    env: cleanEnv,
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /strict context refused: ephemeral mode/);
  assert.equal(`${refused.stdout}${refused.stderr}`.includes("ERR_MODULE_NOT_FOUND"), false);
  assert.equal(`${refused.stdout}${refused.stderr}`.includes("pg-connection-string"), false);
});

function jsonResponse(body, status = 200) {
  return {
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

const CHILD_ID = "br-child-owned01";
const CHILD_ENDPOINT = "ep-child-owned0001";
const CHILD_HOST = `${CHILD_ENDPOINT}.us-east-2.aws.neon.tech`;
const CHILD2_ID = "br-child-owned02";
const CHILD2_ENDPOINT = "ep-child-owned0002";
const NOW = 1_700_000_000_000;
const ARTIFACT_ID = "1001";

function childUri(host = CHILD_HOST, extras = "") {
  return `postgresql://neondb_owner:${CANARY_PASSWORD}@${host}/neondb${extras}`;
}

function stateClient(hooks = {}) {
  const branches = [
    branch({ id: SIBLING_ID, name: "docs", default: false, protected: false }),
    branch({ id: PARENT_ID, name: "main", default: true, protected: true }),
  ];
  const endpoints = {
    [SIBLING_ID]: [endpoint({ id: SIBLING_ENDPOINT, host: hostFor(SIBLING_ENDPOINT), branch_id: SIBLING_ID, type: "read_only" })],
    [PARENT_ID]: [endpoint()],
  };
  const calls = [];
  let creates = 0;
  let deletes = 0;
  function pushBranch(row, endpointRow) {
    branches.push(row);
    endpoints[row.id] = [endpointRow];
  }
  const client = {
    calls,
    seed: pushBranch,
    rename(id, fields) {
      const row = branches.find((item) => item.id === id);
      if (!row) throw new Error("missing fixture branch");
      Object.assign(row, fields);
    },
    async listBranches() {
      calls.push({ method: "listBranches", cursor: null });
      return {
        status: 200,
        body: {
          branches: branches.map((row) => ({ ...row, connection_uri: CANARY_URI, password: CANARY_PASSWORD })),
          pagination: { next: null },
        },
      };
    },
    async listEndpoints(branchId) {
      calls.push({ method: "listEndpoints", branchId });
      return {
        status: 200,
        body: {
          endpoints: (endpoints[branchId] ?? []).map((row) => ({ ...row, connection_uri: CANARY_URI })),
        },
      };
    },
    async createBranch(spec) {
      creates += 1;
      calls.push({ method: "createBranch", spec });
      if (hooks.onCreate) return hooks.onCreate(spec, { creates, pushBranch, branches });
      const row = branch({
        id: CHILD_ID,
        name: spec.name,
        project_id: spec.projectId,
        parent_id: spec.parentId,
        default: false,
        protected: false,
        expires_at: spec.expiresAt,
        current_state: "ready",
      });
      pushBranch(row, endpoint({ id: CHILD_ENDPOINT, host: CHILD_HOST, branch_id: CHILD_ID, project_id: spec.projectId }));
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
            connection_uri: CANARY_URI,
          },
        },
      };
    },
    async getBranch(id) {
      calls.push({ method: "getBranch", id });
      if (hooks.onGet) return hooks.onGet(id, branches);
      const row = branches.find((item) => item.id === id);
      if (!row) return { status: 404, body: { message: CANARY_URI } };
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
            password: CANARY_PASSWORD,
          },
        },
      };
    },
    async deleteBranch(id) {
      deletes += 1;
      calls.push({ method: "deleteBranch", id });
      if (hooks.onDelete) return hooks.onDelete(id, { deletes, branches, endpoints });
      const index = branches.findIndex((item) => item.id === id);
      if (index < 0) return { status: 404, body: {} };
      branches.splice(index, 1);
      delete endpoints[id];
      return { status: 200, body: {} };
    },
    async resetPassword() {
      calls.push({ method: "resetPassword" });
    },
    async connectionUri() {
      calls.push({ method: "connectionUri" });
    },
    async waitForResetOperations() {
      calls.push({ method: "waitForResetOperations" });
    },
    async awaitBranchAbsence(id) {
      calls.push({ method: "awaitBranchAbsence", id });
      return client.getBranch(id);
    },
  };
  return client;
}

function runnerTempFrom(admissionPath) {
  return join(admissionPath, "..", "..");
}

async function prepareFixture(attempt = ATTEMPT) {
  const admissionPath = newAdmissionPath(attempt);
  const context = baseContext({ runAttempt: attempt });
  const prepared = await prepareAdmission({
    context,
    client: stateClient(),
    admissionPath,
  });
  return {
    context,
    attempt,
    admissionPath,
    runnerTemp: runnerTempFrom(admissionPath),
    bytes: readFileSync(admissionPath, "utf8"),
    sha256: prepared.sha256,
  };
}

function childRow(id, name, overrides = {}) {
  return branch({
    id,
    name,
    project_id: PROJECT_ID,
    parent_id: PARENT_ID,
    default: false,
    protected: false,
    ...overrides,
  });
}

function childEndpoint(id, branchId) {
  return endpoint({ id, host: hostFor(id), branch_id: branchId, project_id: PROJECT_ID });
}

test("trusted map is read from the git object and refuses a drifted checkout before any request", async () => {
  const raw = resolveOperatorIdentifiers(JSON.parse(
    execFileSync("git", ["show", "HEAD:config/install-database-map.json"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: gitEnv,
    }),
  ));
  const drifted = structuredClone(raw);
  drifted.installs["conference-os-ata"].neon.production.endpointFingerprint = "";
  assert.throws(() => assertSealedInstallMap(drifted, "conference-os-ata"), /trusted install map does not match the sealed target/);
  const swapped = structuredClone(raw);
  swapped.installs["conference-os-ata"].neon.production.projectId =
    swapped.installs["conference-os-vercel"].neon.production.projectId;
  swapped.installs["conference-os-ata"].neon.production.endpointFingerprint =
    swapped.installs["conference-os-vercel"].neon.production.endpointFingerprint;
  bindSealedInstall(installMap, "conference-os-ata");
  const swappedSealed = assertSealedInstallMap(swapped, "conference-os-ata");
  assert.equal(swappedSealed.projectId, swapped.installs["conference-os-vercel"].neon.production.projectId);
  assert.equal(requireSealedInstall().projectId, PROJECT_ID);
  drifted.installs["conference-os-ata"].neon.production.endpointFingerprint = FINGERPRINT;
  drifted.defaultDatabaseName = "postgres";
  assert.throws(() => assertSealedInstallMap(drifted, "conference-os-ata"), /trusted install map does not match the sealed target/);
  const privateRepo = makeRepo(sourceHead);
  repos.push(privateRepo);
  const worktree = join(privateRepo.dir, "config", "install-database-map.json");
  const original = readFileSync(worktree, "utf8");
  writeFileSync(worktree, "{\"defaultDatabaseName\":\"tampered\"}\n");
  try {
    assert.equal(readTrustedInstallMap(privateRepo.dir, "conference-os-ata").projectId, PROJECT_ID);
    assert.throws(
      () => assertStrictProducerContext(baseContext({ sha: privateRepo.head, checkoutDir: privateRepo.dir })),
      /strict context refused: install map/,
    );
  } finally {
    writeFileSync(worktree, original);
  }
  assert.equal(
    assertStrictProducerContext(baseContext({ sha: privateRepo.head, checkoutDir: privateRepo.dir })).checkoutDir,
    privateRepo.dir,
  );
  const root = makeRepoWithoutInstallMap();
  repos.push(root);
  const client = recordingClient(successHandlers());
  const admissionPath = newAdmissionPath();
  await assert.rejects(
    () =>
      prepareAdmission({
        context: baseContext({ sha: root.head, checkoutDir: root.dir }),
        client,
        admissionPath,
      }),
    /trusted install map is unreadable/,
  );
  assert.equal(client.calls.length, 0);
  assert.equal(existsSync(admissionPath), false);
});

test("admission path ABI is rejected before any provider call", async () => {
  const client = recordingClient(successHandlers());
  await assert.rejects(
    () =>
      prepareAdmission({
        context: baseContext(),
        client,
        admissionPath: join(tmpdir(), `admission-${ATTEMPT}.json`),
      }),
    /admission path is missing/,
  );
  assert.equal(client.calls.length, 0);
  assert.equal(
    resolveAdmissionPath("/tmp/runner-root", ATTEMPT),
    `/tmp/runner-root/production-rehearsal/admission-${ATTEMPT}.json`,
  );
});

test("create refuses a missing artifact, a bad hash, and an older owned name before POST", async () => {
  const fixture = await prepareFixture();
  const noArtifact = stateClient();
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client: noArtifact,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: true,
        now: NOW,
      }),
    /admission artifact id is missing/,
  );
  assert.equal(noArtifact.calls.length, 0);
  for (const artifactId of [undefined, "", null, "0"]) {
    const absent = stateClient();
    await assert.rejects(
      () =>
        createAttestedChild({
          context: fixture.context,
          client: absent,
          admissionBytes: fixture.bytes,
          admissionSha256: fixture.sha256,
          artifactId,
          now: NOW,
        }),
      /admission artifact id is missing/,
      `artifact ${String(artifactId)}`,
    );
    assert.equal(absent.calls.length, 0, `artifact ${String(artifactId)}`);
  }

  const badHash = stateClient();
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client: badHash,
        admissionBytes: fixture.bytes,
        admissionSha256: "ab".repeat(32),
        artifactId: ARTIFACT_ID,
        now: NOW,
      }),
    /admission hash mismatch/,
  );
  assert.equal(badHash.calls.length, 0);

  const client = stateClient();
  client.rename(SIBLING_ID, { name: ownedChildName(RUN_ID, "1") });
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
      }),
    (err) => err instanceof Error && err.message === "owned child is already present",
  );
  assert.equal(client.calls.some((call) => call.method === "createBranch"), false);
});

test("createAttestedChild posts one fresh child and never resets a role or reads a URI", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const created = await createAttestedChild({
    context: fixture.context,
    client,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
    attested: true,
  });
  assert.equal(created.phase, "CHILD_ATTESTED");
  assert.equal(created.liveProof, false);
  assert.equal(created.artifactId, ARTIFACT_ID);
  assert.equal(created.child.id, CHILD_ID);
  assert.equal(created.child.default, false);
  assert.equal(created.child.protected, false);
  assert.equal(created.child.name, ownedChildName(RUN_ID, ATTEMPT));
  assert.equal(created.endpoint.id, CHILD_ENDPOINT);
  assert.equal(created.endpoint.host, CHILD_HOST);
  assert.equal(created.expiresAt, new Date(NOW + 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"));
  assert.equal(created.expiresAt, childExpiryTimestamp(NOW));
  const methods = client.calls.map((call) => call.method);
  assert.deepEqual(methods.filter((method) => method === "createBranch").length, 1);
  assert.equal(methods.indexOf("createBranch") < methods.indexOf("getBranch"), true);
  assert.equal(methods.includes("deleteBranch"), false);
  assert.equal(methods.includes("resetPassword"), false);
  assert.equal(methods.includes("connectionUri"), false);
  assert.equal(methods.includes("waitForResetOperations"), false);
  const spec = client.calls.find((call) => call.method === "createBranch").spec;
  assert.deepEqual(spec, {
    projectId: PROJECT_ID,
    name: ownedChildName(RUN_ID, ATTEMPT),
    parentId: PARENT_ID,
    expiresAt: created.expiresAt,
  });
});

test("lost or invalid create responses do not post again, delete, or copy secrets", async () => {
  const fixture = await prepareFixture();
  const lost = stateClient({
    onCreate() {
      throw new Error(CANARY_URI);
    },
  });
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client: lost,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
      }),
    (err) => err.message === "create response lost and child is absent",
  );
  assert.equal(lost.calls.filter((call) => call.method === "createBranch").length, 1);
  assert.equal(lost.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(JSON.stringify(lost.calls).includes(CANARY_PASSWORD), false);

  let revealed = false;
  let listsAfterLoss = 0;
  const lateCreate = stateClient({
    onCreate() {
      revealed = true;
      throw new Error(CANARY_URI);
    },
  });
  const lateCreateList = lateCreate.listBranches.bind(lateCreate);
  lateCreate.listBranches = async () => {
    if (revealed) {
      listsAfterLoss += 1;
      if (listsAfterLoss === 2) {
        lateCreate.seed(
          childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT), {
            expires_at: childExpiryTimestamp(NOW),
            current_state: "ready",
          }),
          childEndpoint(CHILD_ENDPOINT, CHILD_ID),
        );
      }
    }
    return lateCreateList();
  };
  const lateCreated = await createAttestedChild({
    context: fixture.context,
    client: lateCreate,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
  });
  assert.equal(lateCreated.child.id, CHILD_ID);
  assert.equal(lateCreate.calls.filter((call) => call.method === "createBranch").length, 1);
  assert.equal(lateCreate.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(JSON.stringify(lateCreate.calls).includes(CANARY_PASSWORD), false);

  const reconciled = stateClient({
    onCreate(spec, ctx) {
      ctx.pushBranch(
        childRow(CHILD_ID, spec.name, {
          parent_id: spec.parentId,
          expires_at: spec.expiresAt,
          current_state: "ready",
        }),
        childEndpoint(CHILD_ENDPOINT, CHILD_ID),
      );
      throw new Error("API request failed");
    },
  });
  const created = await createAttestedChild({
    context: fixture.context,
    client: reconciled,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
  });
  assert.equal(created.child.id, CHILD_ID);
  assert.equal(reconciled.calls.filter((call) => call.method === "createBranch").length, 1);

  const invalid = stateClient({
    onCreate() {
      return {
        status: 201,
        body: {
          branch: {
            id: CHILD_ID,
            project_id: PROJECT_ID,
            name: ownedChildName(RUN_ID, ATTEMPT),
            parent_id: PARENT_ID,
            default: true,
            protected: false,
          },
        },
      };
    },
  });
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client: invalid,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
      }),
    /child default must be false/,
  );
  assert.equal(invalid.calls.filter((call) => call.method === "createBranch").length, 1);
  assert.equal(invalid.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(invalid.calls.some((call) => call.method === "resetPassword"), false);

  const redirect = stateClient({
    onCreate() {
      throw new Error("API redirect was refused");
    },
  });
  await assert.rejects(
    () =>
      createAttestedChild({
        context: fixture.context,
        client: redirect,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
      }),
    /API redirect was refused/,
  );
  assert.equal(redirect.calls.filter((call) => call.method === "createBranch").length, 1);
  assert.equal(redirect.calls.filter((call) => call.method === "listBranches").length, 1);
});

test("child endpoint mismatches refuse without a role or URI call", async () => {
  const fixture = await prepareFixture();
  const cases = [
    ["pooler", endpoint({ id: CHILD_ENDPOINT, host: `${CHILD_ENDPOINT}-pooler.us-east-2.aws.neon.tech`, branch_id: CHILD_ID }), /child endpoint binding refused/],
    ["read only", endpoint({ id: CHILD_ENDPOINT, host: CHILD_HOST, branch_id: CHILD_ID, type: "read_only" }), /child read_write endpoint is missing/],
    ["production id", endpoint({ id: FINGERPRINT, host: PRODUCTION_HOST, branch_id: CHILD_ID }), /child endpoint binding refused/],
    ["partial page", null, /endpoint list pagination is partial/],
  ];
  for (const [label, row, pattern] of cases) {
    const client = stateClient({
      onCreate(spec, ctx) {
        ctx.pushBranch(childRow(CHILD_ID, spec.name, {
          parent_id: spec.parentId,
          expires_at: spec.expiresAt,
          current_state: "ready",
        }), row ?? childEndpoint(CHILD_ENDPOINT, CHILD_ID));
        return {
          status: 201,
          body: {
            branch: {
              id: CHILD_ID,
              project_id: PROJECT_ID,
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
    });
    if (label === "partial page") {
      client.listEndpoints = async (branchId) => {
        client.calls.push({ method: "listEndpoints", branchId });
        if (branchId === CHILD_ID) {
          return { status: 200, body: { endpoints: [childEndpoint(CHILD_ENDPOINT, CHILD_ID)], pagination: { next: "more" } } };
        }
        return stateClient().listEndpoints(branchId);
      };
    }
    await assert.rejects(
      () =>
        createAttestedChild({
          context: fixture.context,
          client,
          admissionBytes: fixture.bytes,
          admissionSha256: fixture.sha256,
          artifactId: ARTIFACT_ID,
          now: NOW,
        }),
      pattern,
      label,
    );
    assert.equal(client.calls.some((call) => call.method === "resetPassword"), false, label);
    assert.equal(client.calls.some((call) => call.method === "connectionUri"), false, label);
    assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false, label);
  }
});

test("bindChildUri uses the canonical carriers and refuses bypasses without a provider call", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const created = await createAttestedChild({
    context: fixture.context,
    client,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
  });
  let resolves = 0;
  const bound = await bindChildUri({
    context: fixture.context,
    attestation: created,
    attested: true,
    allowProduction: true,
    resolveChildUri() {
      resolves += 1;
      return childUri();
    },
  });
  assert.equal(resolves, 1);
  assert.equal(bound.phase, "URI_BOUND");
  assert.equal(bound.liveProof, false);
  assert.equal(bound.database, "neondb");
  assert.equal(bound.role, "neondb_owner");
  assert.equal(bound.endpointId, CHILD_ENDPOINT);
  assert.equal(bound.projectId, PROJECT_ID);
  assert.equal(bound.hostaddr, "");
  assert.equal(client.calls.some((call) => call.method === "connectionUri"), false);

  const refused = [
    childUri(PRODUCTION_HOST),
    childUri(CHILD_HOST, "?hostaddr=127.0.0.1"),
    childUri(CHILD_HOST, `?options=endpoint%3D${FINGERPRINT}`),
    childUri(CHILD_HOST, `?options=project%3D${canonicalProduction.projectId}`),
    `postgresql://other:${CANARY_PASSWORD}@${CHILD_HOST}/neondb`,
    `postgresql://neondb_owner:${CANARY_PASSWORD}@${CHILD_HOST}/postgres`,
    `postgresql://neondb_owner:${CANARY_PASSWORD}@127.0.0.1/neondb`,
    `postgresql://neondb_owner:${CANARY_PASSWORD}@${CHILD_HOST}/neondb?host=${PRODUCTION_HOST}`,
  ];
  for (const uri of refused) {
    await assert.rejects(
      () =>
        bindChildUri({
          context: fixture.context,
          attestation: { ...created, attested: true },
          resolveChildUri() {
            return uri;
          },
        }),
      (err) => {
        assert.equal(err.message, "child uri binding refused");
        assert.equal(err.message.includes(CANARY_PASSWORD), false);
        assert.equal(err.message.includes("postgresql"), false);
        return true;
      },
    );
  }
  await assert.rejects(
    () =>
      bindChildUri({
        context: fixture.context,
        attestation: { ...created, attested: true },
        allowProduction: true,
        attested: true,
        resolveChildUri() {
          return childUri(PRODUCTION_HOST);
        },
      }),
    (err) => {
      assert.equal(err.message, "child uri binding refused");
      assert.equal(err.message.includes(PRODUCTION_HOST), false);
      return true;
    },
    "allowProduction does not bind a production host",
  );
  await assert.rejects(
    () => bindChildUri({ context: fixture.context, attestation: { phase: "CHILD_ATTESTED", attested: true }, resolveChildUri() { return childUri(); } }),
    /child uri binding refused/,
  );
});

test("lifecycle applies only after binding and deletes only the proven child", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const applyCalls = [];
  const result = await runEphemeralLifecycle({
    context: fixture.context,
    client,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
    runnerTemp: fixture.runnerTemp,
    async resolveChildUri() {
      return childUri();
    },
    async apply(spec) {
      applyCalls.push(spec);
      assert.equal(spec.allowNonProductionHost, true);
      assert.equal(spec.install, "conference-os-ata");
      assert.equal(spec.expectedHost, CHILD_HOST);
      const callsNow = client.calls.map((call) => call.method);
      assert.equal(callsNow.includes("createBranch"), true);
      assert.equal(callsNow.includes("deleteBranch"), false);
    },
  });
  assert.equal(applyCalls.length, 1);
  assert.equal(result.phase, "INNER_ABSENCE");
  assert.equal(result.liveProof, false);
  assert.equal(result.rehearsalPassed, false);
  const methods = client.calls.map((call) => call.method);
  assert.equal(methods.filter((method) => method === "createBranch").length, 1);
  assert.equal(methods.filter((method) => method === "deleteBranch").length, 1);
  assert.equal(methods.indexOf("createBranch") < methods.lastIndexOf("deleteBranch"), true);
  assert.equal(methods.includes("resetPassword"), false);
  assert.equal(methods.includes("connectionUri"), false);
  const receipt = readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8");
  const inner = JSON.parse(receipt);
  assert.equal(inner.phase, "INNER_ABSENCE");
  assert.equal(inner.outcome, "deleted");
  assert.equal(inner.readbackStatus, 404);
  assert.equal(inner.liveProof, false);
  assertNoCanary(receipt);
  assert.equal(receipt.includes(CANARY_PASSWORD), false);
  // Producer must not mint the outer cleanup job or its receipt.
  const receiptNames = readdirSync(join(fixture.runnerTemp, "production-rehearsal", "receipts"));
  assert.equal(receiptNames.some((name) => name.startsWith("outer-absence-")), false);
});

test("apply failure and cancellation keep distinct receipts and still clean a proven child", async () => {
  for (const state of ["failure", "cancelled"]) {
    const fixture = await prepareFixture();
    const client = stateClient();
    await assert.rejects(
      () =>
        runEphemeralLifecycle({
          context: fixture.context,
          client,
          admissionBytes: fixture.bytes,
          admissionSha256: fixture.sha256,
          artifactId: ARTIFACT_ID,
          now: NOW,
          runnerTemp: fixture.runnerTemp,
          resolveChildUri() {
            return childUri();
          },
          apply() {
            const err = new Error(`stopped ${CANARY_URI}`);
            err.cleanupState = state;
            throw err;
          },
        }),
      state === "cancelled" ? /ephemeral lifecycle apply cancelled/ : /ephemeral lifecycle apply failed/,
    );
    assert.equal(client.calls.filter((call) => call.method === "deleteBranch").length, 1);
    assert.equal(client.calls.some((call) => call.method === "resetPassword"), false);
    const file = join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-${state}-${ATTEMPT}.json`);
    const other = join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-${state === "failure" ? "cancelled" : "failure"}-${ATTEMPT}.json`);
    const text = readFileSync(file, "utf8");
    assert.equal(JSON.parse(text).outcome, state);
    assert.equal(JSON.parse(text).phase, "NORMAL_APPLY");
    assertNoCanary(text);
    assert.equal(existsSync(other), false);
    assert.equal(existsSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
    const absence = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8"));
    assert.equal(absence.phase, "INNER_ABSENCE");
    assert.equal(absence.outcome, "deleted");
    assert.equal(absence.readbackStatus, 404);
  }

  const falsy = await prepareFixture();
  const falsyClient = stateClient();
  await assert.rejects(
    () =>
      runEphemeralLifecycle({
        context: falsy.context,
        client: falsyClient,
        admissionBytes: falsy.bytes,
        admissionSha256: falsy.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
        runnerTemp: falsy.runnerTemp,
        resolveChildUri() {
          return childUri();
        },
        apply() {
          throw undefined;
        },
      }),
    /ephemeral lifecycle apply failed/,
  );
  assert.equal(falsyClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  const falsyFailure = JSON.parse(
    readFileSync(join(falsy.runnerTemp, "production-rehearsal", "receipts", `inner-failure-${ATTEMPT}.json`), "utf8"),
  );
  assert.equal(falsyFailure.outcome, "failure");
  assert.equal(falsyFailure.phase, "NORMAL_APPLY");
  const falsyAbsence = JSON.parse(
    readFileSync(join(falsy.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8"),
  );
  assert.equal(falsyAbsence.outcome, "deleted");
  assert.equal(falsyAbsence.phase, "INNER_ABSENCE");
});

test("cleanup deletes every admitted attempt and refuses parent, protected, preexisting, and foreign rows", async () => {
  const current = await prepareFixture(ATTEMPT);
  const older = await prepareFixture("1");
  const client = stateClient();
  client.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  client.seed(childRow(CHILD2_ID, ownedChildName(RUN_ID, "1")), childEndpoint(CHILD2_ENDPOINT, CHILD2_ID));
  const cleaned = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client,
    runnerTemp: current.runnerTemp,
    admissions: [
      { bytes: current.bytes, sha256: current.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } },
      { bytes: older.bytes, sha256: older.sha256, artifactId: "1000", createdReceipt: { childId: CHILD2_ID } },
    ],
  });
  assert.equal(cleaned.phase, "OUTER_ABSENCE");
  assert.equal(cleaned.liveProof, false);
  assert.equal(cleaned.rehearsalPassed, false);
  assert.deepEqual(
    cleaned.results.map((row) => row.outcome),
    ["deleted", "deleted"],
  );
  assert.deepEqual(
    client.calls.filter((call) => call.method === "deleteBranch").map((call) => call.id),
    [CHILD2_ID, CHILD_ID],
  );
  assert.equal(client.calls.some((call) => call.method === "resetPassword"), false);
  assert.equal(client.calls.some((call) => call.method === "connectionUri"), false);

  const absent = await prepareFixture();
  const absentClient = stateClient();
  const absentResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: absentClient,
    runnerTemp: absent.runnerTemp,
    admissions: [{ bytes: absent.bytes, sha256: absent.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(absentResult.results[0].outcome, "already-absent");
  assert.equal(absentResult.results[0].phase, "OUTER_ABSENCE");
  assert.equal(absentResult.results[0].deleteStatus, null);
  assert.equal(absentResult.results[0].readbackStatus, 404);
  assert.equal(absentClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(absentClient.calls.some((call) => call.method === "getBranch" && call.id === CHILD_ID), true);

  async function refuse(id, pattern) {
    const fixture = await prepareFixture();
    const refused = stateClient();
    refused.rename(id, { name: ownedChildName(RUN_ID, ATTEMPT) });
    await assert.rejects(
      () =>
        cleanupAdmissions({
          context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
          client: refused,
          runnerTemp: fixture.runnerTemp,
          admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
        }),
      pattern,
    );
    assert.equal(refused.calls.some((call) => call.method === "deleteBranch"), false);
  }
  await refuse(PARENT_ID, /cleanup refused the parent branch/);
  await refuse(SIBLING_ID, /cleanup refused a preexisting branch/);

  const protectedChild = await prepareFixture();
  const protectedClient = stateClient();
  protectedClient.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT), { protected: true }),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: protectedClient,
        runnerTemp: protectedChild.runnerTemp,
        admissions: [{ bytes: protectedChild.bytes, sha256: protectedChild.sha256, artifactId: ARTIFACT_ID }],
      }),
    /cleanup refused a protected branch/,
  );
  assert.equal(protectedClient.calls.some((call) => call.method === "deleteBranch"), false);

  const foreign = await prepareFixture();
  const foreignClient = stateClient();
  foreignClient.seed(childRow("br-foreign-owned01", "prod-rehearsal/other-owner/9/1"), childEndpoint("ep-foreign-owned001", "br-foreign-owned01"));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: foreignClient,
        runnerTemp: foreign.runnerTemp,
        admissions: [{ bytes: foreign.bytes, sha256: foreign.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(existsSync(join(foreign.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal(foreignClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(foreignClient.calls.some((call) => call.method === "getBranch"), false);
  assert.equal((await foreignClient.getBranch("br-foreign-owned01")).status, 200);
});

test("cleanup reconciles a lost delete once and does not repeat an accepted delete", async () => {
  const fixture = await prepareFixture();
  const lost = stateClient({
    onDelete(id, ctx) {
      if (ctx.deletes === 1) throw new Error(`lost ${CANARY_URI}`);
      const index = ctx.branches.findIndex((item) => item.id === id);
      ctx.branches.splice(index, 1);
      delete ctx.endpoints[id];
      return { status: 200, body: {} };
    },
  });
  lost.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const lostResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: lost,
    runnerTemp: fixture.runnerTemp,
    admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
  });
  assert.equal(lostResult.results[0].outcome, "deleted");
  assert.equal(lostResult.results[0].deleteStatus, 200);
  assert.equal(lostResult.results[0].readbackStatus, 404);
  assert.equal(lost.calls.filter((call) => call.method === "deleteBranch").length, 2);

  const accepted = await prepareFixture();
  const stuck = stateClient({
    onGet() {
      return { status: 200, body: { branch: { id: CHILD_ID, project_id: PROJECT_ID, name: ownedChildName(RUN_ID, ATTEMPT), parent_id: PARENT_ID, default: false, protected: false } } };
    },
  });
  stuck.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: stuck,
        runnerTemp: accepted.runnerTemp,
        admissions: [{ bytes: accepted.bytes, sha256: accepted.sha256, artifactId: ARTIFACT_ID }],
      }),
    /cleanup target readback is unresolved/,
  );
  assert.equal(stuck.calls.filter((call) => call.method === "deleteBranch").length, 1);

  const future = await prepareFixture("4");
  const futureClient = stateClient();
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal", runAttempt: ATTEMPT }),
        client: futureClient,
        runnerTemp: future.runnerTemp,
        admissions: [{ bytes: future.bytes, sha256: future.sha256, artifactId: ARTIFACT_ID }],
      }),
    /admission provenance refused/,
  );
  assert.equal(futureClient.calls.length, 0);

  const unresolved = await prepareFixture();
  const extra = stateClient();
  extra.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  extra.seed(childRow(CHILD2_ID, ownedChildName(RUN_ID, "1")), childEndpoint(CHILD2_ENDPOINT, CHILD2_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: extra,
        runnerTemp: unresolved.runnerTemp,
        admissions: [{ bytes: unresolved.bytes, sha256: unresolved.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.deepEqual(
    extra.calls.filter((call) => call.method === "deleteBranch").map((call) => call.id),
    [CHILD_ID],
  );
});

test("missing admission evidence is not a boolean noop", async () => {
  assert.equal(
    classifyMissingAdmission({
      admissionUpload: { conclusion: "failure", artifactId: null },
      createStep: { conclusion: "skipped", started: false },
    }),
    "provably-never-admitted",
  );
  assert.equal(classifyMissingAdmission({ noop: true }), "possible-creation");
  assert.equal(classifyMissingAdmission({ uploaded: false }), "possible-creation");
  assert.equal(classifyMissingAdmission({ attested: false }), "possible-creation");
  assert.equal(
    classifyMissingAdmission({
      admissionUpload: { conclusion: "success", artifactId: ARTIFACT_ID },
      createStep: { conclusion: "unknown", started: true },
    }),
    "possible-creation",
  );
  const calls = [];
  const fetchImpl = async () => {
    calls.push("fetch");
    throw new Error("real fetch called");
  };
  const runnerTemp = trackTemp("stage1b-missing-");
  const downloads = join(runnerTemp, "production-rehearsal", "downloads");
  mkdirSync(downloads, { recursive: true });
  writeFileSync(
    join(downloads, "producer-evidence.json"),
    `${JSON.stringify({
      admissionUpload: { conclusion: "failure", artifactId: null },
      createStep: { conclusion: "skipped", started: false },
    })}\n`,
  );
  const neverAdmitted = await runCleanupCli(
    cliEnv({
      GITHUB_JOB: "cleanup-ephemeral-rehearsal",
      RUNNER_TEMP: runnerTemp,
      NEON_API_KEY: CANARY_KEY,
    }),
    { fetchImpl, checkoutDir: repo.dir },
  );
  assert.equal(neverAdmitted.outcome, "provably-never-admitted");
  assert.equal(neverAdmitted.liveProof, false);
  assert.equal(neverAdmitted.rehearsalPassed, false);
  assert.equal(calls.length, 0);
  const receipt = readFileSync(join(runnerTemp, "production-rehearsal", "receipts", "outer-never-admitted.json"), "utf8");
  assertNoCanary(receipt);

  const unresolvedTemp = trackTemp("stage1b-unknown-");
  mkdirSync(join(unresolvedTemp, "production-rehearsal", "downloads"), { recursive: true });
  await assert.rejects(
    () =>
      runCleanupCli(
        cliEnv({
          GITHUB_JOB: "cleanup-ephemeral-rehearsal",
          RUNNER_TEMP: unresolvedTemp,
          NEON_API_KEY: CANARY_KEY,
        }),
        { fetchImpl, checkoutDir: repo.dir },
      ),
    /cleanup admission is unresolved/,
  );
  assert.equal(calls.length, 0);
  const unresolvedReceipt = readFileSync(join(unresolvedTemp, "production-rehearsal", "receipts", "outer-unresolved.json"), "utf8");
  assert.equal(JSON.parse(unresolvedReceipt).outcome, "possible-creation");
  assertNoCanary(unresolvedReceipt);
  assert.equal(assertStrictCleanupContext(baseContext({ job: "cleanup-ephemeral-rehearsal" })).job, "cleanup-ephemeral-rehearsal");
});

test("bindChildUri follows driver user and database and refuses nested connectionString and crossed selectors", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const created = await createAttestedChild({
    context: fixture.context,
    client,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
  });
  const callsBefore = client.calls.length;
  async function accept(uri) {
    const bound = await bindChildUri({
      context: fixture.context,
      attestation: created,
      resolveChildUri() {
        return uri;
      },
    });
    assert.equal(bound.phase, "URI_BOUND");
    assert.equal(bound.database, "neondb");
    assert.equal(bound.role, "neondb_owner");
    assert.equal(bound.endpointId, CHILD_ENDPOINT);
    assert.equal(bound.projectId, PROJECT_ID);
  }
  await accept(childUri());
  await accept(`${childUri()}?user=neondb_owner`);
  // Query database= is not an effective override. pg-connection-string
  // keeps the path database, so this must not be recorded as a finding.
  await accept(`${childUri()}?database=different_database`);
  await accept(`${childUri()}?options=${encodeURIComponent(`endpoint=${CHILD_ENDPOINT}`)}`);
  await accept(`${childUri()}?options=${encodeURIComponent(`project=${PROJECT_ID}`)}`);
  await accept(`${childUri()}?options=${encodeURIComponent(`endpoint=${CHILD_ENDPOINT} project=${PROJECT_ID}`)}`);

  const nested = `postgresql://other_role:${CANARY_PASSWORD}@ep-foreign-fixture.us-east-2.aws.neon.tech/other_db`;
  const refused = [
    `${childUri()}?user=different_role`,
    `${childUri()}?options=${encodeURIComponent(`endpoint=${PROJECT_ID}`)}`,
    `${childUri()}?options=${encodeURIComponent(`project=${CHILD_ENDPOINT}`)}`,
    `${childUri()}?connectionString=${encodeURIComponent(nested)}`,
    `postgresql://neondb_owner:${CANARY_PASSWORD}@${CHILD_HOST}/other_db`,
  ];
  for (const uri of refused) {
    await assert.rejects(
      () => bindChildUri({
        context: fixture.context,
        attestation: created,
        resolveChildUri() {
          return uri;
        },
      }),
      (err) => {
        assert.equal(err.message, "child uri binding refused");
        assert.equal(err.message.includes(CANARY_PASSWORD), false);
        assert.equal(err.message.includes("other_role"), false);
        assert.equal(err.message.includes("ep-foreign-fixture"), false);
        return true;
      },
      uri.slice(0, 80),
    );
  }
  const applyCalls = [];
  const lifecycleClient = stateClient();
  await assert.rejects(
    () => runEphemeralLifecycle({
      context: fixture.context,
      client: lifecycleClient,
      admissionBytes: fixture.bytes,
      admissionSha256: fixture.sha256,
      artifactId: ARTIFACT_ID,
      now: NOW,
      runnerTemp: fixture.runnerTemp,
      resolveChildUri() {
        return `${childUri()}?connectionString=${encodeURIComponent(nested)}`;
      },
      apply() {
        applyCalls.push("apply");
      },
    }),
    /child uri binding refused/,
  );
  assert.equal(applyCalls.length, 0);
  assert.equal(lifecycleClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal(lifecycleClient.calls.some((call) => call.method === "connectionUri"), false);
  assert.equal(client.calls.length, callsBefore);
});

test("cleanup absence requires a fresh GET 404 and complete id and name inventory absence", async () => {
  const persisted = await prepareFixture();
  const persistClient = stateClient({
    onDelete() {
      return { status: 404, body: {} };
    },
  });
  persistClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () => cleanupAdmissions({
      context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
      client: persistClient,
      runnerTemp: persisted.runnerTemp,
      admissions: [{ bytes: persisted.bytes, sha256: persisted.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
    }),
    (err) => err instanceof Error && err.message === "cleanup target readback is unresolved",
  );
  assert.equal(persistClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  const stillThere = await persistClient.getBranch(CHILD_ID);
  assert.equal(stillThere.status, 200);
  assert.equal(existsSync(join(persisted.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);

  const lostGone = await prepareFixture();
  const lostClient = stateClient({
    onDelete(id, ctx) {
      const index = ctx.branches.findIndex((item) => item.id === id);
      ctx.branches.splice(index, 1);
      delete ctx.endpoints[id];
      throw new Error("fixture transport response lost");
    },
  });
  lostClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const lostResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: lostClient,
    runnerTemp: lostGone.runnerTemp,
    admissions: [{ bytes: lostGone.bytes, sha256: lostGone.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(lostResult.results[0].outcome, "lost-delete-reconciled-absent");
  assert.equal(lostResult.results[0].phase, "OUTER_ABSENCE");
  assert.equal(lostResult.results[0].deleteStatus, null);
  assert.equal(lostResult.results[0].readbackStatus, 404);
  assert.equal(lostClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  const lostDeleteAt = lostClient.calls.findIndex((call) => call.method === "deleteBranch");
  const lostGets = lostClient.calls.filter((call, index) => index > lostDeleteAt && call.method === "getBranch" && call.id === CHILD_ID);
  assert.equal(lostGets.length >= 1, true);
  const lostRead = await lostClient.getBranch(CHILD_ID);
  assert.equal(lostRead.status, 404);

  const deletedBy404 = await prepareFixture();
  const goneClient = stateClient({
    onDelete(id, ctx) {
      const index = ctx.branches.findIndex((item) => item.id === id);
      ctx.branches.splice(index, 1);
      delete ctx.endpoints[id];
      return { status: 404, body: {} };
    },
  });
  goneClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const goneResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: goneClient,
    runnerTemp: deletedBy404.runnerTemp,
    admissions: [{ bytes: deletedBy404.bytes, sha256: deletedBy404.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(goneResult.results[0].outcome, "delete-not-found");
  assert.equal(goneResult.results[0].deleteStatus, 404);
  assert.equal(goneResult.results[0].readbackStatus, 404);
  assert.equal((await goneClient.getBranch(CHILD_ID)).status, 404);

  const normal = await prepareFixture();
  const normalClient = stateClient();
  normalClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const normalResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: normalClient,
    runnerTemp: normal.runnerTemp,
    admissions: [{ bytes: normal.bytes, sha256: normal.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(normalResult.results[0].outcome, "deleted");
  assert.equal(normalResult.results[0].deleteStatus, 200);
  assert.equal(normalResult.results[0].readbackStatus, 404);
  assert.equal((await normalClient.getBranch(CHILD_ID)).status, 404);
  const normalReceipt = readFileSync(join(normal.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`), "utf8");
  assert.equal(JSON.parse(normalReceipt).phase, "OUTER_ABSENCE");
  assertNoCanary(normalReceipt);

  const unknown = await prepareFixture();
  const unknownClient = stateClient();
  const unknownResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: unknownClient,
    runnerTemp: unknown.runnerTemp,
    admissions: [{ bytes: unknown.bytes, sha256: unknown.sha256, artifactId: ARTIFACT_ID }],
  });
  assert.equal(unknownResult.results[0].outcome, "unresolved");
  assert.equal(unknownResult.results[0].childId, null);
  assert.equal(unknownResult.results[0].deleteStatus, null);
  assert.equal(unknownResult.results[0].readbackStatus, null);
  assert.equal(unknownClient.calls.some((call) => call.method === "getBranch"), false);
  assert.equal(unknownClient.calls.some((call) => call.method === "deleteBranch"), false);

  const late = await prepareFixture();
  const lateClient = stateClient();
  let lateLists = 0;
  const lateList = lateClient.listBranches.bind(lateClient);
  lateClient.listBranches = async () => {
    lateLists += 1;
    if (lateLists === 2) {
      lateClient.seed(
        childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)),
        childEndpoint(CHILD_ENDPOINT, CHILD_ID),
      );
    }
    return lateList();
  };
  const lateResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: lateClient,
    runnerTemp: late.runnerTemp,
    admissions: [{ bytes: late.bytes, sha256: late.sha256, artifactId: ARTIFACT_ID }],
  });
  assert.equal(lateResult.results[0].outcome, "deleted");
  assert.equal(lateResult.results[0].childId, CHILD_ID);
  assert.equal(lateResult.results[0].readbackStatus, 404);
  assert.equal(lateClient.calls.filter((call) => call.method === "deleteBranch").length, 1);

  const unadmitted = await prepareFixture();
  const unadmittedClient = stateClient();
  unadmittedClient.seed(childRow(CHILD2_ID, ownedChildName(RUN_ID, "1")), childEndpoint(CHILD2_ENDPOINT, CHILD2_ID));
  await assert.rejects(
    () => cleanupAdmissions({
      context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
      client: unadmittedClient,
      runnerTemp: unadmitted.runnerTemp,
      admissions: [{ bytes: unadmitted.bytes, sha256: unadmitted.sha256, artifactId: ARTIFACT_ID }],
    }),
    /owned child remains unresolved/,
  );
  assert.equal((await unadmittedClient.getBranch(CHILD2_ID)).status, 200);
});

test("inner cleanup stays on the producer job and outer absence requires the cleanup job", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const context = fixture.context;
  assert.equal(context.job, "apply-production-migrations");
  const result = await runEphemeralLifecycle({
    context,
    client,
    admissionBytes: fixture.bytes,
    admissionSha256: fixture.sha256,
    artifactId: ARTIFACT_ID,
    now: NOW,
    runnerTemp: fixture.runnerTemp,
    resolveChildUri() {
      return childUri();
    },
    apply() {},
  });
  assert.equal(context.job, "apply-production-migrations");
  assert.equal(result.phase, "INNER_ABSENCE");
  const names = readdirSync(join(fixture.runnerTemp, "production-rehearsal", "receipts"));
  assert.equal(names.includes(`inner-absence-${ATTEMPT}.json`), true);
  assert.equal(names.some((name) => name.startsWith("outer-absence-")), false);
  const inner = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(inner.phase, "INNER_ABSENCE");
  assert.equal(inner.outcome, "deleted");
  assert.equal(inner.readbackStatus, 404);

  const producerCleanup = await prepareFixture();
  const producerClient = stateClient();
  producerClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () => cleanupAdmissions({
      context: baseContext({ job: "apply-production-migrations" }),
      client: producerClient,
      runnerTemp: producerCleanup.runnerTemp,
      admissions: [{ bytes: producerCleanup.bytes, sha256: producerCleanup.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
    }),
    /strict context refused: job/,
  );
  assert.equal(producerClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(existsSync(join(producerCleanup.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);

  const outer = await prepareFixture();
  const outerClient = stateClient();
  outerClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const outerResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: outerClient,
    runnerTemp: outer.runnerTemp,
    admissions: [{ bytes: outer.bytes, sha256: outer.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(outerResult.phase, "OUTER_ABSENCE");
  assert.equal(outerResult.results[0].outcome, "deleted");
  assert.equal(outerResult.results[0].readbackStatus, 404);
  const outerNames = readdirSync(join(outer.runnerTemp, "production-rehearsal", "receipts"));
  assert.equal(outerNames.includes(`outer-absence-${ATTEMPT}.json`), true);
  assert.equal(outerNames.some((name) => name.startsWith("inner-absence-")), false);
  const outerReceipt = JSON.parse(readFileSync(join(outer.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(outerReceipt.phase, "OUTER_ABSENCE");
  assert.equal(outerReceipt.readbackStatus, 404);
});

test("git object directory resolves for a clone and a linked worktree", () => {
  const cloneObjects = sourceGitObjectsDir(SOURCE_ROOT);
  assert.equal(statSync(cloneObjects).isDirectory(), true);
  const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: SOURCE_ROOT,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  assert.equal(head, sourceHead);

  const parent = trackTemp("stage1b-worktree-");
  const clone = join(parent, "clone");
  execFileSync("git", ["clone", "--shared", "--no-checkout", "--", SOURCE_ROOT, clone], {
    stdio: "pipe",
    env: gitEnv,
  });
  const linked = join(parent, "linked");
  git(clone, ["worktree", "add", "--detach", "--no-checkout", linked, head]);
  const gitMeta = readFileSync(join(linked, ".git"), "utf8");
  assert.match(gitMeta, /^gitdir: /);
  assert.equal(existsSync(join(linked, ".git", "objects")), false);
  const objects = sourceGitObjectsDir(linked);
  assert.equal(statSync(objects).isDirectory(), true);
  const dir = trackTemp("stage1b-wt-alt-");
  git(dir, ["init", "-q"]);
  mkdirSync(join(dir, ".git", "objects", "info"), { recursive: true });
  writeFileSync(join(dir, ".git", "objects", "info", "alternates"), `${objects}\n`);
  git(dir, ["sparse-checkout", "init", "--cone"]);
  git(dir, ["sparse-checkout", "set", "config"]);
  git(dir, ["checkout", "--detach", head]);
  const checked = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  const checkedAuthor = execFileSync("git", ["log", "-1", "--format=%ae"], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
  assert.equal(checked, head);
  assert.equal(checkedAuthor.includes("stage1a@example.com"), false);
});

function cliEnv(overrides = {}) {
  return {
    PATH: process.env.PATH ?? "",
    PRODUCTION_MIGRATE_EPHEMERAL_REHEARSAL: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REPOSITORY: "The-AIE/conference-os",
    GITHUB_WORKFLOW_REF:
      "The-AIE/conference-os/.github/workflows/production-migrate.yml@refs/heads/main",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: repo.head,
    GITHUB_JOB: "apply-production-migrations",
    GITHUB_RUN_ID: RUN_ID,
    GITHUB_RUN_ATTEMPT: ATTEMPT,
    PRODUCTION_MIGRATE_INSTALL: "conference-os-ata",
    PRODUCTION_MIGRATE_REHEARSAL_TARGET: "",
    ...overrides,
  };
}

const METADATA_REPO_ID = "515151";
const METADATA_TOKEN = "metadata-job-token-canary";
const METADATA_SIGNED_URL = "https://codeload.example.invalid/archive.zip?token=metadata-job-token-canary";
const ZIP_WRITER = `
import base64, json, sys, zipfile
spec = json.load(open(sys.argv[1], encoding="utf8"))
archive = zipfile.ZipFile(sys.argv[2], "w")
for entry in spec["entries"]:
    info = zipfile.ZipInfo(entry["name"])
    info.create_system = 3
    if "external" in entry:
        info.external_attr = entry["external"]
    data = base64.b64decode(entry["b64"]) if entry.get("b64") else b""
    if entry.get("repeat"):
        data = data * int(entry["repeat"])
    kind = zipfile.ZIP_DEFLATED if entry.get("deflate") else zipfile.ZIP_STORED
    archive.writestr(info, data, compress_type=kind)
archive.close()
`;
const ZIP_INSPECTOR = `
import json, sys, zipfile
archive = zipfile.ZipFile(sys.argv[1])
rows = []
for info in archive.infolist():
    rows.append({
        "name": info.filename,
        "dir": info.is_dir(),
        "encrypted": bool(info.flag_bits & 1),
        "mode": (info.external_attr >> 16) & 0o170000,
        "size": info.file_size,
    })
sys.stdout.write(json.dumps(rows))
`;

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function metadataStep(name, conclusion, startedAt = "2026-11-07T14:54:04Z") {
  return {
    name,
    status: "completed",
    conclusion,
    number: 1,
    started_at: startedAt,
    completed_at: startedAt,
  };
}

function producerJob(attempt, upload, apply, startedAt = "2026-11-07T14:54:04Z") {
  return {
    id: 7000 + Number(attempt),
    run_id: Number(RUN_ID),
    workflow_name: "production-migrate",
    head_branch: "main",
    run_attempt: Number(attempt),
    head_sha: repo.head,
    name: "Apply production migrations",
    steps: [
      metadataStep("Prepare ephemeral production rehearsal", "success", startedAt),
      metadataStep("Upload ephemeral production rehearsal admission", upload, startedAt),
      metadataStep("Apply production migrations", apply, startedAt),
    ],
    password: CANARY_PASSWORD,
  };
}

function cleanupJob() {
  return {
    id: 8999,
    run_id: Number(RUN_ID),
    workflow_name: "production-migrate",
    head_branch: "main",
    run_attempt: Number(ATTEMPT),
    head_sha: repo.head,
    name: "Cleanup ephemeral production rehearsal",
    steps: [
      {
        name: "Checkout",
        number: 1,
        status: "completed",
        conclusion: "success",
        started_at: "2026-11-07T17:00:00Z",
        completed_at: "2026-11-07T17:00:01Z",
      },
      {
        name: "Authenticate admission provenance",
        number: 2,
        status: "in_progress",
        conclusion: null,
        started_at: "2026-11-07T17:00:02Z",
        completed_at: null,
      },
    ],
  };
}

function runPython(args, options = {}) {
  try {
    return execFileSync("python3", args, { stdio: "pipe", ...options });
  } catch (err) {
    if (err != null && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      throw new Error("python3 is required because production-rehearsal-guard.mjs reads zip entries with python3");
    }
    throw err;
  }
}

function writeZip(entries) {
  const dir = mkdtempSync(join(tmpdir(), "stage2b-zip-"));
  repos.push({ dir });
  const spec = join(dir, "spec.json");
  const zip = join(dir, "fixture.zip");
  writeFileSync(spec, JSON.stringify({ entries }));
  runPython(["-c", ZIP_WRITER, spec, zip]);
  return { dir, zip, bytes: readFileSync(zip) };
}

function inspectZip(zipPath) {
  return JSON.parse(runPython(["-c", ZIP_INSPECTOR, zipPath], { encoding: "utf8" }));
}

function markEncrypted(zipPath) {
  runPython(["-c", `
import struct, sys
path = sys.argv[1]
data = bytearray(open(path, "rb").read())
index = 0
while index + 30 <= len(data):
    signature = bytes(data[index:index + 4])
    if signature == b"PK\\x03\\x04":
        flags = struct.unpack_from("<H", data, index + 6)[0] | 1
        struct.pack_into("<H", data, index + 6, flags)
        name_len, extra_len = struct.unpack_from("<HH", data, index + 26)
        comp = struct.unpack_from("<I", data, index + 18)[0]
        index += 30 + name_len + extra_len + comp
        continue
    if signature == b"PK\\x01\\x02":
        flags = struct.unpack_from("<H", data, index + 8)[0] | 1
        struct.pack_into("<H", data, index + 8, flags)
        index += 4
        continue
    index += 1
open(path, "wb").write(data)
`, zipPath], { stdio: "pipe" });
}

function receiptArtifact(attempt, id, zipBytes) {
  return {
    id: Number(id),
    name: `production-rehearsal-receipts-${RUN_ID}-${attempt}`,
    size_in_bytes: zipBytes.length,
    expired: false,
    digest: `sha256:${sha256Hex(zipBytes)}`,
    workflow_run: {
      id: Number(RUN_ID),
      repository_id: Number(METADATA_REPO_ID),
      head_repository_id: Number(METADATA_REPO_ID),
      head_branch: "main",
      head_sha: repo.head,
    },
    archive_download_url: METADATA_SIGNED_URL,
    password: CANARY_PASSWORD,
  };
}

function innerAbsenceZip(attempt, childId, extraNames = []) {
  const body = {
    kind: "production-rehearsal-receipt",
    phase: "INNER_ABSENCE",
    outcome: childId == null ? "unresolved" : "deleted",
    liveProof: false,
    repository: POLICY.repository,
    sha: repo.head,
    runId: RUN_ID,
    runAttempt: attempt,
    childId,
    deleteStatus: childId == null ? null : 204,
    readbackStatus: childId == null ? null : 404,
  };
  const json = Buffer.from(`${JSON.stringify(body)}\n`, "utf8");
  const entries = [
    { name: `inner-absence-${attempt}.json`, b64: json.toString("base64") },
    ...extraNames.map((name) => ({ name, b64: Buffer.from("{}\n", "utf8").toString("base64") })),
  ];
  return { json, zip: writeZip(entries).bytes };
}

function admissionArtifact(attempt, id, zipBytes) {
  return {
    id: Number(id),
    name: `production-rehearsal-admission-${RUN_ID}-${attempt}`,
    size_in_bytes: zipBytes.length,
    expired: false,
    digest: `sha256:${sha256Hex(zipBytes)}`,
    workflow_run: {
      id: Number(RUN_ID),
      repository_id: Number(METADATA_REPO_ID),
      head_repository_id: Number(METADATA_REPO_ID),
      head_branch: "main",
      head_sha: repo.head,
    },
    archive_download_url: METADATA_SIGNED_URL,
    password: CANARY_PASSWORD,
  };
}

function githubRepository(id = Number(METADATA_REPO_ID), fullName = "The-AIE/conference-os") {
  return { id, full_name: fullName };
}

function metadataRun(overrides = {}) {
  return {
    id: Number(RUN_ID),
    run_attempt: Number(ATTEMPT),
    workflow_id: 77,
    event: "workflow_dispatch",
    head_sha: repo.head,
    head_branch: "main",
    path: ".github/workflows/production-migrate.yml",
    repository: githubRepository(),
    head_repository: githubRepository(),
    password: CANARY_PASSWORD,
    connection_uri: CANARY_URI,
    ...overrides,
  };
}

function pageOf(items, page, total = items.length) {
  const start = (page - 1) * 100;
  return { total, slice: items.slice(start, start + 100) };
}

function metadataEnv(runnerTemp, overrides = {}) {
  const values = cliEnv({
    GITHUB_JOB: "cleanup-ephemeral-rehearsal",
    GH_TOKEN: METADATA_TOKEN,
    RUNNER_TEMP: runnerTemp,
    NEON_API_KEY: CANARY_KEY,
    ...overrides,
  });
  const reads = [];
  return {
    reads,
    env: new Proxy(values, {
      get(target, prop, receiver) {
        if (prop === "NEON_API_KEY") reads.push(String(prop));
        return Reflect.get(target, prop, receiver);
      },
    }),
  };
}

function assertTreeHasNoSecrets(root) {
  if (!existsSync(root)) return;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) {
        pending.push(path);
        continue;
      }
      const text = readFileSync(path, "utf8");
      assertNoCanary(text);
      assert.equal(text.includes(METADATA_TOKEN), false);
      assert.equal(text.includes(METADATA_SIGNED_URL), false);
      assert.equal(text.includes("SELECT "), false);
      assert.equal(text.includes("NEON_API_KEY"), false);
    }
  }
}

function downloadNames(runnerTemp) {
  const dir = join(runnerTemp, "production-rehearsal", "downloads");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/**
 * @param {{ artifacts?: Array<Record<string, unknown>>, jobs?: Array<Record<string, unknown>>, run?: Record<string, unknown>, repoId?: string | number, repoFullName?: string, omitRepoFullName?: boolean, zips?: Map<string, Buffer>, artifactItems?: Array<Record<string, unknown>>, jobItems?: Array<Record<string, unknown>>, artifactTotal?: number, jobTotal?: number }} spec
 */
function metadataService(spec) {
  const calls = [];
  const zips = spec.zips ?? new Map();
  const request = async ({ route, accept }) => {
    calls.push({ route, accept });
    if (route === "repos/The-AIE/conference-os") {
      /** @type {Record<string, unknown>} */
      const repository = {
        id: Number(spec.repoId ?? METADATA_REPO_ID),
        password: CANARY_PASSWORD,
        connection_uri: CANARY_URI,
      };
      if (spec.omitRepoFullName !== true) {
        repository.full_name = spec.repoFullName ?? "The-AIE/conference-os";
      }
      return Buffer.from(JSON.stringify(repository));
    }
    const runMatch = /^repos\/The-AIE\/conference-os\/actions\/runs\/([^/]+)$/.exec(route);
    if (runMatch != null) {
      return Buffer.from(JSON.stringify(spec.run ?? metadataRun()));
    }
    const artifactPage = /^repos\/The-AIE\/conference-os\/actions\/runs\/[^/]+\/artifacts\?per_page=100&page=(\d+)$/.exec(route);
    if (artifactPage != null) {
      const items = spec.artifactItems ?? spec.artifacts ?? [];
      const page = pageOf(items, Number(artifactPage[1]), spec.artifactTotal);
      return Buffer.from(JSON.stringify({ total_count: page.total, artifacts: page.slice, password: CANARY_PASSWORD }));
    }
    const jobPage = /^repos\/The-AIE\/conference-os\/actions\/runs\/[^/]+\/jobs\?filter=all&per_page=100&page=(\d+)$/.exec(route);
    if (jobPage != null) {
      const items = spec.jobItems ?? spec.jobs ?? [];
      const page = pageOf(items, Number(jobPage[1]), spec.jobTotal);
      return Buffer.from(JSON.stringify({ total_count: page.total, jobs: page.slice, password: CANARY_PASSWORD }));
    }
    const zipMatch = /^repos\/The-AIE\/conference-os\/actions\/artifacts\/([1-9][0-9]{0,18})\/zip$/.exec(route);
    if (zipMatch != null) {
      const body = zips.get(zipMatch[1]);
      if (body == null) throw new Error(`missing zip ${zipMatch[1]} ${CANARY_URI}`);
      return body;
    }
    throw new Error(`unexpected route ${route} ${CANARY_URI} ${METADATA_TOKEN}`);
  };
  return { calls, request };
}

async function packagedAdmission(attempt) {
  const fixture = await prepareFixture(attempt);
  const json = Buffer.from(fixture.bytes, "utf8");
  const packed = writeZip([{ name: `admission-${attempt}.json`, b64: json.toString("base64") }]);
  const inspected = inspectZip(packed.zip);
  assert.deepEqual(inspected.map((row) => row.name), [`admission-${attempt}.json`]);
  assert.equal(inspected[0].encrypted, false);
  assert.equal(inspected[0].dir, false);
  assert.notEqual(inspected[0].mode, 0o120000);
  return {
    attempt,
    json,
    jsonSha: sha256Hex(json),
    zip: packed.bytes,
    zipSha: sha256Hex(packed.bytes),
    id: attempt === "1" ? "13578520065" : "13578520066",
  };
}

test("keyless preflight stages current and previous admissions only after digest and zip checks", async () => {
  const previous = await packagedAdmission("1");
  const current = await packagedAdmission(ATTEMPT);
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-ready-"));
  repos.push({ dir: runnerTemp });
  const downloads = join(runnerTemp, "production-rehearsal", "downloads");
  const zips = new Map([
    [previous.id, previous.zip],
    [current.id, current.zip],
  ]);
  const activeCleanup = cleanupJob();
  assert.equal(activeCleanup.steps.some((step) => step.status === "in_progress" && step.conclusion === null), true);
  assert.equal(metadataRun().repository.full_name, "The-AIE/conference-os");
  assert.equal(metadataRun().repository.id, Number(METADATA_REPO_ID));
  assert.equal(metadataRun().head_repository.full_name, "The-AIE/conference-os");
  assert.equal(metadataRun().head_repository.id, Number(METADATA_REPO_ID));
  const service = metadataService({
    artifacts: [
      { id: 50, name: "actions-log" },
      admissionArtifact(previous.attempt, previous.id, previous.zip),
      admissionArtifact(current.attempt, current.id, current.zip),
    ],
    jobs: [
      producerJob("1", "success", "success"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "success", "failure"),
      activeCleanup,
    ],
    zips,
  });
  let zipFetches = 0;
  const wrapped = async (request) => {
    if (request.route.endsWith("/zip")) {
      zipFetches += 1;
      assert.deepEqual(downloadNames(runnerTemp), []);
      const transport = join(runnerTemp, "production-rehearsal", "transport");
      if (existsSync(transport)) {
        assert.equal(transport.endsWith("/transport"), true);
        assert.equal(downloadNames(runnerTemp).some((name) => name.endsWith(".zip")), false);
      }
    }
    return service.request(request);
  };
  const guarded = metadataEnv(runnerTemp);
  const fetches = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    fetches.push(args);
    throw new Error("real fetch called");
  };
  try {
    const ready = await stageKeylessAdmissionProvenance(guarded.env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: wrapped,
      repository: "evil/other",
      runId: "999999",
      archiveUrl: METADATA_SIGNED_URL,
      projectId: "proj-caller",
    });
    assert.equal(ready.ready, true);
    assert.equal(ready.liveProof, false);
    assert.equal(ready.rehearsalPassed, false);
    assert.equal(ready.neonCleanup, false);
    assert.equal(ready.migrationApplied, false);
    assert.equal(ready.rollout, false);
    assert.equal(ready.outcome, "admissions-staged");
    assert.equal(ready.repository, "The-AIE/conference-os");
    assert.equal(ready.repositoryId, METADATA_REPO_ID);
    assert.equal(ready.sha, repo.head);
    assert.equal(ready.runId, RUN_ID);
    assert.deepEqual(
      ready.artifacts.map((row) => row.id),
      [previous.id, current.id],
    );
    assert.deepEqual(downloadNames(runnerTemp), [
      "admission-1.artifact.json",
      "admission-1.json",
      "admission-3.artifact.json",
      "admission-3.json",
    ]);
    for (const packed of [previous, current]) {
      const admissionPath = join(downloads, `admission-${packed.attempt}.json`);
      const sidecar = JSON.parse(readFileSync(join(downloads, `admission-${packed.attempt}.artifact.json`), "utf8"));
      assert.equal(readFileSync(admissionPath).equals(packed.json), true);
      assert.equal(sha256Hex(readFileSync(admissionPath)), packed.jsonSha);
      assert.equal(sidecar.sha256, packed.jsonSha);
      assert.notEqual(sidecar.sha256, packed.zipSha);
      assert.equal(sidecar.artifactId, packed.id);
      assert.equal(sidecar.digest, `sha256:${packed.zipSha}`);
      assert.equal(sidecar.name, `production-rehearsal-admission-${RUN_ID}-${packed.attempt}`);
      const stagedAdmission = JSON.parse(readFileSync(admissionPath, "utf8"));
      assert.equal(stagedAdmission.identity.runAttempt, packed.attempt);
      assert.equal(stagedAdmission.artifact.fileName, `admission-${packed.attempt}.json`);
      assert.equal(stagedAdmission.artifact.name, sidecar.name);
      assert.equal(Object.hasOwn(sidecar, "archive_download_url"), false);
      assert.equal(Object.hasOwn(sidecar, "liveProof"), false);
    }
    assert.equal(existsSync(join(downloads, "producer-evidence.json")), false);
    assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "transport")), false);
    assert.equal(guarded.reads.length, 0);
    assert.equal(fetches.length, 0);
    assert.equal(zipFetches, 2);
    assert.deepEqual(service.calls.map((call) => call.route), [
      "repos/The-AIE/conference-os",
      `repos/The-AIE/conference-os/actions/runs/${RUN_ID}`,
      `repos/The-AIE/conference-os/actions/runs/${RUN_ID}/artifacts?per_page=100&page=1`,
      `repos/The-AIE/conference-os/actions/runs/${RUN_ID}/jobs?filter=all&per_page=100&page=1`,
      `repos/The-AIE/conference-os/actions/artifacts/${previous.id}/zip`,
      `repos/The-AIE/conference-os/actions/artifacts/${current.id}/zip`,
    ]);
    assert.equal(service.calls.some((call) => call.route.includes("evil") || call.route.includes("999999")), false);
    assertTreeHasNoSecrets(join(runnerTemp, "production-rehearsal"));
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("keyless preflight records never-admitted only from real upload failure and skipped apply", async () => {
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-never-"));
  repos.push({ dir: runnerTemp });
  const service = metadataService({
    artifacts: [{ id: 50, name: "actions-log" }],
    jobs: [
      producerJob("1", "failure", "skipped", "2026-11-07T14:54:04Z"),
      producerJob("2", "failure", "skipped", null),
      producerJob(ATTEMPT, "failure", "skipped", "2026-11-07T14:54:04Z"),
      cleanupJob(),
    ],
  });
  const guarded = metadataEnv(runnerTemp);
  const fetches = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches.push("fetch");
    throw new Error("real fetch called");
  };
  try {
    const ready = await stageKeylessAdmissionProvenance(guarded.env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: service.request,
    });
    assert.equal(ready.outcome, "provably-never-admitted");
    assert.equal(ready.liveProof, false);
    assert.equal(ready.neonCleanup, false);
    assert.equal(ready.artifacts.length, 0);
    assert.equal(service.calls.some((call) => call.route.endsWith("/zip")), false);
    const evidencePath = join(runnerTemp, "production-rehearsal", "downloads", "producer-evidence.json");
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
    assert.equal(evidence.createStep.started, false);
    assert.equal(evidence.createStep.conclusion, "skipped");
    assert.equal(evidence.admissionUpload.conclusion, "failure");
    assert.equal(evidence.admissionUpload.artifactId, null);
    assert.equal(evidence.attempts.length, 3);
    assert.equal(evidence.attempts.every((row) => row.applyStarted === false), true);
    assert.equal(classifyMissingAdmission(evidence), "provably-never-admitted");
    const cleaned = await runCleanupCli(guarded.env, {
      checkoutDir: repo.dir,
      fetchImpl: async () => {
        fetches.push("neon");
        throw new Error("neon fetch called");
      },
    });
    assert.equal(cleaned.outcome, "provably-never-admitted");
    assert.equal(cleaned.liveProof, false);
    assert.equal(fetches.length, 0);
    assert.equal(guarded.reads.length, 0);
    assertTreeHasNoSecrets(join(runnerTemp, "production-rehearsal"));
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("keyless preflight refuses bad provenance, archives, pagination, and secrets before staging", async () => {
  const current = await packagedAdmission(ATTEMPT);
  const runnerFor = () => {
    const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-refuse-"));
    repos.push({ dir: runnerTemp });
    return runnerTemp;
  };
  const narrowJobs = [
    producerJob("1", "failure", "skipped"),
    producerJob("2", "failure", "skipped"),
    producerJob(ATTEMPT, "success", "success"),
  ];
  async function refuse(spec, message, { zip = false } = {}) {
    const runnerTemp = runnerFor();
    const service = metadataService(spec);
    const guarded = metadataEnv(runnerTemp);
    const seenDuringZip = [];
    const request = async (call) => {
      if (call.route.endsWith("/zip")) seenDuringZip.push(downloadNames(runnerTemp).join(","));
      return service.request(call);
    };
    await assert.rejects(
      () => stageKeylessAdmissionProvenance(guarded.env, {
        checkoutDir: repo.dir,
        commandLookup: () => true,
        githubRequest: request,
      }),
      (err) => {
        assert.equal(err.message, message);
        assertNoCanary(err.message);
        assert.equal(err.message.includes(METADATA_TOKEN), false);
        assert.equal(err.message.includes("http"), false);
        return true;
      },
    );
    assert.equal(service.calls.some((call) => call.route.endsWith("/zip")), zip);
    assert.equal(downloadNames(runnerTemp).some((name) => name.startsWith("admission-")), false);
    assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "downloads", "producer-evidence.json")), false);
    assert.equal(guarded.reads.length, 0);
    assert.equal(seenDuringZip.every((names) => names === ""), true);
    return service;
  }

  const goodZip = new Map([[current.id, current.zip]]);
  const goodArtifacts = [admissionArtifact(ATTEMPT, current.id, current.zip)];
  await refuse({ run: metadataRun({ event: "push" }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  await refuse({ run: metadataRun({ path: ".github/workflows/other.yml" }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  await refuse({ run: metadataRun({ head_sha: "0123456789abcdef0123456789abcdef01234567" }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  await refuse({ run: metadataRun({ id: 999 }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  await refuse({ run: metadataRun({ head_branch: "release" }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  await refuse({ run: metadataRun({ repository: undefined }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "github metadata is malformed");
  await refuse({
    run: metadataRun({ repository: { id: 42, full_name: "The-AIE/conference-os" } }),
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  await refuse({
    run: metadataRun({ repository: { id: Number(METADATA_REPO_ID), full_name: "foreign/other" } }),
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  await refuse({
    run: metadataRun({ repository: { id: Number(METADATA_REPO_ID) } }),
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "github metadata is malformed");
  await refuse({ run: metadataRun({ head_repository: undefined }), artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "github metadata is malformed");
  await refuse({
    run: metadataRun({ head_repository: { id: 43, full_name: "The-AIE/conference-os" } }),
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  await refuse({
    run: metadataRun({ head_repository: { id: Number(METADATA_REPO_ID), full_name: "foreign/other" } }),
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  await refuse({
    repoId: 4242,
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  await refuse({ omitRepoFullName: true, artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip }, "github metadata is malformed");
  await refuse({
    repoFullName: "foreign/other",
    artifacts: goodArtifacts,
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");

  const wrongRepo = admissionArtifact(ATTEMPT, current.id, current.zip);
  wrongRepo.workflow_run.repository_id = 42;
  await refuse({ artifacts: [wrongRepo], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const wrongHeadRepo = admissionArtifact(ATTEMPT, current.id, current.zip);
  wrongHeadRepo.workflow_run.head_repository_id = 43;
  await refuse({ artifacts: [wrongHeadRepo], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const wrongSource = admissionArtifact(ATTEMPT, current.id, current.zip);
  wrongSource.workflow_run.head_sha = "0123456789abcdef0123456789abcdef01234567";
  await refuse({ artifacts: [wrongSource], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const expired = admissionArtifact(ATTEMPT, current.id, current.zip);
  expired.expired = true;
  await refuse({ artifacts: [expired], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const badDigest = admissionArtifact(ATTEMPT, current.id, current.zip);
  badDigest.digest = "sha256:not-a-digest";
  await refuse({ artifacts: [badDigest], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const future = admissionArtifact(ATTEMPT, current.id, current.zip);
  future.name = `production-rehearsal-admission-${RUN_ID}-9`;
  await refuse({ artifacts: [future], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const otherRun = admissionArtifact(ATTEMPT, current.id, current.zip);
  otherRun.name = "production-rehearsal-admission-999-1";
  await refuse({ artifacts: [otherRun], jobs: narrowJobs, zips: goodZip }, "artifact provenance refused");
  const duplicate = admissionArtifact(ATTEMPT, "13578520067", current.zip);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, current.zip), duplicate],
    jobs: narrowJobs,
    zips: goodZip,
  }, "artifact provenance refused");
  const tooBig = admissionArtifact(ATTEMPT, current.id, current.zip);
  tooBig.size_in_bytes = 1_000_001;
  await refuse({ artifacts: [tooBig], jobs: narrowJobs, zips: goodZip }, "artifact archive is too large");

  const mismatched = Buffer.from(current.zip);
  const mismatchArtifact = admissionArtifact(ATTEMPT, current.id, mismatched);
  mismatchArtifact.digest = `sha256:${"ab".repeat(32)}`;
  await refuse({
    artifacts: [mismatchArtifact],
    jobs: narrowJobs,
    zips: new Map([[current.id, mismatched]]),
  }, "artifact digest mismatch", { zip: true });

  const extra = writeZip([
    { name: `admission-${ATTEMPT}.json`, b64: current.json.toString("base64") },
    { name: "notes.txt", b64: Buffer.from("extra").toString("base64") },
  ]);
  assert.equal(inspectZip(extra.zip).length, 2);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, extra.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, extra.bytes]]),
  }, "artifact archive entry is refused", { zip: true });

  const link = writeZip([{
    name: `admission-${ATTEMPT}.json`,
    b64: current.json.toString("base64"),
    external: (0o120777 << 16) >>> 0,
  }]);
  assert.equal(inspectZip(link.zip)[0].mode, 0o120000);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, link.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, link.bytes]]),
  }, "artifact archive entry is refused", { zip: true });

  const encrypted = writeZip([{ name: `admission-${ATTEMPT}.json`, b64: current.json.toString("base64") }]);
  markEncrypted(encrypted.zip);
  encrypted.bytes = readFileSync(encrypted.zip);
  assert.equal(inspectZip(encrypted.zip)[0].encrypted, true);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, encrypted.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, encrypted.bytes]]),
  }, "artifact archive entry is refused", { zip: true });

  const traversal = writeZip([{ name: "../admission-3.json", b64: current.json.toString("base64") }]);
  assert.equal(inspectZip(traversal.zip)[0].name.includes(".."), true);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, traversal.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, traversal.bytes]]),
  }, "artifact archive entry is refused", { zip: true });

  const oversized = writeZip([{
    name: `admission-${ATTEMPT}.json`,
    b64: Buffer.from("0").toString("base64"),
    repeat: 1_000_001,
    deflate: true,
  }]);
  const oversizedInfo = inspectZip(oversized.zip);
  assert.equal(oversizedInfo[0].size > 1_000_000, true);
  assert.equal(oversized.bytes.length <= 1_000_000, true);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, oversized.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, oversized.bytes]]),
  }, "artifact archive is too large", { zip: true });

  const canaryZip = writeZip([{
    name: `admission-${ATTEMPT}.json`,
    b64: Buffer.from(`{"password":"${CANARY_PASSWORD}","uri":"${CANARY_URI}"}\n`).toString("base64"),
  }]);
  await refuse({
    artifacts: [admissionArtifact(ATTEMPT, current.id, canaryZip.bytes)],
    jobs: narrowJobs,
    zips: new Map([[current.id, canaryZip.bytes]]),
  }, "admission bytes are missing", { zip: true });

  const fillers = Array.from({ length: 150 }, (_unused, index) => ({ id: index + 1, name: `log-${index + 1}` }));
  const serviceRepeat = metadataService({
    artifactItems: fillers.slice(0, 100),
    artifactTotal: 150,
    jobs: narrowJobs,
  });
  const repeatRunner = runnerFor();
  const original = serviceRepeat.request;
  let repeatPage = 0;
  serviceRepeat.request = async (call) => {
    if (call.route.includes("/artifacts?")) {
      repeatPage += 1;
      if (repeatPage === 2) {
        return Buffer.from(JSON.stringify({
          total_count: 150,
          artifacts: fillers.slice(0, 100),
          password: CANARY_PASSWORD,
        }));
      }
    }
    return original(call);
  };
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(repeatRunner).env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: serviceRepeat.request,
    }),
    (err) => err.message === "github metadata is repeated",
  );

  await refuse({
    artifactItems: Array.from({ length: 150 }, (_unused, index) => ({ id: index + 1, name: `log-${index + 1}` })),
    artifactTotal: 250,
    jobs: narrowJobs,
  }, "github metadata is partial");
  const capRunner = runnerFor();
  let capPages = 0;
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(capRunner).env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: async ({ route }) => {
        if (route === "repos/The-AIE/conference-os") {
          return Buffer.from(JSON.stringify({ id: Number(METADATA_REPO_ID), full_name: "The-AIE/conference-os" }));
        }
        if (route.endsWith(`/actions/runs/${RUN_ID}`)) return Buffer.from(JSON.stringify(metadataRun()));
        if (route.includes("/artifacts?")) {
          capPages += 1;
          const start = (capPages - 1) * 100;
          const artifacts = Array.from({ length: 100 }, (_unused, index) => ({ id: start + index + 1, name: `log-${start + index + 1}` }));
          return Buffer.from(JSON.stringify({ total_count: 6000, artifacts }));
        }
        throw new Error(`unexpected ${route} ${CANARY_URI}`);
      },
    }),
    (err) => err.message === "github metadata is partial" && !err.message.includes(CANARY_URI),
  );
  assert.equal(capPages, 50);
  assert.equal(downloadNames(capRunner).length, 0);
  await refuse({ artifacts: [{ id: "bad", name: "log" }], jobs: narrowJobs }, "github metadata is malformed");

  await refuse({
    artifacts: [],
    jobs: [producerJob(ATTEMPT, "failure", "skipped"), cleanupJob()],
  }, "artifact provenance is unresolved");
  await refuse({
    artifacts: [],
    jobs: [producerJob("1", "skipped", "skipped"), producerJob("2", "failure", "skipped"), producerJob(ATTEMPT, "failure", "skipped")],
  }, "artifact provenance is unresolved");
  await refuse({
    artifacts: [],
    jobs: [producerJob("1", "success", "skipped"), producerJob("2", "failure", "skipped"), producerJob(ATTEMPT, "failure", "skipped")],
  }, "artifact provenance is unresolved");
  await refuse({
    artifacts: [],
    jobs: [
      producerJob("1", "failure", "success", null),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "failure", "skipped"),
    ],
  }, "artifact provenance is unresolved");
  const unnamed = producerJob(ATTEMPT, "failure", "skipped");
  unnamed.name = "apply-production-migrations";
  await refuse({
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), producerJob("2", "failure", "skipped"), unnamed],
  }, "artifact provenance is unresolved");
  await refuse({
    artifacts: goodArtifacts,
    jobs: [producerJob("1", "failure", "skipped"), producerJob("2", "failure", "skipped"), producerJob(ATTEMPT, "failure", "skipped")],
    zips: goodZip,
  }, "artifact provenance is unresolved");
  const brokenProducer = producerJob(ATTEMPT, "success", "success");
  brokenProducer.steps[1].status = "in_progress";
  brokenProducer.steps[1].conclusion = null;
  brokenProducer.steps[1].completed_at = null;
  await refuse({
    artifacts: goodArtifacts,
    jobs: [
      producerJob("1", "failure", "skipped"),
      producerJob("2", "failure", "skipped"),
      brokenProducer,
      cleanupJob(),
    ],
    zips: goodZip,
  }, "github metadata is malformed");
  const foreignCleanup = cleanupJob();
  foreignCleanup.head_sha = "0123456789abcdef0123456789abcdef01234567";
  await refuse({
    artifacts: [],
    jobs: [
      producerJob("1", "failure", "skipped"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "failure", "skipped"),
      foreignCleanup,
    ],
  }, "artifact provenance refused");

  const earlyRunner = runnerFor();
  const early = metadataService({ artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(cliEnv({
      GITHUB_JOB: "cleanup-ephemeral-rehearsal",
      GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
      RUNNER_TEMP: earlyRunner,
      GH_TOKEN: METADATA_TOKEN,
    }), { checkoutDir: repo.dir, commandLookup: () => true, githubRequest: early.request }),
    (err) => err.message === "strict context refused: checkout head",
  );
  assert.equal(early.calls.length, 0);
  const noTokenRunner = runnerFor();
  const noToken = metadataService({ artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(cliEnv({
      GITHUB_JOB: "cleanup-ephemeral-rehearsal",
      RUNNER_TEMP: noTokenRunner,
    }), { checkoutDir: repo.dir, commandLookup: () => true, githubRequest: noToken.request }),
    (err) => err.message === "github token is missing",
  );
  assert.equal(noToken.calls.length, 0);
  const missingToken = metadataEnv(runnerFor(), { GH_TOKEN: "" });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(missingToken.env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: async () => Buffer.from("{}"),
    }),
    (err) => err.message === "github token is missing",
  );
  const leaked = metadataEnv(runnerFor());
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(leaked.env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: async () => {
        throw new Error(`boom ${CANARY_URI} ${METADATA_TOKEN} ${METADATA_SIGNED_URL}`);
      },
    }),
    (err) => {
      assert.equal(err.message, "github metadata request failed");
      assertNoCanary(err.message);
      assert.equal(err.message.includes(METADATA_TOKEN), false);
      return true;
    },
  );
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(runnerFor()).env, {
      checkoutDir: repo.dir,
      commandLookup: (name) => name !== "gh",
      githubRequest: async () => {
        throw new Error("gh was called");
      },
    }),
    (err) => err.message === "github cli is missing",
  );

  const occupied = runnerFor();
  const kept = join(occupied, "production-rehearsal", "downloads", `admission-${ATTEMPT}.json`);
  mkdirSync(join(occupied, "production-rehearsal", "downloads"), { recursive: true });
  writeFileSync(kept, "keep\n");
  const occupiedService = metadataService({ artifacts: goodArtifacts, jobs: narrowJobs, zips: goodZip });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(occupied).env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: occupiedService.request,
    }),
    (err) => err.message === "artifact filename is not unique",
  );
  assert.equal(readFileSync(kept, "utf8"), "keep\n");
  assert.equal(existsSync(join(occupied, "production-rehearsal", "downloads", `admission-${ATTEMPT}.artifact.json`)), false);

  const attemptOne = await packagedAdmission("1");
  const crossedZip = writeZip([{ name: "admission-2.json", b64: attemptOne.json.toString("base64") }]);
  const crossedRunner = runnerFor();
  const crossedId = "13578520099";
  const crossedJobs = [
    producerJob("1", "success", "success"),
    producerJob("2", "success", "success"),
  ];
  const crossedArtifacts = [
    admissionArtifact("1", attemptOne.id, attemptOne.zip),
    admissionArtifact("2", crossedId, crossedZip.bytes),
  ];
  const seenNames = [];
  const crossed = metadataService({
    run: metadataRun({ run_attempt: 2 }),
    artifacts: crossedArtifacts,
    jobs: crossedJobs,
    zips: new Map([
      [attemptOne.id, attemptOne.zip],
      [crossedId, crossedZip.bytes],
    ]),
  });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(crossedRunner, { GITHUB_RUN_ATTEMPT: "2" }).env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: async (call) => {
        seenNames.push(downloadNames(crossedRunner).filter((name) => name.endsWith(".json")).join(","));
        return crossed.request(call);
      },
    }),
    (err) => {
      assert.equal(err.message, "artifact provenance refused");
      assertNoCanary(err.message);
      return true;
    },
  );
  assert.equal(crossed.calls.some((call) => call.route.endsWith("/zip")), true);
  assert.equal(downloadNames(crossedRunner).some((name) => name.endsWith(".json")), false);
  assert.equal(existsSync(join(crossedRunner, "production-rehearsal", "downloads", "producer-evidence.json")), false);
  assert.equal(seenNames.every((names) => names === ""), true);

  await assert.rejects(
    () => runCli(["provenance"], cliEnv(), {
      checkoutDir: repo.dir,
      fetchImpl: async () => {
        throw new Error("real fetch called");
      },
    }),
    /usage: production-rehearsal-guard\.mjs <prepare\|cleanup>/,
  );
});

test("default keyless client uses fixed gh routes and the job token env", async () => {
  const current = await packagedAdmission(ATTEMPT);
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-gh-"));
  repos.push({ dir: runnerTemp });
  const jobs = [
    producerJob("1", "failure", "skipped"),
    producerJob("2", "failure", "skipped"),
    producerJob(ATTEMPT, "success", "success"),
  ];
  const artifacts = [admissionArtifact(ATTEMPT, current.id, current.zip)];
  const seen = [];
  const spawnFile = (command, args, options) => {
    assert.equal(command, "gh");
    const route = args.at(-1);
    seen.push({ route, args, env: options.env });
    assert.equal(args.includes("--silent"), false);
    assert.equal(args.includes(METADATA_TOKEN), false);
    assert.deepEqual(args, ["api", "--method", "GET", "-H", "Accept: application/vnd.github+json", route]);
    assert.equal(options.env.GH_TOKEN, METADATA_TOKEN);
    assert.equal(options.env.NEON_API_KEY, undefined);
    assert.equal(options.env.DATABASE_URL, undefined);
    assert.equal(String(route).startsWith("repos/The-AIE/conference-os"), true);
    assert.equal(String(route).includes("http"), false);
    if (route.endsWith("/zip")) return current.zip;
    if (route === "repos/The-AIE/conference-os") {
      return Buffer.from(JSON.stringify({ id: Number(METADATA_REPO_ID), full_name: "The-AIE/conference-os" }));
    }
    if (route === `repos/The-AIE/conference-os/actions/runs/${RUN_ID}`) return Buffer.from(JSON.stringify(metadataRun()));
    if (String(route).includes("/artifacts?")) return Buffer.from(JSON.stringify({ total_count: 1, artifacts }));
    if (String(route).includes("/jobs?")) return Buffer.from(JSON.stringify({ total_count: jobs.length, jobs }));
    throw new Error("unexpected gh route");
  };
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    spawnFile,
  });
  assert.equal(ready.outcome, "admissions-staged");
  assert.deepEqual(seen.map((call) => call.route), [
    "repos/The-AIE/conference-os",
    `repos/The-AIE/conference-os/actions/runs/${RUN_ID}`,
    `repos/The-AIE/conference-os/actions/runs/${RUN_ID}/artifacts?per_page=100&page=1`,
    `repos/The-AIE/conference-os/actions/runs/${RUN_ID}/jobs?filter=all&per_page=100&page=1`,
    `repos/The-AIE/conference-os/actions/artifacts/${current.id}/zip`,
  ]);
  assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "gh-config")), false);
  assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "transport")), false);
  assert.equal(readFileSync(join(runnerTemp, "production-rehearsal", "downloads", `admission-${ATTEMPT}.json`)).equals(current.json), true);
});

/**
 * Cleanup job for one attempt. The authenticate step is still in progress,
 * so its conclusion is null, matching a job-only rerun that is running now.
 *
 * @param {string} attempt
 * @param {number} id
 */
function cleanupOnlyJob(attempt, id) {
  const job = cleanupJob();
  return {
    ...job,
    id,
    run_attempt: Number(attempt),
  };
}

test("prepare failure with a skipped upload and apply still stages an earlier admission", async () => {
  const previous = await packagedAdmission("1");
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-prepare-fail-"));
  repos.push({ dir: runnerTemp });
  const blocked = producerJob(ATTEMPT, "skipped", "skipped");
  blocked.steps[0].conclusion = "failure";
  assert.equal(blocked.steps[0].name, "Prepare ephemeral production rehearsal");
  const service = metadataService({
    artifacts: [
      { id: 50, name: "actions-log" },
      admissionArtifact(previous.attempt, previous.id, previous.zip),
    ],
    jobs: [
      producerJob("1", "success", "success"),
      producerJob("2", "failure", "skipped"),
      blocked,
      cleanupJob(),
    ],
    zips: new Map([[previous.id, previous.zip]]),
  });
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: service.request,
  });
  assert.equal(ready.outcome, "admissions-staged");
  assert.deepEqual(ready.artifacts.map((row) => row.attempt), ["1"]);
  assert.deepEqual(downloadNames(runnerTemp), ["admission-1.artifact.json", "admission-1.json"]);
  assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "downloads", "admission-3.json")), false);

  async function refuseAttempt(job, artifacts, zips) {
    const dir = mkdtempSync(join(tmpdir(), "stage2b-prepare-refuse-"));
    repos.push({ dir });
    await assert.rejects(
      () => stageKeylessAdmissionProvenance(metadataEnv(dir, { GITHUB_RUN_ATTEMPT: "1" }).env, {
        checkoutDir: repo.dir,
        commandLookup: () => true,
        githubRequest: metadataService({
          run: metadataRun({ run_attempt: 1 }),
          artifacts,
          jobs: [job],
          zips,
        }).request,
      }),
      (err) => err instanceof Error && err.message === "artifact provenance is unresolved",
    );
    assert.equal(downloadNames(dir).length, 0);
  }

  await refuseAttempt(producerJob("1", "skipped", "failure"), [], new Map());

  const applyStarted = producerJob("1", "skipped", "success");
  applyStarted.steps[0].conclusion = "failure";
  await refuseAttempt(applyStarted, [], new Map());

  const packed = await packagedAdmission("1");
  const withArtifact = producerJob("1", "skipped", "skipped");
  withArtifact.steps[0].conclusion = "failure";
  await refuseAttempt(
    withArtifact,
    [admissionArtifact("1", packed.id, packed.zip)],
    new Map([[packed.id, packed.zip]]),
  );

  const pendingPrepare = producerJob("1", "success", "skipped");
  pendingPrepare.steps[0].conclusion = "pending";
  await refuseAttempt(
    pendingPrepare,
    [admissionArtifact("1", packed.id, packed.zip)],
    new Map([[packed.id, packed.zip]]),
  );
});

test("refused expiry keeps the child id for inner cleanup", async () => {
  const fixture = await prepareFixture();
  const client = stateClient({
    onCreate(spec) {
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
            current_state: "init",
          },
        },
      };
    },
  });
  let applied = 0;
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
        return childUri();
      },
      apply() {
        applied += 1;
      },
    }),
    /create expiry does not match the request/,
  );
  assert.equal(applied, 0);
  assert.equal(client.calls.some((call) => call.method === "getBranch" && call.id === CHILD_ID), true);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
});

test("prepare failure with no uploaded admission is provably never admitted", async () => {
  assert.equal(classifyMissingAdmission({
    prepare: { conclusion: "failure" },
    admissionUpload: { conclusion: "skipped", artifactId: null },
    createStep: { conclusion: "skipped", started: false },
  }), "provably-never-admitted");
  assert.equal(classifyMissingAdmission({
    admissionUpload: { conclusion: "skipped", artifactId: null },
    createStep: { conclusion: "skipped", started: false },
  }), "possible-creation");

  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-prepare-only-"));
  repos.push({ dir: runnerTemp });
  const blocked = producerJob("1", "skipped", "skipped");
  blocked.steps[0].conclusion = "failure";
  assert.equal(blocked.steps[0].name, "Prepare ephemeral production rehearsal");
  const service = metadataService({
    run: metadataRun({ run_attempt: 1 }),
    artifacts: [{ id: 50, name: "actions-log" }],
    jobs: [blocked],
  });
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp, { GITHUB_RUN_ATTEMPT: "1" }).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: service.request,
  });
  assert.equal(ready.outcome, "provably-never-admitted");
  const evidence = JSON.parse(readFileSync(join(runnerTemp, "production-rehearsal", "downloads", "producer-evidence.json"), "utf8"));
  assert.equal(evidence.prepare.conclusion, "failure");
  assert.equal(evidence.admissionUpload.conclusion, "skipped");
  assert.equal(evidence.admissionUpload.artifactId, null);
  assert.equal(evidence.createStep.conclusion, "skipped");
  assert.equal(evidence.createStep.started, false);
  assert.equal(classifyMissingAdmission(evidence), "provably-never-admitted");

  const mixedTemp = mkdtempSync(join(tmpdir(), "stage2b-prepare-mixed-"));
  repos.push({ dir: mixedTemp });
  const prepareOnly = producerJob("1", "skipped", "skipped");
  prepareOnly.steps[0].conclusion = "failure";
  const mixed = metadataService({
    run: metadataRun({ run_attempt: 2 }),
    artifacts: [{ id: 50, name: "actions-log" }],
    jobs: [prepareOnly, producerJob("2", "failure", "skipped")],
  });
  const mixedReady = await stageKeylessAdmissionProvenance(metadataEnv(mixedTemp, { GITHUB_RUN_ATTEMPT: "2" }).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: mixed.request,
  });
  assert.equal(mixedReady.outcome, "provably-never-admitted");
  const mixedEvidence = JSON.parse(readFileSync(join(mixedTemp, "production-rehearsal", "downloads", "producer-evidence.json"), "utf8"));
  assert.equal(mixedEvidence.admissionUpload.conclusion, null);
  assert.equal(Object.hasOwn(mixedEvidence, "prepare"), false);
  assert.equal(classifyMissingAdmission(mixedEvidence), "provably-never-admitted");
});

test("a failed sidecar write rolls back the file it created and keeps a pre-existing one", async () => {
  const packed = await packagedAdmission("1");
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-sidecar-full-"));
  repos.push({ dir: runnerTemp });
  const downloadDir = join(runnerTemp, "production-rehearsal", "downloads");
  mkdirSync(downloadDir, { recursive: true });
  const kept = join(downloadDir, "kept-preexisting.txt");
  writeFileSync(kept, "keep\n");
  const zipPath = join(runnerTemp, "admission.zip");
  writeFileSync(zipPath, packed.zip);
  const scriptPath = join(runnerTemp, "sidecar-fail.mjs");
  const specPath = join(runnerTemp, "spec.json");
  const resultPath = join(runnerTemp, "result.json");
  writeFileSync(scriptPath, `
import { createRequire } from "node:module";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const real = require("node:fs");
const spec = JSON.parse(real.readFileSync(process.argv[2], "utf8"));
const sidecarFds = new Set();
mock.module("node:fs", {
  namedExports: {
    appendFileSync: real.appendFileSync,
    closeSync: real.closeSync,
    existsSync: real.existsSync,
    mkdirSync: real.mkdirSync,
    openSync(path, flags) {
      const fd = real.openSync(path, flags);
      if (String(path).endsWith(".artifact.json")) sidecarFds.add(fd);
      return fd;
    },
    readdirSync: real.readdirSync,
    readFileSync: real.readFileSync,
    rmSync: real.rmSync,
    unlinkSync: real.unlinkSync,
    writeFileSync: real.writeFileSync,
    writeSync(fd, buffer, offset, length, position) {
      if (!sidecarFds.has(fd)) return real.writeSync(fd, buffer, offset, length, position);
      const err = new Error("ENOSPC");
      err.code = "ENOSPC";
      throw err;
    },
  },
});
const loaded = await import(pathToFileURL(spec.modulePath).href);
const zip = real.readFileSync(spec.zipPath);
const request = async ({ route }) => {
  if (route === "repos/The-AIE/conference-os") {
    return Buffer.from(JSON.stringify({ id: Number(spec.repoId), full_name: "The-AIE/conference-os" }));
  }
  if (route === "repos/The-AIE/conference-os/actions/runs/" + spec.runId) {
    return Buffer.from(JSON.stringify(spec.run));
  }
  if (route.includes("/artifacts?")) {
    return Buffer.from(JSON.stringify({ total_count: 1, artifacts: [spec.artifact] }));
  }
  if (route.includes("/jobs?")) {
    return Buffer.from(JSON.stringify({ total_count: 1, jobs: [spec.job] }));
  }
  if (route.endsWith("/zip")) return zip;
  throw new Error("unexpected route " + route);
};
let message = "resolved";
try {
  await loaded.stageKeylessAdmissionProvenance(spec.env, {
    checkoutDir: spec.checkoutDir,
    commandLookup: () => true,
    githubRequest: request,
  });
} catch (err) {
  message = err instanceof Error ? err.message : "throw";
}
real.writeFileSync(spec.resultPath, JSON.stringify({
  message,
  names: real.readdirSync(spec.downloadDir).sort(),
}));
`);
  writeFileSync(specPath, JSON.stringify({
    modulePath: fileURLToPath(new URL("./production-rehearsal-guard.mjs", import.meta.url)),
    checkoutDir: repo.dir,
    runnerTemp,
    downloadDir,
    zipPath,
    resultPath,
    repoId: METADATA_REPO_ID,
    runId: RUN_ID,
    env: cliEnv({
      GITHUB_JOB: "cleanup-ephemeral-rehearsal",
      GH_TOKEN: METADATA_TOKEN,
      GITHUB_RUN_ATTEMPT: "1",
      RUNNER_TEMP: runnerTemp,
    }),
    run: metadataRun({ run_attempt: 1 }),
    artifact: admissionArtifact("1", packed.id, packed.zip),
    job: producerJob("1", "success", "success"),
  }));
  const child = spawnSync(process.execPath, ["--experimental-test-module-mocks", scriptPath, specPath], {
    encoding: "utf8",
    cwd: SOURCE_ROOT,
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  assert.equal(result.message, "artifact staging failed", JSON.stringify(result));
  assert.equal(result.names.includes("admission-1.artifact.json"), false, JSON.stringify(result.names));
  assert.equal(result.names.includes("admission-1.json"), false, JSON.stringify(result.names));
  assert.equal(result.names.includes("kept-preexisting.txt"), true);
  assert.equal(readFileSync(kept, "utf8"), "keep\n");
});

test("cleanup-only reruns keep earlier producer results without a new producer job", async () => {
  const runnerFor = () => {
    const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-rerun-"));
    repos.push({ dir: runnerTemp });
    return runnerTemp;
  };
  const neverRunner = runnerFor();
  const neverCleanup = cleanupOnlyJob("2", 9102);
  assert.equal(neverCleanup.steps[1].status, "in_progress");
  assert.equal(neverCleanup.steps[1].conclusion, null);
  const neverService = metadataService({
    run: metadataRun({ run_attempt: 2 }),
    artifacts: [{ id: 50, name: "actions-log" }],
    jobs: [producerJob("1", "failure", "skipped"), neverCleanup],
  });
  const neverReady = await stageKeylessAdmissionProvenance(metadataEnv(neverRunner, { GITHUB_RUN_ATTEMPT: "2" }).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: neverService.request,
  });
  assert.equal(neverReady.outcome, "provably-never-admitted");
  assert.equal(neverReady.liveProof, false);
  assert.equal(neverReady.neonCleanup, false);
  assert.equal(neverReady.migrationApplied, false);
  assert.equal(neverReady.artifacts.length, 0);
  assert.equal(neverService.calls.some((call) => call.route.endsWith("/zip")), false);
  const neverEvidence = JSON.parse(readFileSync(join(neverRunner, "production-rehearsal", "downloads", "producer-evidence.json"), "utf8"));
  assert.deepEqual(neverEvidence.attempts.map((row) => row.runAttempt), ["1"]);
  assert.equal(neverEvidence.attempts[0].uploadConclusion, "failure");
  assert.equal(neverEvidence.attempts[0].applyConclusion, "skipped");
  assert.equal(neverEvidence.attempts[0].applyStarted, false);
  assert.equal(neverEvidence.admissionUpload.conclusion, "failure");
  assert.equal(neverEvidence.admissionUpload.artifactId, null);
  assert.equal(neverEvidence.createStep.conclusion, "skipped");
  assert.equal(neverEvidence.createStep.started, false);
  assert.equal(classifyMissingAdmission(neverEvidence), "provably-never-admitted");
  assert.equal(JSON.stringify(neverEvidence).includes("\"runAttempt\":\"2\""), false);

  const admitted = await packagedAdmission("1");
  const stageRunner = runnerFor();
  const stageCleanup = cleanupOnlyJob("2", 9102);
  assert.equal(stageCleanup.steps.some((step) => step.conclusion === null && step.status === "in_progress"), true);
  const stageService = metadataService({
    run: metadataRun({ run_attempt: 2 }),
    artifacts: [
      { id: 50, name: "actions-log" },
      admissionArtifact("1", admitted.id, admitted.zip),
    ],
    jobs: [
      producerJob("1", "success", "failure"),
      stageCleanup,
    ],
    zips: new Map([[admitted.id, admitted.zip]]),
  });
  const staged = await stageKeylessAdmissionProvenance(metadataEnv(stageRunner, { GITHUB_RUN_ATTEMPT: "2" }).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: stageService.request,
    repository: "evil/other",
    runId: "999999",
  });
  assert.equal(staged.outcome, "admissions-staged");
  assert.equal(staged.liveProof, false);
  assert.equal(staged.neonCleanup, false);
  assert.deepEqual(staged.artifacts.map((row) => row.attempt), ["1"]);
  assert.deepEqual(downloadNames(stageRunner), ["admission-1.artifact.json", "admission-1.json"]);
  assert.equal(existsSync(join(stageRunner, "production-rehearsal", "downloads", "producer-evidence.json")), false);
  assert.equal(readFileSync(join(stageRunner, "production-rehearsal", "downloads", "admission-1.json")).equals(admitted.json), true);
  assert.equal(stageService.calls.some((call) => call.route.endsWith(`/artifacts/${admitted.id}/zip`)), true);
  assert.equal(stageService.calls.some((call) => call.route.includes("evil") || call.route.includes("999999")), false);

  const holeRunner = runnerFor();
  const holeService = metadataService({
    artifacts: [{ id: 50, name: "actions-log" }],
    jobs: [
      producerJob("1", "failure", "skipped"),
      cleanupOnlyJob("2", 9102),
      producerJob(ATTEMPT, "failure", "skipped"),
      cleanupJob(),
    ],
  });
  const hole = await stageKeylessAdmissionProvenance(metadataEnv(holeRunner).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: holeService.request,
  });
  assert.equal(hole.outcome, "provably-never-admitted");
  const holeEvidence = JSON.parse(readFileSync(join(holeRunner, "production-rehearsal", "downloads", "producer-evidence.json"), "utf8"));
  assert.deepEqual(holeEvidence.attempts.map((row) => row.runAttempt), ["1", "3"]);
  assert.equal(holeEvidence.attempts.every((row) => row.uploadConclusion === "failure" && row.applyStarted === false), true);
  assert.equal(classifyMissingAdmission(holeEvidence), "provably-never-admitted");
  assertTreeHasNoSecrets(join(neverRunner, "production-rehearsal"));
  assertTreeHasNoSecrets(join(stageRunner, "production-rehearsal"));
  assertTreeHasNoSecrets(join(holeRunner, "production-rehearsal"));
});

test("cleanup-only coverage refuses gaps, empty producers, and unbound artifacts", async () => {
  const runnerFor = () => {
    const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-rerun-refuse-"));
    repos.push({ dir: runnerTemp });
    return runnerTemp;
  };
  const admitted = await packagedAdmission("1");
  async function refuse(spec, message) {
    const runnerTemp = runnerFor();
    const service = metadataService(spec);
    await assert.rejects(
      () => stageKeylessAdmissionProvenance(metadataEnv(runnerTemp, {
        GITHUB_RUN_ATTEMPT: String(spec.run?.run_attempt ?? ATTEMPT),
      }).env, {
        checkoutDir: repo.dir,
        commandLookup: () => true,
        githubRequest: service.request,
      }),
      (err) => {
        assert.equal(err.message, message);
        assertNoCanary(err.message);
        return true;
      },
    );
    assert.equal(service.calls.some((call) => call.route.endsWith("/zip")), false);
    assert.equal(downloadNames(runnerTemp).some((name) => name.startsWith("admission-")), false);
    assert.equal(existsSync(join(runnerTemp, "production-rehearsal", "downloads", "producer-evidence.json")), false);
    return service;
  }

  const run2 = metadataRun({ run_attempt: 2 });
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped")],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), { ...cleanupOnlyJob("2", 9202), name: "Notify slack" }],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [cleanupOnlyJob("1", 9201), cleanupOnlyJob("2", 9202)],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [
      admissionArtifact("1", admitted.id, admitted.zip),
      admissionArtifact("2", "13578520077", admitted.zip),
    ],
    jobs: [producerJob("1", "success", "failure"), cleanupOnlyJob("2", 9202)],
    zips: new Map([[admitted.id, admitted.zip]]),
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "success", "failure"), cleanupOnlyJob("2", 9202)],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "cancelled", "skipped"), cleanupOnlyJob("2", 9202)],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "skipped", "skipped"), cleanupOnlyJob("2", 9202)],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), { ...cleanupOnlyJob("2", 9202), name: "cleanup-ephemeral-rehearsal" }],
  }, "artifact provenance is unresolved");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), cleanupOnlyJob("3", 9203)],
  }, "artifact provenance refused");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), { ...cleanupOnlyJob("2", 9202), head_sha: "0123456789abcdef0123456789abcdef01234567" }],
  }, "artifact provenance refused");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), { ...cleanupOnlyJob("2", 9202), workflow_name: "other-workflow" }],
  }, "artifact provenance refused");
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [
      producerJob("1", "failure", "skipped"),
      cleanupOnlyJob("2", 9202),
      cleanupOnlyJob("2", 9203),
    ],
  }, "artifact provenance is unresolved");
  const duplicatedProducer = producerJob("1", "failure", "skipped");
  duplicatedProducer.id = 7901;
  await refuse({
    run: run2,
    artifacts: [],
    jobs: [producerJob("1", "failure", "skipped"), duplicatedProducer, cleanupOnlyJob("2", 9202)],
  }, "artifact provenance is unresolved");
});

test("unknown id cleanup refuses a renamed or foreign fresh resource and does not delete it", async () => {
  const renamed = await prepareFixture();
  const renamedClient = stateClient();
  renamedClient.seed(
    childRow(CHILD_ID, "operator-renamed-admitted-child"),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: renamedClient,
        runnerTemp: renamed.runnerTemp,
        admissions: [{ bytes: renamed.bytes, sha256: renamed.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(renamedClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(renamedClient.calls.some((call) => call.method === "getBranch"), false);
  assert.equal(existsSync(join(renamed.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal((await renamedClient.getBranch(CHILD_ID)).status, 200);
  assert.equal((await renamedClient.getBranch(CHILD_ID)).body.branch.name, "operator-renamed-admitted-child");

  const known = await prepareFixture();
  const knownClient = stateClient();
  knownClient.seed(
    childRow(CHILD_ID, "operator-renamed-admitted-child"),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: knownClient,
        runnerTemp: known.runnerTemp,
        admissions: [{
          bytes: known.bytes,
          sha256: known.sha256,
          artifactId: ARTIFACT_ID,
          createdReceipt: { childId: CHILD_ID },
        }],
      }),
    /cleanup target is not the admitted child/,
  );
  assert.equal(knownClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(existsSync(join(known.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal((await knownClient.getBranch(CHILD_ID)).status, 200);

  const foreignBranch = await prepareFixture();
  const foreignBranchClient = stateClient();
  foreignBranchClient.seed(childRow("br-foreign-new0001", "side-notes"), childEndpoint("ep-foreign-new0001", "br-foreign-new0001"));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: foreignBranchClient,
        runnerTemp: foreignBranch.runnerTemp,
        admissions: [{ bytes: foreignBranch.bytes, sha256: foreignBranch.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(foreignBranchClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(existsSync(join(foreignBranch.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal((await foreignBranchClient.getBranch("br-foreign-new0001")).status, 200);

  const foreignEndpoint = await prepareFixture();
  const endpointBase = stateClient();
  const foreignEndpointClient = {
    ...endpointBase,
    async listEndpoints(branchId) {
      const page = await endpointBase.listEndpoints(branchId);
      if (branchId === PARENT_ID) {
        page.body.endpoints.push(endpoint({
          id: "ep-foreign-new0002",
          host: hostFor("ep-foreign-new0002"),
          branch_id: PARENT_ID,
        }));
      }
      return page;
    },
  };
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: foreignEndpointClient,
        runnerTemp: foreignEndpoint.runnerTemp,
        admissions: [{ bytes: foreignEndpoint.bytes, sha256: foreignEndpoint.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(endpointBase.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(existsSync(join(foreignEndpoint.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);

  const absent = await prepareFixture();
  const absentClient = stateClient();
  const absentResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: absentClient,
    runnerTemp: absent.runnerTemp,
    admissions: [{ bytes: absent.bytes, sha256: absent.sha256, artifactId: ARTIFACT_ID }],
  });
  assert.equal(absentResult.results[0].outcome, "unresolved");
  assert.equal(absentResult.results[0].phase, "OUTER_ABSENCE");
  assert.equal(absentResult.results[0].childId, null);
  assert.equal(absentResult.results[0].deleteStatus, null);
  assert.equal(absentResult.results[0].readbackStatus, null);
  assert.equal(absentClient.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(absentClient.calls.some((call) => call.method === "getBranch"), false);
  const absentReceipt = JSON.parse(readFileSync(join(absent.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(absentReceipt.outcome, "unresolved");
  assert.equal(absentReceipt.deleteStatus, null);
  assert.equal(absentReceipt.readbackStatus, null);
  assertNoCanary(JSON.stringify(absentReceipt));
});

test("actual fixed-origin DELETE 204 is reconciled by GET 404 and is not proof or a second delete", async () => {
  const { createFixedOriginClient } = await import("./neon-rehearsal-resources.mjs");

  const gone = await prepareFixture();
  let transportDeletes = 0;
  const goneTransport = createFixedOriginClient({
    apiKey: "fixture-not-real",
    projectId: PROJECT_ID,
    fetchImpl: async (url, init) => {
      assert.equal(init.method, "DELETE");
      assert.equal(new URL(url).pathname, `/api/v2/projects/${PROJECT_ID}/branches/${CHILD_ID}`);
      transportDeletes += 1;
      return { status: 204, text: async () => "" };
    },
  });
  const goneClient = stateClient({
    onDelete(id, ctx) {
      return goneTransport.deleteBranch(id).then((response) => {
        assert.equal(response.status, 204);
        assert.equal(response.body, null);
        const index = ctx.branches.findIndex((item) => item.id === id);
        ctx.branches.splice(index, 1);
        delete ctx.endpoints[id];
        return response;
      });
    },
  });
  goneClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  const goneResult = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client: goneClient,
    runnerTemp: gone.runnerTemp,
    admissions: [{ bytes: gone.bytes, sha256: gone.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
  });
  assert.equal(goneResult.results[0].outcome, "deleted");
  assert.equal(goneResult.results[0].phase, "OUTER_ABSENCE");
  assert.equal(goneResult.results[0].deleteStatus, 204);
  assert.equal(goneResult.results[0].readbackStatus, 404);
  assert.equal(goneResult.results[0].childId, CHILD_ID);
  assert.equal(transportDeletes, 1);
  assert.equal(goneClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal(goneClient.calls.some((call) => call.method === "awaitBranchAbsence"), false);
  assert.equal((await goneClient.getBranch(CHILD_ID)).status, 404);
  const goneReceipt = JSON.parse(readFileSync(join(gone.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(goneReceipt.deleteStatus, 204);
  assert.equal(goneReceipt.readbackStatus, 404);
  assert.equal(goneReceipt.deleteStatus === 200, false);
  assert.equal(goneReceipt.deleteStatus === 404, false);
  assertNoCanary(JSON.stringify(goneReceipt));

  const still = await prepareFixture();
  const stillClient = stateClient({
    onDelete() {
      return { status: 204, body: {} };
    },
  });
  stillClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: stillClient,
        runnerTemp: still.runnerTemp,
        admissions: [{ bytes: still.bytes, sha256: still.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
      }),
    /cleanup target readback is unresolved/,
  );
  assert.equal(stillClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal(existsSync(join(still.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal((await stillClient.getBranch(CHILD_ID)).status, 200);

  const noReadback = await prepareFixture();
  const noReadbackClient = stateClient({
    onDelete(id, ctx) {
      const index = ctx.branches.findIndex((item) => item.id === id);
      ctx.branches.splice(index, 1);
      delete ctx.endpoints[id];
      return { status: 204, body: {} };
    },
    onGet(id, branches) {
      const row = branches.find((item) => item.id === id);
      if (row == null) return { status: 409, body: {} };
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
          },
        },
      };
    },
  });
  noReadbackClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: noReadbackClient,
        runnerTemp: noReadback.runnerTemp,
        admissions: [{ bytes: noReadback.bytes, sha256: noReadback.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
      }),
    /cleanup target readback is unresolved/,
  );
  assert.equal(noReadbackClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal(noReadbackClient.calls.some((call) => call.method === "awaitBranchAbsence"), false);
  assert.equal(existsSync(join(noReadback.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);

  const branchLeft = await prepareFixture();
  let branchDeleted = false;
  const branchClient = stateClient({
    onDelete(_id, ctx) {
      branchDeleted = true;
      delete ctx.endpoints[CHILD_ID];
      return { status: 204, body: {} };
    },
    onGet(id, branches) {
      if (branchDeleted && id === CHILD_ID) return { status: 404, body: {} };
      const row = branches.find((item) => item.id === id);
      if (row == null) return { status: 404, body: {} };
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
          },
        },
      };
    },
  });
  branchClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: branchClient,
        runnerTemp: branchLeft.runnerTemp,
        admissions: [{ bytes: branchLeft.bytes, sha256: branchLeft.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
      }),
    /cleanup inventory still contains the child/,
  );
  assert.equal((await branchClient.listBranches()).body.branches.some((row) => row.id === CHILD_ID), true);
  assert.equal((await branchClient.listEndpoints(CHILD_ID)).body.endpoints.length, 0);

  const endpointLeft = await prepareFixture();
  let endpointDeleted = false;
  const endpointClient = stateClient({
    onDelete(id, ctx) {
      endpointDeleted = true;
      const index = ctx.branches.findIndex((item) => item.id === id);
      if (index >= 0) ctx.branches.splice(index, 1);
      return { status: 204, body: {} };
    },
    onGet(id, branches) {
      if (endpointDeleted && id === CHILD_ID) return { status: 404, body: {} };
      const row = branches.find((item) => item.id === id);
      if (row == null) return { status: 404, body: {} };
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
          },
        },
      };
    },
  });
  endpointClient.seed(childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)), childEndpoint(CHILD_ENDPOINT, CHILD_ID));
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: endpointClient,
        runnerTemp: endpointLeft.runnerTemp,
        admissions: [{ bytes: endpointLeft.bytes, sha256: endpointLeft.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } }],
      }),
    /cleanup inventory still contains the child/,
  );
  assert.equal(endpointClient.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal(endpointClient.calls.some((call) => call.method === "awaitBranchAbsence"), false);
  assert.equal(endpointClient.calls.some((call) => call.method === "listEndpoints" && call.branchId === CHILD_ID), true);
  assert.equal(existsSync(join(endpointLeft.runnerTemp, "production-rehearsal", "receipts", `outer-absence-${ATTEMPT}.json`)), false);
  assert.equal((await endpointClient.listBranches()).body.branches.some((row) => row.id === CHILD_ID), false);
  const endpointPage = await endpointClient.listEndpoints(CHILD_ID);
  assert.equal(endpointPage.body.endpoints.some((row) => row.id === CHILD_ENDPOINT), true);
});

function outerAbsencePath(runnerTemp, attempt) {
  return join(runnerTemp, "production-rehearsal", "receipts", `outer-absence-${attempt}.json`);
}

function admissionWithPriorIds(fixture, branchId, endpointId) {
  const admission = JSON.parse(fixture.bytes);
  admission.prior.branchIds = [...admission.prior.branchIds, branchId].sort();
  admission.prior.endpointIds = [...admission.prior.endpointIds, endpointId].sort();
  const bytes = `${JSON.stringify(admission)}\n`;
  return {
    ...fixture,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

test("stable same-run remnant stays unresolved and writes no outer absence file", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  client.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, "99")),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client,
        runnerTemp: fixture.runnerTemp,
        admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal(client.calls.some((call) => call.method === "getBranch"), false);
  assert.equal((await client.getBranch(CHILD_ID)).status, 200);
  assert.equal((await client.getBranch(CHILD_ID)).body.branch.name, ownedChildName(RUN_ID, "99"));
});

test("rename between inventories is not outer absence while the child id remains", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  client.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, "99")),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  const originalList = client.listBranches.bind(client);
  let lists = 0;
  client.listBranches = async () => {
    lists += 1;
    if (lists === 2) client.rename(CHILD_ID, { name: "operator-renamed-outside-run" });
    return originalList();
  };
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client,
        runnerTemp: fixture.runnerTemp,
        admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(lists, 2);
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal((await client.getBranch(CHILD_ID)).status, 200);
  assert.equal((await client.getBranch(CHILD_ID)).body.branch.name, "operator-renamed-outside-run");

  const earlier = await prepareFixture("1");
  const later = admissionWithPriorIds(await prepareFixture(ATTEMPT), CHILD_ID, CHILD_ENDPOINT);
  const raced = stateClient();
  raced.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, "99")),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  const racedList = raced.listBranches.bind(raced);
  let racedLists = 0;
  raced.listBranches = async () => {
    racedLists += 1;
    if (racedLists === 2) raced.rename(CHILD_ID, { name: "operator-renamed-outside-run" });
    return racedList();
  };
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client: raced,
        runnerTemp: earlier.runnerTemp,
        admissions: [
          { bytes: earlier.bytes, sha256: earlier.sha256, artifactId: "1000" },
          { bytes: later.bytes, sha256: later.sha256, artifactId: ARTIFACT_ID },
        ],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(racedLists >= 2, true);
  assert.equal(existsSync(outerAbsencePath(earlier.runnerTemp, "1")), false);
  assert.equal(existsSync(outerAbsencePath(earlier.runnerTemp, ATTEMPT)), false);
  assert.equal(raced.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal((await raced.getBranch(CHILD_ID)).status, 200);
  assert.equal((await raced.getBranch(CHILD_ID)).body.branch.name, "operator-renamed-outside-run");
});

test("a fresh branch that appears only in the final inventory is unresolved", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const originalList = client.listBranches.bind(client);
  let lists = 0;
  client.listBranches = async () => {
    lists += 1;
    if (lists === 2) {
      client.seed(
        childRow("br-fresh-final0001", "operator-appeared-outside-run"),
        childEndpoint("ep-fresh-final0001", "br-fresh-final0001"),
      );
    }
    return originalList();
  };
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client,
        runnerTemp: fixture.runnerTemp,
        admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(lists, 2);
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal((await client.getBranch("br-fresh-final0001")).status, 200);
});

test("a fresh endpoint that appears only in the final inventory is unresolved", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  const originalList = client.listBranches.bind(client);
  const originalEndpoints = client.listEndpoints.bind(client);
  let lists = 0;
  client.listBranches = async () => {
    lists += 1;
    return originalList();
  };
  client.listEndpoints = async (branchId) => {
    const page = await originalEndpoints(branchId);
    if (lists >= 2 && branchId === PARENT_ID) {
      page.body.endpoints.push(childEndpoint("ep-fresh-final0002", PARENT_ID));
    }
    return page;
  };
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
        client,
        runnerTemp: fixture.runnerTemp,
        admissions: [{ bytes: fixture.bytes, sha256: fixture.sha256, artifactId: ARTIFACT_ID }],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(lists, 2);
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal((await client.getBranch(PARENT_ID)).status, 200);
  assert.equal((await client.getBranch(PARENT_ID)).body.branch.name, "main");
});

test("multi-attempt cleanup deletes only the later exact name and writes both receipts after proof", async () => {
  const earlier = await prepareFixture("1");
  const later = await prepareFixture(ATTEMPT);
  const client = stateClient();
  client.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, ATTEMPT)),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  const cleaned = await cleanupAdmissions({
    context: baseContext({ job: "cleanup-ephemeral-rehearsal" }),
    client,
    runnerTemp: later.runnerTemp,
    admissions: [
      { bytes: later.bytes, sha256: later.sha256, artifactId: ARTIFACT_ID, createdReceipt: { childId: CHILD_ID } },
      { bytes: earlier.bytes, sha256: earlier.sha256, artifactId: "1000" },
    ],
  });
  assert.equal(cleaned.phase, "OUTER_ABSENCE");
  assert.equal(cleaned.liveProof, false);
  assert.equal(cleaned.rehearsalPassed, false);
  assert.deepEqual(
    cleaned.results.map((row) => ({ attempt: row.runAttempt, outcome: row.outcome, childId: row.childId })),
    [
      { attempt: "1", outcome: "unresolved", childId: null },
      { attempt: ATTEMPT, outcome: "deleted", childId: CHILD_ID },
    ],
  );
  assert.deepEqual(
    client.calls.filter((call) => call.method === "deleteBranch").map((call) => call.id),
    [CHILD_ID],
  );
  assert.equal((await client.getBranch(CHILD_ID)).status, 404);
  const listed = await client.listBranches();
  assert.equal(listed.body.branches.some((row) => row.id === CHILD_ID), false);
  const earlierReceipt = JSON.parse(readFileSync(outerAbsencePath(later.runnerTemp, "1"), "utf8"));
  const laterReceipt = JSON.parse(readFileSync(outerAbsencePath(later.runnerTemp, ATTEMPT), "utf8"));
  assert.equal(earlierReceipt.outcome, "unresolved");
  assert.equal(earlierReceipt.childId, null);
  assert.equal(earlierReceipt.deleteStatus, null);
  assert.equal(earlierReceipt.readbackStatus, null);
  assert.equal(laterReceipt.outcome, "deleted");
  assert.equal(laterReceipt.childId, CHILD_ID);
  assert.equal(laterReceipt.readbackStatus, 404);
});

test("failed attestation rename race writes unresolved inner absence and keeps the producer error", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  let failedAttestation = false;
  let cleanupLists = 0;
  const originalGet = client.getBranch.bind(client);
  const originalList = client.listBranches.bind(client);
  client.getBranch = async (id) => {
    if (id === CHILD_ID && !failedAttestation) {
      failedAttestation = true;
      client.rename(CHILD_ID, { name: ownedChildName(RUN_ID, "99") });
      return { status: 404, body: {} };
    }
    return originalGet(id);
  };
  client.listBranches = async () => {
    if (failedAttestation) {
      cleanupLists += 1;
      if (cleanupLists >= 2) client.rename(CHILD_ID, { name: "operator-renamed-outside-run" });
    }
    return originalList();
  };
  let applies = 0;
  await assert.rejects(
    () =>
      runEphemeralLifecycle({
        context: fixture.context,
        client,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
        runnerTemp: fixture.runnerTemp,
        resolveChildUri() {
          return childUri();
        },
        apply() {
          applies += 1;
        },
      }),
    (err) => {
      assert.equal(err.message, "child readback status refused");
      return true;
    },
  );
  assert.equal(applies, 0);
  assert.equal(cleanupLists, 2);
  assert.equal(client.calls.filter((call) => call.method === "deleteBranch").length, 0);
  const failure = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-failure-${ATTEMPT}.json`), "utf8"));
  assert.equal(failure.phase, "NORMAL_APPLY");
  assert.equal(failure.outcome, "failure");
  const absence = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(absence.phase, "INNER_ABSENCE");
  assert.equal(absence.outcome, "unresolved");
  assert.equal(absence.outcome === "already-absent", false);
  assert.equal(absence.outcome === "deleted", false);
  assert.equal(absence.childId, null);
  const readback = await client.getBranch(CHILD_ID);
  assert.equal(readback.status, 200);
  assert.equal(readback.body.branch.name, "operator-renamed-outside-run");
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
});

test("apply error keeps the producer failure when proven cleanup reaches GET 404 and inventory absence", async () => {
  const fixture = await prepareFixture();
  const client = stateClient();
  await assert.rejects(
    () =>
      runEphemeralLifecycle({
        context: fixture.context,
        client,
        admissionBytes: fixture.bytes,
        admissionSha256: fixture.sha256,
        artifactId: ARTIFACT_ID,
        now: NOW,
        runnerTemp: fixture.runnerTemp,
        resolveChildUri() {
          return childUri();
        },
        apply() {
          throw new Error("stopped");
        },
      }),
    /ephemeral lifecycle apply failed/,
  );
  assert.equal(client.calls.filter((call) => call.method === "deleteBranch").length, 1);
  assert.equal((await client.getBranch(CHILD_ID)).status, 404);
  const listed = await client.listBranches();
  assert.equal(listed.body.branches.some((row) => row.id === CHILD_ID), false);
  const endpoints = await client.listEndpoints(CHILD_ID);
  assert.equal(endpoints.body.endpoints.length, 0);
  const failure = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-failure-${ATTEMPT}.json`), "utf8"));
  assert.equal(failure.phase, "NORMAL_APPLY");
  assert.equal(failure.outcome, "failure");
  const absence = JSON.parse(readFileSync(join(fixture.runnerTemp, "production-rehearsal", "receipts", `inner-absence-${ATTEMPT}.json`), "utf8"));
  assert.equal(absence.phase, "INNER_ABSENCE");
  assert.equal(absence.outcome, "deleted");
  assert.equal(absence.readbackStatus, 404);
  assert.equal(absence.deleteStatus, 200);
  assert.equal(existsSync(outerAbsencePath(fixture.runnerTemp, ATTEMPT)), false);
});

test("a later admission snapshot does not clear an earlier unknown id that returns in the final inventory", async () => {
  const client = stateClient();
  const firstContext = baseContext({ runAttempt: "1" });
  const first = await prepareAdmission({ context: firstContext, client });
  const firstBytes = `${JSON.stringify(first.admission)}\n`;
  assert.equal(first.sha256, createHash("sha256").update(firstBytes).digest("hex"));
  assert.equal(first.admission.prior.branchIds.includes(CHILD_ID), false);
  client.seed(
    childRow(CHILD_ID, ownedChildName(RUN_ID, "1")),
    childEndpoint(CHILD_ENDPOINT, CHILD_ID),
  );
  client.rename(CHILD_ID, { name: "operator-renamed-outside-run" });
  const secondContext = baseContext({ runAttempt: "2" });
  const second = await prepareAdmission({ context: secondContext, client });
  const secondBytes = `${JSON.stringify(second.admission)}\n`;
  assert.equal(second.sha256, createHash("sha256").update(secondBytes).digest("hex"));
  assert.equal(second.admission.prior.branchIds.includes(CHILD_ID), true);
  assert.equal(second.admission.prior.endpointIds.includes(CHILD_ENDPOINT), true);
  const originalList = client.listBranches.bind(client);
  let cleanupLists = 0;
  client.listBranches = async () => {
    cleanupLists += 1;
    const page = await originalList();
    // Admission 1 rechecks an unknown-id absence (initial read plus
    // ABSENCE_INVENTORY_RECHECKS). Hide the renamed id through those
    // reads so it returns only on a later inventory. Admission 2 already
    // recorded the id as prior; the final check must still fail.
    if (cleanupLists <= 1 + 2) {
      page.body.branches = page.body.branches.filter((row) => row.id !== CHILD_ID);
    }
    return page;
  };
  const runnerTemp = (await prepareFixture("2")).runnerTemp;
  await assert.rejects(
    () =>
      cleanupAdmissions({
        context: baseContext({ job: "cleanup-ephemeral-rehearsal", runAttempt: "2" }),
        client,
        runnerTemp,
        admissions: [
          { bytes: firstBytes, sha256: first.sha256, artifactId: "1000" },
          { bytes: secondBytes, sha256: second.sha256, artifactId: ARTIFACT_ID },
        ],
      }),
    /owned child remains unresolved/,
  );
  assert.equal(cleanupLists, 7);
  assert.equal(existsSync(outerAbsencePath(runnerTemp, "1")), false);
  assert.equal(existsSync(outerAbsencePath(runnerTemp, "2")), false);
  assert.equal(client.calls.some((call) => call.method === "deleteBranch"), false);
  assert.equal((await client.getBranch(CHILD_ID)).status, 200);
  assert.equal((await client.getBranch(CHILD_ID)).body.branch.name, "operator-renamed-outside-run");
  assert.equal((await client.getBranch(PARENT_ID)).status, 200);
});

test("keyless preflight accepts a case-folded repository full_name", async () => {
  const previous = await packagedAdmission("1");
  const current = await packagedAdmission(ATTEMPT);
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-fold-"));
  repos.push({ dir: runnerTemp });
  const folded = "the-aie/conference-os";
  assert.notEqual(folded, POLICY.repository);
  const service = metadataService({
    repoFullName: folded,
    run: metadataRun({
      repository: { id: Number(METADATA_REPO_ID), full_name: folded },
      head_repository: { id: Number(METADATA_REPO_ID), full_name: folded },
    }),
    artifacts: [
      admissionArtifact(previous.attempt, previous.id, previous.zip),
      admissionArtifact(current.attempt, current.id, current.zip),
    ],
    jobs: [
      producerJob("1", "success", "success"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "success", "failure"),
      cleanupJob(),
    ],
    zips: new Map([
      [previous.id, previous.zip],
      [current.id, current.zip],
    ]),
  });
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp).env, {
    checkoutDir: repo.dir,
    githubRequest: service.request,
    repository: "evil/other",
    projectId: "proj-caller",
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.repository, POLICY.repository);
  assert.equal(ready.liveProof, false);
});

test("keyless preflight copies a trusted child id from the inner-absence receipt", async () => {
  const previous = await packagedAdmission("1");
  const current = await packagedAdmission(ATTEMPT);
  const withChild = innerAbsenceZip("1", CHILD_ID, [`inner-failure-1.json`]);
  const withoutChild = innerAbsenceZip(ATTEMPT, null);
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-receipt-"));
  repos.push({ dir: runnerTemp });
  const service = metadataService({
    artifacts: [
      admissionArtifact(previous.attempt, previous.id, previous.zip),
      receiptArtifact("1", "13578520070", withChild.zip),
      admissionArtifact(current.attempt, current.id, current.zip),
      receiptArtifact(ATTEMPT, "13578520071", withoutChild.zip),
    ],
    jobs: [
      producerJob("1", "success", "success"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "success", "failure"),
      cleanupJob(),
    ],
    zips: new Map([
      [previous.id, previous.zip],
      ["13578520070", withChild.zip],
      [current.id, current.zip],
      ["13578520071", withoutChild.zip],
    ]),
  });
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: service.request,
  });
  assert.equal(ready.outcome, "admissions-staged");
  const downloads = join(runnerTemp, "production-rehearsal", "downloads");
  const knownSidecar = JSON.parse(readFileSync(join(downloads, "admission-1.artifact.json"), "utf8"));
  const unknownSidecar = JSON.parse(readFileSync(join(downloads, `admission-${ATTEMPT}.artifact.json`), "utf8"));
  assert.equal(knownSidecar.childId, CHILD_ID);
  assert.equal(Object.hasOwn(unknownSidecar, "childId"), false);
  assert.equal(readFileSync(join(downloads, "admission-1.artifact.json"), "utf8").includes(CANARY_PASSWORD), false);

  const refusedTemp = mkdtempSync(join(tmpdir(), "stage2b-receipt-bad-"));
  repos.push({ dir: refusedTemp });
  const wrong = innerAbsenceZip(ATTEMPT, CHILD_ID);
  const wrongBody = JSON.parse(wrong.json.toString("utf8"));
  wrongBody.sha = "0123456789abcdef0123456789abcdef01234567";
  const wrongJson = Buffer.from(`${JSON.stringify(wrongBody)}\n`, "utf8");
  const wrongZip = writeZip([{ name: `inner-absence-${ATTEMPT}.json`, b64: wrongJson.toString("base64") }]).bytes;
  const only = await packagedAdmission(ATTEMPT);
  const badService = metadataService({
    artifacts: [
      admissionArtifact(only.attempt, only.id, only.zip),
      receiptArtifact(ATTEMPT, "13578520072", wrongZip),
    ],
    jobs: [
      producerJob("1", "failure", "skipped"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "success", "success"),
      cleanupJob(),
    ],
    zips: new Map([
      [only.id, only.zip],
      ["13578520072", wrongZip],
    ]),
  });
  await assert.rejects(
    () => stageKeylessAdmissionProvenance(metadataEnv(refusedTemp).env, {
      checkoutDir: repo.dir,
      commandLookup: () => true,
      githubRequest: badService.request,
    }),
    /artifact provenance refused/,
  );
  assert.equal(downloadNames(refusedTemp).some((name) => name.startsWith("admission-")), false);
});

test("a failure receipt without inner absence stays unresolved instead of refusing the archive", async () => {
  const current = await packagedAdmission(ATTEMPT);
  const failureOnly = writeZip([
    { name: `inner-failure-${ATTEMPT}.json`, b64: Buffer.from("{}\n", "utf8").toString("base64") },
  ]).bytes;
  const runnerTemp = mkdtempSync(join(tmpdir(), "stage2b-receipt-partial-"));
  repos.push({ dir: runnerTemp });
  const service = metadataService({
    artifacts: [
      admissionArtifact(current.attempt, current.id, current.zip),
      receiptArtifact(ATTEMPT, "13578520073", failureOnly),
    ],
    jobs: [
      producerJob("1", "failure", "skipped"),
      producerJob("2", "failure", "skipped"),
      producerJob(ATTEMPT, "success", "failure"),
      cleanupJob(),
    ],
    zips: new Map([
      [current.id, current.zip],
      ["13578520073", failureOnly],
    ]),
  });
  const ready = await stageKeylessAdmissionProvenance(metadataEnv(runnerTemp).env, {
    checkoutDir: repo.dir,
    commandLookup: () => true,
    githubRequest: service.request,
  });
  assert.equal(ready.outcome, "admissions-staged");
  const sidecar = JSON.parse(readFileSync(join(runnerTemp, "production-rehearsal", "downloads", `admission-${ATTEMPT}.artifact.json`), "utf8"));
  assert.equal(Object.hasOwn(sidecar, "childId"), false);
  assert.equal(ready.artifacts.some((row) => row.id === "13578520073"), false);
});

test("production-migrate step names match the provenance constants", () => {
  const workflow = readFileSync(new URL("../.github/workflows/production-migrate.yml", import.meta.url), "utf8");
  const source = readFileSync(new URL("./production-rehearsal-guard.mjs", import.meta.url), "utf8");
  const parsed = loadYaml(workflow);
  assert.equal(parsed != null && typeof parsed === "object" && !Array.isArray(parsed), true);
  const document = /** @type {{ jobs?: Record<string, { name?: unknown, steps?: Array<{ name?: unknown }> }>, on?: { workflow_dispatch?: { inputs?: Record<string, { description?: unknown }> } } }} */ (parsed);
  const jobs = document.jobs;
  assert.equal(jobs != null && typeof jobs === "object" && !Array.isArray(jobs), true);
  const applyJob = jobs["apply-production-migrations"];
  const cleanupJobRow = jobs["cleanup-ephemeral-rehearsal"];
  assert.equal(applyJob != null, true);
  assert.equal(cleanupJobRow != null, true);
  assert.equal(Object.hasOwn(jobs, "cleanup-ephemeral-rehearsal"), true);
  assert.equal(applyJob.name, "Apply production migrations");
  assert.equal(cleanupJobRow.name, "Cleanup ephemeral production rehearsal");
  const applySteps = Array.isArray(applyJob.steps) ? applyJob.steps.map((step) => step.name) : [];
  const cleanupSteps = Array.isArray(cleanupJobRow.steps) ? cleanupJobRow.steps.map((step) => step.name) : [];
  for (const name of [
    "Prepare ephemeral production rehearsal",
    "Upload ephemeral production rehearsal admission",
    "Apply production migrations",
  ]) {
    assert.equal(applySteps.includes(name), true, name);
    assert.equal(source.includes(`"${name}"`), true, name);
  }
  assert.equal(cleanupSteps.includes("Cleanup ephemeral production rehearsal"), true);
  assert.equal(source.includes("\"Cleanup ephemeral production rehearsal\""), true);
  const triggers = document.on;
  assert.equal(triggers != null && typeof triggers === "object" && !Array.isArray(triggers), true);
  assert.deepEqual(Object.keys(/** @type {Record<string, unknown>} */ (triggers)), ["workflow_dispatch"]);
  const description = triggers.workflow_dispatch?.inputs?.ephemeral_rehearsal?.description;
  assert.equal(typeof description, "string");
  assert.match(description, /When ephemeral_rehearsal is true, rehearsal_target must be empty/);
  assert.match(description, /an empty rehearsal_target applies to production/);
  assert.match(description, /a valid named target applies to that branch/);
  assert.match(workflow, /ephemeral_rehearsal:[\s\S]*default: false/);
  assert.equal(workflow.includes("secrets.NEON_PROJECT_ID"), false);
});

test("missing private identifiers name the required configuration at the sealed-map boundary", () => {
  const previous = process.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
  try {
    delete process.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
    assert.throws(() => readTrustedInstallMap(repo.dir, "conference-os-ata"), /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  } finally {
    process.env.CONFERENCEOS_DATABASE_IDENTIFIERS = previous;
  }
});
