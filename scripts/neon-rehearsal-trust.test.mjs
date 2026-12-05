/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

/**
 * Structural pin for #1437 / #1442 / #1529: NEON_API_KEY must not be
 * reachable from a same-repo PR's edit of a pull_request-triggered
 * workflow, the reusable callee must authenticate its caller,
 * NEON_API_KEY must not share a runner with PR code, rollback must run
 * on a runner that never executed PR code, the throwaway DATABASE_URL
 * may ride a callee *job* output but must not be a reusable-workflow
 * output, and the callee pin must be a 40-hex SHA (not @main).
 *
 * Parse YAML objects (js-yaml). Do not indexOf the source text — a decoy
 * comment can satisfy a string search while the real job is inverted.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { describe } from "node:test";
import { dump, load } from "js-yaml";
import ts from "typescript";

import {
  COW_CALLER_ALLOWLIST,
  NEON_API_KEY_WORKFLOW_ALLOWLIST,
  TRUSTED_CALLEE_JOB_ID,
  TRUSTED_CALLEE_PATH,
  TRUSTED_CALLER_FILE_PATH,
  TRUSTED_CALLER_PATH,
  TRUSTED_COW_USES_RE,
  TRUSTED_EVENT_NAME,
  TRUSTED_REPOSITORY,
  assertDeleteTarget,
  assertShaPinnedCowUses,
  assertTrustedCaller,
  assertTrustedWorkflowPath,
  expectedRehearsalBranchName,
  parseWorkflowRef,
} from "./neon-rehearsal-cow-guard.mjs";
import { isPrCheckoutRef } from "./lib/workflow-expressions.mjs";
import { createRehearsalChild, deleteRehearsalChild } from "./neon-rehearsal-resources.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const CALLER_PATH = join(
  repoRoot,
  ".github/workflows/neon-schema-rehearsal.yml"
);
const GUARD_PATH = join(repoRoot, ".github/workflows/schema-migration-guard.yml");
const WORKFLOWS_DIR = join(repoRoot, ".github/workflows");
const FIXTURES = join(repoRoot, "tests/fixtures/neon-rehearsal-trust");

// Three-clause strengthening (#1536): schema-true AND same-repo AND not
// Dependabot. A lockfile or action bump must not provision a live Neon COW
// branch. REFUSE_FORK_IF and DELETE_IF are unchanged.
export const REHEARSAL_IF =
  "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]'";

export const REFUSE_FORK_IF =
  "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name != github.repository";

export const DELETE_IF =
  "always() && needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository";

// GitHub workflow syntax: ./ and $/ use the caller commit, without @ref.
// Only owner/repository names are case-insensitive; paths remain exact.
function usesCowWorkflow(value) {
  const relative = value.startsWith("./") || value.startsWith("$/");
  const parts = value.split("/");
  if (!relative && `${parts[0]}/${parts[1]}`.toLowerCase() !== TRUSTED_REPOSITORY.toLowerCase()) return false;
  const path = relative ? value.slice(2) : parts.slice(2).join("/").split("@")[0];
  return ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v2.yml", "neon-rehearsal-cow-v3.yml"].some(
    name => path === `.github/workflows/${name}`
  );
}

/**
 * @param {unknown} value
 * @param {string} [path]
 * @returns {[string, string][]}
 */
export function collectStrings(value, path = "") {
  if (typeof value === "string") {
    return [[path, value]];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      collectStrings(entry, `${path}[${index}]`)
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, child]) =>
      collectStrings(child, path ? `${path}.${key}` : key)
    );
  }
  return [];
}

/**
 * @param {unknown} on
 * @returns {string[]}
 */
export function triggerNames(on) {
  if (typeof on === "string") {
    return [on];
  }
  if (Array.isArray(on)) {
    return on.map(String);
  }
  if (on && typeof on === "object") {
    return Object.keys(on);
  }
  return [];
}

/**
 * Workflow-level permissions on an unpinned pull_request_target caller
 * inherit write-capable defaults unless this block is explicit.
 * @param {unknown} doc
 */
export function assertCallerPermissions(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const permissions = /** @type {{ permissions?: unknown }} */ (doc).permissions;
  assert.ok(
    permissions && typeof permissions === "object" && !Array.isArray(permissions),
    "caller must set a workflow-level permissions: block (unpinned pull_request_target inherits write-capable defaults)"
  );
  const perms = /** @type {Record<string, unknown>} */ (permissions);
  assert.deepEqual(
    Object.keys(perms).sort(),
    ["contents", "pull-requests"],
    `caller permissions must be exactly contents: read and pull-requests: read; got ${JSON.stringify(perms)}`
  );
  assert.equal(perms.contents, "read", "caller permissions.contents must be read");
  assert.equal(
    perms["pull-requests"],
    "read",
    "caller permissions.pull-requests must be read"
  );
}

/**
 * refuse-fork-schema must actually fail, not skip-green.
 * @param {unknown} refuse
 */
export function assertRefuseForkSchemaFailsClosed(refuse) {
  assert.ok(refuse && typeof refuse === "object", "missing refuse-fork-schema");
  assert.ok(
    !Object.hasOwn(refuse, "continue-on-error"),
    "refuse-fork-schema must not set continue-on-error (that would green a fork schema PR)"
  );
  const steps = /** @type {{ steps?: unknown[] }} */ (refuse).steps;
  assert.ok(Array.isArray(steps) && steps.length > 0, "refuse-fork-schema must have steps");
  const run = steps
    .map((step) => String(/** @type {{ run?: unknown }} */ (step)?.run ?? ""))
    .join("\n");
  assert.match(
    run,
    /^\s*exit 1\s*$/m,
    "refuse-fork-schema run: must contain exit 1 (a no-op body skip-greens)"
  );
  assert.doesNotMatch(
    run,
    /^\s*exit 0\s*$/m,
    "refuse-fork-schema run: must not contain exit 0"
  );
  for (const step of steps) {
    if (step && typeof step === "object") {
      assert.ok(
        !Object.hasOwn(step, "continue-on-error"),
        "refuse-fork-schema steps must not set continue-on-error"
      );
    }
  }
}

/**
 * detect-prisma-paths reads PR content as git *data* only. A HEAD-based
 * diff on the trusted default-branch checkout yields an empty changed-file
 * set, which makes schema always false and silently disables rehearsal.
 * @param {unknown} doc
 */
export function assertDetectReadsPrAsGitData(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  const detect = jobs?.["detect-prisma-paths"];
  assert.ok(detect && typeof detect === "object", "missing detect-prisma-paths");
  const detectSteps = /** @type {{ steps?: unknown[] }} */ (detect).steps;
  assert.ok(Array.isArray(detectSteps), "detect-prisma-paths must have steps");
  const checkouts = detectSteps.filter(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      )
  );
  assert.equal(
    checkouts.length,
    1,
    `detect-prisma-paths must have exactly one actions/checkout (PR is git data, not a checkout); got ${checkouts.length}`
  );
  const detectWith = /** @type {{ with?: Record<string, unknown> }} */ (
    checkouts[0]
  ).with;
  assert.ok(
    !Object.hasOwn(detectWith ?? {}, "ref"),
    "detect checkout must not set ref: (default branch = trusted detector)"
  );
  assert.ok(
    !Object.hasOwn(detectWith ?? {}, "repository"),
    "detect checkout must not set repository: (trusted default branch, no override)"
  );
  const detectStep = detectSteps.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      /** @type {{ id?: unknown }} */ (entry).id === "detect"
  );
  assert.ok(detectStep, "missing detect step (id: detect)");
  const run = String(/** @type {{ run?: unknown }} */ (detectStep).run ?? "");
  const uncommented = run
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.match(uncommented, /\bgit fetch\b/, "detect run: must contain git fetch");
  assert.match(uncommented, /\bgit diff\b/, "detect run: must contain git diff");
  assert.match(
    uncommented,
    /node scripts\/detect-schema-paths\.mjs/,
    "detect run: must execute scripts/detect-schema-paths.mjs from the trusted tree"
  );
  assert.doesNotMatch(
    uncommented,
    /^\s*git checkout\b/m,
    "detect run: must not contain git checkout (PR is data, never checked out)"
  );
  assert.match(
    uncommented,
    /refs\/pull\/\$\{PR_NUMBER\}\/merge/,
    "detect run: must fetch refs/pull/${PR_NUMBER}/merge (not HEAD)"
  );
  assert.match(
    uncommented,
    /git diff --name-only[^\n]*refs\/pr-merge/,
    "detect run: must diff against the fetched merge ref, not HEAD"
  );
  assert.doesNotMatch(
    uncommented,
    /git diff --name-only[^\n]*\bHEAD\b/,
    "detect run: must not git diff --name-only against HEAD (empty on the trusted checkout)"
  );
}

/**
 * `persist-credentials: false` leaves the workspace remote without a
 * credential, so on this private repository a bare `git fetch origin ...`
 * fails with "could not read Username for https://github.com" and the whole
 * detect job errors out (every PR red). The detect step must therefore carry
 * the job token itself and inject it as an HTTP auth header rather than
 * persisting it in .git/config.
 * @param {unknown} doc
 */
export function assertDetectFetchesAreAuthenticated(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  const detect = jobs?.["detect-prisma-paths"];
  assert.ok(detect && typeof detect === "object", "missing detect-prisma-paths");
  const detectSteps = /** @type {{ steps?: unknown[] }} */ (detect).steps;
  assert.ok(Array.isArray(detectSteps), "detect-prisma-paths must have steps");
  const detectStep = detectSteps.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      /** @type {{ id?: unknown }} */ (entry).id === "detect"
  );
  assert.ok(detectStep, "missing detect step (id: detect)");
  const stepEnv = /** @type {{ env?: Record<string, unknown> }} */ (detectStep)
    .env ?? {};
  const tokenVars = Object.entries(stepEnv).filter(([, value]) =>
    /secrets\.GITHUB_TOKEN/.test(String(value))
  );
  assert.ok(
    tokenVars.length > 0,
    "detect step env must expose secrets.GITHUB_TOKEN — a credential-free checkout cannot fetch the base ref or the merge ref"
  );
  const run = String(/** @type {{ run?: unknown }} */ (detectStep).run ?? "");
  const uncommented = run
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.match(
    uncommented,
    /http\.https:\/\/github\.com\/\.extraheader/,
    "detect run: must inject the token as an http.<url>.extraheader for its fetches"
  );
  for (const [name] of tokenVars) {
    assert.match(
      uncommented,
      new RegExp(`\\$\\{?${name}\\b`),
      `detect run: must consume the token env var ${name}`
    );
  }
}

/**
 * @param {unknown} doc
 */
export function assertCallerTrustBoundary(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const triggers = triggerNames(/** @type {{ on?: unknown }} */ (doc).on);
  assert.ok(
    triggers.includes("pull_request_target"),
    `caller must trigger on pull_request_target; got ${JSON.stringify(triggers)}`
  );
  assert.ok(
    !triggers.includes("pull_request"),
    `caller must not trigger on pull_request (merge-ref YAML); got ${JSON.stringify(triggers)}`
  );

  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  assert.equal(typeof jobs, "object", "caller must have jobs");

  const detect = jobs?.["detect-prisma-paths"];
  assert.ok(detect && typeof detect === "object", "missing detect-prisma-paths");
  assert.ok(
    !Object.hasOwn(detect, "if"),
    `detect-prisma-paths must have no if:; got ${JSON.stringify(/** @type {{ if?: unknown }} */ (detect).if)}`
  );
  const detectSteps = /** @type {{ steps?: unknown[] }} */ (detect).steps;
  assert.ok(Array.isArray(detectSteps), "detect-prisma-paths must have steps");
  const detectCheckout = detectSteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      )
  );
  assert.ok(detectCheckout, "detect-prisma-paths must check out the trusted tree");
  const detectWith = /** @type {{ with?: Record<string, unknown> }} */ (
    detectCheckout
  ).with;
  assert.equal(
    detectWith?.["persist-credentials"],
    false,
    "detect checkout must set persist-credentials: false"
  );
  assert.ok(
    !Object.hasOwn(detectWith ?? {}, "ref"),
    "detect checkout must not set ref: (default branch = trusted detector)"
  );
  assert.ok(
    !Object.hasOwn(detectWith ?? {}, "repository"),
    "detect checkout must not set repository: (trusted default branch, no override)"
  );

  const refuse = jobs?.["refuse-fork-schema"];
  assert.ok(refuse && typeof refuse === "object", "missing refuse-fork-schema");
  assert.equal(
    /** @type {{ if?: unknown }} */ (refuse).if,
    REFUSE_FORK_IF,
    `refuse-fork-schema.if must be ${REFUSE_FORK_IF}, got ${JSON.stringify(/** @type {{ if?: unknown }} */ (refuse).if)}`
  );
  assertRefuseForkSchemaFailsClosed(refuse);

  assert.ok(
    !Object.hasOwn(jobs ?? {}, "neon-cow-create"),
    "neon-cow-create must not exist; create+rehearse is one callee job so DATABASE_URL is not a job output"
  );

  const pins = [];
  for (const id of ["neon-schema-rehearsal", "neon-cow-delete"]) {
    const job = jobs?.[id];
    assert.ok(job && typeof job === "object", `missing ${id}`);
    const uses = String(/** @type {{ uses?: unknown }} */ (job).uses ?? "");
    assertShaPinnedCowUses(uses, `${id}.uses`);
    assert.doesNotMatch(
      uses,
      /^\.\//,
      `${id}.uses must not be a relative ./ path (that follows the caller commit)`
    );
    pins.push(uses);
    const secrets = /** @type {{ secrets?: Record<string, unknown> }} */ (job)
      .secrets;
    assert.equal(
      secrets?.NEON_API_KEY,
      "${{ secrets.NEON_API_KEY }}",
      `${id} must pass NEON_API_KEY as a named secret to the pinned callee`
    );
    assert.ok(
      !Object.hasOwn(/** @type {{ env?: object }} */ (job).env ?? {}, "NEON_API_KEY"),
      `${id} job env must not contain NEON_API_KEY`
    );
    assert.ok(
      !Object.hasOwn(/** @type {{ env?: object }} */ (job).env ?? {}, "DATABASE_URL"),
      `${id} must not take DATABASE_URL as a job env (masked outputs cannot propagate)`
    );
    assert.ok(
      !Object.hasOwn(job, "steps"),
      `${id} must not have steps (key-holding job is uses: only; never checks out PR code)`
    );
    const withInputs = /** @type {{ with?: Record<string, unknown> }} */ (job)
      .with;
    assert.ok(
      !Object.hasOwn(withInputs ?? {}, "branch_id"),
      `${id} must not pass branch_id (confused deputy: callee resolves the namespaced name)`
    );
  }
  assert.equal(
    pins[0],
    pins[1],
    "create and delete must pin the same callee SHA"
  );

  const rehearsal = jobs?.["neon-schema-rehearsal"];
  assert.equal(
    /** @type {{ if?: unknown }} */ (rehearsal).if,
    REHEARSAL_IF,
    `neon-schema-rehearsal.if must be ${REHEARSAL_IF}, got ${JSON.stringify(/** @type {{ if?: unknown }} */ (rehearsal).if)}`
  );
  assert.equal(
    /** @type {{ with?: Record<string, unknown> }} */ (rehearsal).with
      ?.operation,
    "create",
    "neon-schema-rehearsal must call operation: create"
  );

  const del = jobs?.["neon-cow-delete"];
  assert.equal(
    /** @type {{ if?: unknown }} */ (del).if,
    DELETE_IF,
    `neon-cow-delete.if must be ${DELETE_IF}, got ${JSON.stringify(/** @type {{ if?: unknown }} */ (del).if)}`
  );
  assert.equal(
    /** @type {{ with?: Record<string, unknown> }} */ (del).with?.operation,
    "delete",
    "neon-cow-delete must call operation: delete"
  );

  const keyPaths = collectStrings(doc)
    .filter(([, value]) => value.includes("secrets.NEON_API_KEY"))
    .map(([path]) => path);
  assert.deepEqual(
    keyPaths.sort(),
    [
      "jobs.neon-cow-delete.secrets.NEON_API_KEY",
      "jobs.neon-schema-rehearsal.secrets.NEON_API_KEY",
    ],
    `caller may interpolate secrets.NEON_API_KEY only on the pinned uses: secrets maps; got ${JSON.stringify(keyPaths)}`
  );
}

/**
 * @param {unknown} doc
 * @param {string} jobId
 */
export function jobById(doc, jobId) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  const job = jobs?.[jobId];
  assert.ok(job && typeof job === "object", `missing ${jobId} job`);
  return job;
}

/**
 * @param {unknown} doc
 * @param {string} jobId
 * @returns {unknown[]}
 */
export function jobSteps(doc, jobId) {
  const job = jobById(doc, jobId);
  const steps = /** @type {{ steps?: unknown[] }} */ (job).steps;
  assert.ok(Array.isArray(steps), `${jobId} must have steps`);
  return steps;
}

/**
 * Historical helper name: the key-holding provision job's steps
 * (was neon-cow, then rehearse).
 * @param {unknown} doc
 * @returns {unknown[]}
 */
export function neonCowSteps(doc) {
  return jobSteps(doc, "provision");
}

/**
 * Paths whose string value interpolates secrets.NEON_API_KEY.
 * @param {unknown} doc
 * @returns {string[]}
 */
export function neonApiKeyInterpolationPaths(doc) {
  return collectStrings(doc)
    .filter(([, value]) => String(value).includes("secrets.NEON_API_KEY"))
    .map(([path]) => path)
    .sort();
}

/**
 * @param {unknown[]} steps
 * @param {string} name
 */
function stepIndexByName(steps, name) {
  return steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === name
  );
}

/**
 * @param {unknown} doc
 */
export function assertCowTrustBoundary(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const triggers = triggerNames(/** @type {{ on?: unknown }} */ (doc).on);
  assert.deepEqual(
    triggers,
    ["workflow_call"],
    `cow workflow must be workflow_call-only; got ${JSON.stringify(triggers)}`
  );

  const call = /** @type {{ on?: { workflow_call?: { outputs?: object, inputs?: object } } }} */ (
    doc
  ).on?.workflow_call;
  assert.ok(
    !Object.hasOwn(call?.outputs ?? {}, "database_url"),
    "reusable workflow must not output database_url to the caller"
  );
  assert.ok(
    !Object.hasOwn(call?.inputs ?? {}, "branch_id"),
    "callee must not accept branch_id input (confused deputy)"
  );

  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  assert.ok(
    !Object.hasOwn(jobs ?? {}, "neon-cow"),
    "neon-cow must not exist; split into provision + apply + rehearse + verify + cleanup"
  );
  assert.deepEqual(
    Object.keys(jobs ?? {}),
    ["provision", "apply", "rehearse", "verify", "cleanup"],
    `cow jobs must be provision, apply, rehearse, verify, cleanup; got ${JSON.stringify(Object.keys(jobs ?? {}))}`
  );

  const provision = jobs?.["provision"];
  assert.ok(provision && typeof provision === "object", "missing provision job");
  assert.equal(
    /** @type {{ outputs?: { database_url?: unknown } }} */ (provision).outputs
      ?.database_url,
    "${{ steps.publish.outputs.database_url }}",
    "provision must output database_url only from the publish step (throwaway COW URI, not the project key)"
  );

  const apply = jobs?.["apply"];
  assert.ok(apply && typeof apply === "object", "missing apply job");
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (apply).outputs ?? {}, "database_url"),
    "apply job outputs must not include database_url"
  );
  const applyNeeds = /** @type {{ needs?: unknown }} */ (apply).needs;
  assert.equal(applyNeeds, "provision", "apply must need provision");
  const applyEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (apply).env ?? {};
  assert.equal(
    applyEnv.DATABASE_URL,
    "${{ needs.provision.outputs.database_url }}",
    "apply must take DATABASE_URL only from provision.outputs.database_url"
  );
  assert.ok(
    !Object.hasOwn(applyEnv, "NEON_API_KEY"),
    "apply job env must not contain NEON_API_KEY"
  );

  const rehearse = jobs?.["rehearse"];
  assert.ok(rehearse && typeof rehearse === "object", "missing rehearse job");
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (rehearse).outputs ?? {}, "database_url"),
    "rehearse job outputs must not include database_url"
  );
  const rehearseNeeds = /** @type {{ needs?: unknown }} */ (rehearse).needs;
  const rehearseNeedsList = Array.isArray(rehearseNeeds)
    ? rehearseNeeds
    : [rehearseNeeds];
  assert.deepEqual(
    rehearseNeedsList,
    ["provision", "apply"],
    `rehearse.needs must be [provision, apply]; got ${JSON.stringify(rehearseNeeds)}`
  );
  const rehearseEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (rehearse).env ?? {};
  assert.equal(
    rehearseEnv.DATABASE_URL,
    "${{ needs.provision.outputs.database_url }}",
    "rehearse must take DATABASE_URL only from provision.outputs.database_url"
  );
  assert.ok(
    !Object.hasOwn(rehearseEnv, "NEON_API_KEY"),
    "rehearse job env must not contain NEON_API_KEY"
  );

  const verify = jobs?.["verify"];
  assert.ok(verify && typeof verify === "object", "missing verify job");
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (verify).outputs ?? {}, "database_url"),
    "verify job outputs must not include database_url"
  );
  const verifyNeeds = /** @type {{ needs?: unknown }} */ (verify).needs;
  const verifyNeedsList = Array.isArray(verifyNeeds) ? verifyNeeds : [verifyNeeds];
  assert.deepEqual(
    verifyNeedsList,
    ["provision", "apply", "rehearse"],
    `verify.needs must be [provision, apply, rehearse]; got ${JSON.stringify(verifyNeeds)}`
  );
  const verifyEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (verify).env ?? {};
  assert.equal(
    verifyEnv.DATABASE_URL,
    "${{ needs.provision.outputs.database_url }}",
    "verify must take DATABASE_URL only from provision.outputs.database_url"
  );
  assert.ok(
    !Object.hasOwn(verifyEnv, "NEON_API_KEY"),
    "verify job env must not contain NEON_API_KEY"
  );

  const cleanup = jobs?.["cleanup"];
  assert.ok(cleanup && typeof cleanup === "object", "missing cleanup job");
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (cleanup).outputs ?? {}, "database_url"),
    "cleanup job outputs must not include database_url"
  );

  const steps = jobSteps(doc, "provision");

  const names = steps.map(
    (step) => /** @type {{ name?: string }} */ (step).name ?? ""
  );
  assert.ok(
    names.includes("Authenticate caller"),
    "provision must authenticate its caller before using NEON_API_KEY"
  );
  const authIndex = names.indexOf("Authenticate caller");
  const firstKeyIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      Object.hasOwn(
        /** @type {{ env?: Record<string, unknown> }} */ (step).env ?? {},
        "NEON_API_KEY"
      )
  );
  assert.ok(firstKeyIndex === -1 || authIndex < firstKeyIndex, "caller auth must precede any NEON_API_KEY step");

  const auth = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: string }} */ (step).name === "Authenticate caller"
  );
  const authRun = String(/** @type {{ run?: string }} */ (auth).run ?? "");
  assert.match(
    authRun,
    /authenticate-caller/,
    "auth step must run neon-rehearsal-cow-guard.mjs authenticate-caller"
  );
  assert.ok(
    !Object.hasOwn(
      /** @type {{ env?: Record<string, unknown> }} */ (auth).env ?? {},
      "NEON_API_KEY"
    ),
    "auth step must not receive NEON_API_KEY"
  );
  const authEnv = /** @type {{ env?: Record<string, string> }} */ (auth).env ?? {};
  assert.equal(authEnv.EVENT_NAME, "${{ github.event_name }}");
  assert.equal(authEnv.WORKFLOW_REF, "${{ github.workflow_ref }}");
  assert.ok(
    !Object.hasOwn(authEnv, "JOB_WORKFLOW_FILE_PATH"),
    "JOB_WORKFLOW_FILE_PATH must not exist: job.workflow_file_path is not a GitHub context property (actionlint); path is derived from WORKFLOW_REF"
  );
  assert.equal(authEnv.JOB_ID, "${{ github.job }}");

  const trustedCheckout = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      String(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "") ===
        "${{ github.workflow_sha }}"
  );
  assert.ok(
    trustedCheckout,
    "provision must check out github.workflow_sha, not the PR merge ref"
  );
  const trustedWith = /** @type {{ with?: Record<string, unknown> }} */ (
    trustedCheckout
  ).with;
  assert.equal(trustedWith?.["persist-credentials"], false);
  assert.equal(
    trustedWith?.ref,
    "${{ github.workflow_sha }}",
    "trusted guard checkout must use github.workflow_sha (caller workflow commit; job.workflow_sha does not exist)"
  );
  assert.equal(
    trustedWith?.repository,
    "${{ github.repository }}",
    "trusted guard checkout must use github.repository (same-repo reusable workflow; job.workflow_repository does not exist)"
  );

  const provisionPrCheckout = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.equal(
    provisionPrCheckout,
    undefined,
    "provision must not check out the PR merge ref"
  );

  const rehearseSteps = jobSteps(doc, "rehearse");
  const prCheckout = rehearseSteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.ok(prCheckout, "rehearse must check out the PR merge ref");
  const prWith = /** @type {{ with?: Record<string, unknown> }} */ (prCheckout)
    .with;
  assert.equal(prWith?.["persist-credentials"], false);
  assert.ok(
    !Object.hasOwn(
      /** @type {{ env?: object }} */ (prCheckout).env ?? {},
      "NEON_API_KEY"
    ),
    "PR checkout step must not receive NEON_API_KEY"
  );

  const verifyPrCheckout = jobSteps(doc, "verify").some(
    (step) =>
      step &&
      typeof step === "object" &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.equal(
    verifyPrCheckout,
    false,
    "verify must not check out the PR merge ref (fresh runner that never executed PR code)"
  );

  const stepsWithKey = steps.filter(
    (step) =>
      step &&
      typeof step === "object" &&
      Object.hasOwn(
        /** @type {{ env?: Record<string, unknown> }} */ (step).env ?? {},
        "NEON_API_KEY"
      )
  );
  const keyNames = stepsWithKey.map(
    (step) => /** @type {{ name?: string }} */ (step).name
  );
  assert.deepEqual(
    keyNames,
    [CREATE_STEP_NAME],
    `provision may interpolate NEON_API_KEY only on create; got ${JSON.stringify(keyNames)}`
  );

  const create = stepsWithKey[0];
  const createRun = stripShellComments(String(/** @type {{ run?: string }} */ (create).run ?? ""));
  assert.match(
    createRun,
    /node "\$\{RESOURCES\}" create/,
    "create must run the pinned resources CLI"
  );
  assert.doesNotMatch(createRun, /\bcurl\b/, "create must not call the Neon API inline");
  assert.doesNotMatch(
    createRun,
    />>\s*["']?\$\{?GITHUB_OUTPUT\}?["']?/,
    "create must not append to GITHUB_OUTPUT"
  );
  assert.doesNotMatch(
    createRun,
    /echo\s+["']?database_url=/,
    "create must not write a database_url output line"
  );
  assert.match(
    createRun,
    /if \[ -s "\$\{GITHUB_OUTPUT:-\}" \]; then/,
    "create must refuse any job output before initialization and capture"
  );
  const createFn = createRehearsalChild.toString();
  const attestAt = createFn.indexOf("attestRehearsalChildBeforeRoleRotation");
  const resetAt = createFn.indexOf("resetPassword");
  assert.ok(attestAt >= 0 && resetAt > attestAt, "create CLI must attest before role rotation");
  assert.match(createFn, /reset_password/, "create CLI must rotate the child role password");
  assert.match(createFn, /writeDatabaseUrlEnv/, "create CLI must write DATABASE_URL to GITHUB_ENV");
  assert.match(createFn, /publicationPresent: false/, "create CLI must not publish");
  const createEnv = /** @type {{ env?: Record<string, string> }} */ (create)
    .env ?? {};
  assert.equal(
    createEnv.PR_NUMBER,
    "${{ github.event.pull_request.number }}",
    "create must take pr number from github context, not a spoofable input"
  );
  assert.equal(createEnv.RUN_ID, "${{ github.run_id }}");

  const createStep = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === CREATE_STEP_NAME
  );
  assert.equal(
    /** @type {{ id?: unknown }} */ (createStep).id,
    "create",
    "create step must keep id create; publication is the separate publish step"
  );
  const publish = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ id?: unknown }} */ (step).id === "publish"
  );
  assert.ok(publish, "missing publish step");
  assert.match(
    stripShellComments(stepRun(publish)),
    /neon-rehearsal-resources\.mjs" publish/,
    "publish must run the resources CLI publish command"
  );
  assert.equal(
    Object.hasOwn(/** @type {{ env?: object }} */ (publish).env ?? {}, "NEON_API_KEY"),
    false,
    "publish must not receive NEON_API_KEY"
  );

  assertSecretOnlyOnProvisionAndCleanup(doc);
  assertKeyStepBeforePrCheckout(doc);
  assertVerifiersFromRunnerTempBeforeNpmCi(doc);
  assertCleanupSeparateJobNoRehearseOutputs(doc);
  assertGuardHelperPinnedInEveryGuardJob(doc);
  assertNamespacedNameShapeInWorkflow(doc);
  assertTrustedPostApplyGate(doc);
  assertLedgerAttestation(doc);
}

const FORK_REFUSAL_ERROR =
  "schema rehearsal does not run for fork PRs (privileged trigger)";
const FORK_REFUSAL_COMPARISON =
  '"${{ github.event.pull_request.head.repo.full_name }}" != "${{ github.repository }}"';
const CREATE_STEP_NAME =
  "Create Neon COW branch off the clean rehearsal baseline";

/**
 * @param {unknown} step
 */
function stepRun(step) {
  return String(/** @type {{ run?: unknown }} */ (step)?.run ?? "");
}

/**
 * Only the provision create step and the cleanup delete step interpolate
 * secrets.NEON_API_KEY. Asserts on job/step objects, not source text.
 * @param {unknown} doc
 */
export function assertSecretOnlyOnProvisionAndCleanup(doc) {
  const provisionSteps = jobSteps(doc, "provision");
  const cleanupSteps = jobSteps(doc, "cleanup");
  const createIndex = stepIndexByName(provisionSteps, CREATE_STEP_NAME);
  const deleteIndex = stepIndexByName(
    cleanupSteps,
    "Delete Neon rehearsal branch"
  );
  assert.ok(createIndex >= 0, "missing provision create step");
  assert.ok(deleteIndex >= 0, "missing cleanup delete step");

  const expected = [
    `jobs.cleanup.steps[${deleteIndex}].env.NEON_API_KEY`,
    `jobs.provision.steps[${createIndex}].env.NEON_API_KEY`,
  ].sort();
  const actual = neonApiKeyInterpolationPaths(doc);
  assert.deepEqual(
    actual,
    expected,
    `secrets.NEON_API_KEY may only interpolate on provision create and cleanup delete; got ${JSON.stringify(actual)}`
  );

  for (const id of ["provision", "apply", "rehearse", "verify", "cleanup"]) {
    const job = jobById(doc, id);
    assert.ok(
      !Object.hasOwn(/** @type {{ env?: object }} */ (job).env ?? {}, "NEON_API_KEY"),
      `${id} job env must not contain NEON_API_KEY`
    );
  }
  for (const id of ["apply", "rehearse", "verify"]) {
    const keyOnSteps = jobSteps(doc, id).some(
      (step) =>
        step &&
        typeof step === "object" &&
        Object.hasOwn(
          /** @type {{ env?: Record<string, unknown> }} */ (step).env ?? {},
          "NEON_API_KEY"
        )
    );
    assert.equal(
      keyOnSteps,
      false,
      `${id} steps must not interpolate NEON_API_KEY`
    );
  }
}

/**
 * Jobs that hold the project key (provision, cleanup) must not check out
 * the PR merge ref. Which *steps* interpolate the key is
 * secretOnlyOnProvisionAndCleanup; this helper is the runner split.
 * @param {unknown} doc
 */
export function assertKeyStepBeforePrCheckout(doc) {
  for (const id of ["provision", "apply", "verify", "cleanup"]) {
    const hasPrCheckout = jobSteps(doc, id).some(
      (step) =>
        step &&
        typeof step === "object" &&
        isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
    );
    assert.equal(
      hasPrCheckout,
      false,
      `${id} must not check out the PR merge ref (PR migrations are git data in apply, not a merge-ref checkout)`
    );
  }
  assert.ok(
    jobSteps(doc, "rehearse").some(
      (step) =>
        step &&
        typeof step === "object" &&
        isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
    ),
    "rehearse must check out the PR merge ref"
  );
}

/**
 * Pinned verifiers run from $RUNNER_TEMP against the PR tree, before npm ci.
 * Capture is in provision; rollback is in verify — never in rehearse.
 * @param {unknown} doc
 */
export function assertVerifiersFromRunnerTempBeforeNpmCi(doc) {
  const steps = jobSteps(doc, "rehearse");
  const destructive = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Reject destructive SQL in committed migrations"
  );
  assert.ok(destructive, "missing destructive-SQL verifier step");
  const destructiveRun = stepRun(destructive);
  assert.match(
    destructiveRun,
    /PINNED_DIFF_GUARD|runner\.temp/,
    "destructive SQL verifier must run from $RUNNER_TEMP, not the PR tree"
  );
  assert.match(
    destructiveRun,
    /schema-diff-guard\.mjs/,
    "destructive SQL verifier must load schema-diff-guard.mjs"
  );
  assert.doesNotMatch(
    destructiveRun,
    /from "\.\/scripts\/schema-diff-guard\.mjs"/,
    "destructive SQL verifier must not import from the PR tree"
  );
  const destructiveEnv =
    /** @type {{ env?: Record<string, string> }} */ (destructive).env ?? {};
  assert.equal(
    destructiveEnv.PINNED_DIFF_GUARD,
    "${{ runner.temp }}/schema-diff-guard.mjs"
  );

  const npmCiIndex = steps.findIndex((step) =>
    /npm ci --ignore-scripts/.test(stepRun(step))
  );
  const destructiveIndex = steps.indexOf(destructive);
  const prCheckoutIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.ok(npmCiIndex >= 0, "missing npm ci --ignore-scripts");
  assert.ok(
    prCheckoutIndex >= 0 && prCheckoutIndex < destructiveIndex,
    "verifiers must run against the PR tree (after merge-ref checkout)"
  );
  assert.ok(
    destructiveIndex < npmCiIndex,
    "pinned verifiers must run before npm ci (before any PR code executes)"
  );

  const capture = jobSteps(doc, "provision").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Capture pre-apply schema on rehearsal branch"
  );
  const rollback = jobSteps(doc, "verify").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Roll back PR migrations and verify schema"
  );
  assert.ok(capture, "missing capture step on provision");
  assert.ok(rollback, "missing rollback step on verify");
  assert.doesNotMatch(
    stepRun(capture),
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "capture must not execute the PR-tree rollback helper"
  );
  assert.doesNotMatch(
    stepRun(rollback),
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "rollback must not execute the PR-tree rollback helper"
  );
  const captureEnv =
    /** @type {{ env?: Record<string, string> }} */ (capture).env ?? {};
  const rollbackEnv =
    /** @type {{ env?: Record<string, string> }} */ (rollback).env ?? {};
  assert.equal(
    captureEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.equal(
    rollbackEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );

  const rehearseRollback = jobSteps(doc, "rehearse").some(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Roll back PR migrations and verify schema"
  );
  assert.equal(
    rehearseRollback,
    false,
    "rollback must not run on the PR-tainted rehearse runner"
  );
}

const OVERLAY_STEP_NAME = "Overlay PR migration SQL as data";
const TRUSTED_APPLY_STEP_NAME = "Apply PR migrations with trusted prisma";
const POST_APPLY_CAPTURE_STEP_NAME =
  "Capture post-apply schema on rehearsal branch";
const LIVE_MATCH_STEP_NAME =
  "Require live schema equals trusted post-apply capture";

/**
 * Trusted apply + positive attestation (#1529 finding 1): PR migration SQL
 * is data, applied with trusted prisma, and verify fails closed unless the
 * live schema equals that trusted post-apply capture BEFORE rollback.
 * A no-op apply (PR-tainted prisma that reports success without changing
 * the branch) cannot match the post-apply capture.
 * @param {unknown} doc
 */
export function assertTrustedPostApplyGate(doc) {
  const applySteps = jobSteps(doc, "apply");
  const verifySteps = jobSteps(doc, "verify");

  const applyKeyOnSteps = applySteps.some(
    (step) =>
      step &&
      typeof step === "object" &&
      Object.hasOwn(
        /** @type {{ env?: Record<string, unknown> }} */ (step).env ?? {},
        "NEON_API_KEY"
      )
  );
  assert.equal(applyKeyOnSteps, false, "apply steps must not interpolate NEON_API_KEY");

  const trustedCheckout = applySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? ""
      ) === "${{ github.workflow_sha }}"
  );
  assert.ok(
    trustedCheckout,
    "apply must check out github.workflow_sha (trusted prisma tooling), not the PR merge ref"
  );
  const trustedWith = /** @type {{ with?: Record<string, unknown> }} */ (
    trustedCheckout
  ).with;
  assert.equal(trustedWith?.["persist-credentials"], false);

  const overlay = applySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === OVERLAY_STEP_NAME
  );
  assert.ok(overlay, "missing apply overlay of PR prisma/migrations as data");
  const overlayRun = stepRun(overlay);
  const overlayUncommented = overlayRun
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.match(
    overlayUncommented,
    /git fetch[^\n]*refs\/pull\/\$\{PR_NUMBER\}\/merge:refs\/pr-merge/,
    "apply must fetch the PR merge ref as git data (not a merge-ref checkout)"
  );
  assert.match(
    overlayUncommented,
    /git checkout refs\/pr-merge -- prisma\/migrations/,
    "apply must overlay only prisma/migrations from the PR tree"
  );
  assert.match(
    overlayUncommented,
    /rm -rf prisma\/migrations/,
    "apply must replace the trusted migrations dir so leftover SQL cannot mask a no-op overlay"
  );
  assert.doesNotMatch(
    overlayUncommented,
    /package\.json|prisma generate|postinstall|vitest/,
    "apply overlay must not run PR package.json / generators / postinstall / vitest"
  );
  const overlayEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (overlay).env ?? {};
  const tokenVars = Object.entries(overlayEnv).filter(([, value]) =>
    /secrets\.GITHUB_TOKEN/.test(String(value))
  );
  assert.ok(
    tokenVars.length > 0,
    "apply overlay must expose secrets.GITHUB_TOKEN — persist-credentials: false cannot fetch the merge ref without it"
  );
  assert.match(
    overlayUncommented,
    /http\.https:\/\/github\.com\/\.extraheader/,
    "apply overlay must inject the token as an http extraheader for the merge-ref fetch"
  );

  const npmCiIndex = applySteps.findIndex((step) =>
    /npm ci --ignore-scripts/.test(stepRun(step))
  );
  const overlayIndex = stepIndexByName(applySteps, OVERLAY_STEP_NAME);
  const deployIndex = stepIndexByName(applySteps, TRUSTED_APPLY_STEP_NAME);
  const postCaptureIndex = stepIndexByName(
    applySteps,
    POST_APPLY_CAPTURE_STEP_NAME
  );
  assert.ok(npmCiIndex >= 0, "apply must run npm ci --ignore-scripts");
  assert.ok(
    npmCiIndex < overlayIndex,
    "apply must install trusted prisma before overlaying PR SQL (lockfile must be the trusted tree's)"
  );
  assert.ok(
    overlayIndex < deployIndex,
    "apply must overlay PR SQL before trusted migrate deploy"
  );
  assert.ok(
    deployIndex < postCaptureIndex,
    "apply must capture the post-apply schema after trusted migrate deploy"
  );

  const deploy = applySteps[deployIndex];
  assert.match(
    stepRun(deploy),
    /npx prisma migrate deploy/,
    "apply must run trusted prisma migrate deploy"
  );
  const applyRuns = applySteps.map((step) => stepRun(step)).join("\n");
  assert.doesNotMatch(
    applyRuns,
    /prisma generate/,
    "apply must not run prisma generate (PR-controlled generators stay off this runner)"
  );
  assert.doesNotMatch(
    applyRuns,
    /vitest/,
    "apply must not run vitest (app-level checks stay on the PR-tainted rehearse runner)"
  );

  const postCapture = applySteps[postCaptureIndex];
  assert.doesNotMatch(
    stepRun(postCapture),
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "post-apply capture must not execute the PR-tree rollback helper"
  );
  const postCaptureEnv =
    /** @type {{ env?: Record<string, string> }} */ (postCapture).env ?? {};
  assert.equal(
    postCaptureEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    stepRun(postCapture),
    /capture --dir "\$\{\{ runner\.temp \}\}\/rehearsal-post-apply"/,
    "post-apply capture must write the trusted capture under rehearsal-post-apply"
  );

  const upload = applySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Upload post-apply schema capture"
  );
  assert.ok(upload, "missing upload of the trusted post-apply capture");
  const uploadWith =
    /** @type {{ with?: Record<string, unknown> }} */ (upload).with ?? {};
  assert.match(
    String(uploadWith.name ?? ""),
    /neon-rehearsal-post-apply-/,
    "post-apply artifact name must be neon-rehearsal-post-apply-*"
  );
  assert.equal(
    uploadWith["if-no-files-found"],
    "error",
    "missing post-apply capture must fail closed"
  );

  const verifyNpmCi = verifySteps.findIndex((step) =>
    /npm ci --ignore-scripts/.test(stepRun(step))
  );
  assert.ok(
    verifyNpmCi >= 0,
    "verify must run npm ci --ignore-scripts (sparse checkout has no postinstall hook script)"
  );
  assert.equal(
    verifySteps.some((step) => /^npm ci\s*$/m.test(stepRun(step))),
    false,
    "verify must not run bare npm ci (postinstall calls setup-hooks.sh, which is not in the sparse checkout)"
  );

  const downloadPost = verifySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Download post-apply schema capture"
  );
  assert.ok(downloadPost, "verify must download the trusted post-apply capture");
  const downloadWith =
    /** @type {{ with?: Record<string, unknown> }} */ (downloadPost).with ?? {};
  if (doc.jobs.provision.outputs.pre_apply_id) {
    assert.equal(downloadWith.name, undefined);
    assert.equal(downloadWith["artifact-ids"], "${{ needs.apply.outputs.post_apply_id }}");
    assert.equal(doc.jobs.apply.outputs.post_apply_id, "${{ steps.post_apply.outputs.artifact-id }}");
    assert.equal(upload.id, "post_apply");
  } else assert.match(
    String(downloadWith.name ?? ""),
    /neon-rehearsal-post-apply-/,
    "verify must download the neon-rehearsal-post-apply-* artifact"
  );
  assert.match(
    String(downloadWith.path ?? ""),
    /rehearsal-post-apply/,
    "verify must place the post-apply capture under rehearsal-post-apply"
  );

  const liveMatchIndex = stepIndexByName(verifySteps, LIVE_MATCH_STEP_NAME);
  const rollbackIndex = stepIndexByName(
    verifySteps,
    "Roll back PR migrations and verify schema"
  );
  assert.ok(liveMatchIndex >= 0, "missing live == trusted post-apply check on verify");
  assert.ok(rollbackIndex >= 0, "missing rollback step on verify");
  assert.ok(
    liveMatchIndex < rollbackIndex,
    "verify must require live == trusted post-apply BEFORE rollback (a no-op apply would otherwise look like a clean rehearsal)"
  );

  const liveMatch = verifySteps[liveMatchIndex];
  const liveMatchRun = stepRun(liveMatch);
  assert.doesNotMatch(
    liveMatchRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "live-match must not execute the PR-tree rollback helper"
  );
  const liveMatchEnv =
    /** @type {{ env?: Record<string, string> }} */ (liveMatch).env ?? {};
  assert.equal(
    liveMatchEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    liveMatchRun,
    /assert-live-matches --dir "\$\{\{ runner\.temp \}\}\/rehearsal-post-apply"/,
    "verify must assert live schema equals the trusted post-apply capture directory"
  );
  assert.doesNotMatch(
    liveMatchRun,
    /--dir[^\n]*rehearsal-rollback/,
    "live-match --dir must be the post-apply capture, not the clean pre-apply baseline (a no-op apply matches the baseline)"
  );

  const rollback = verifySteps[rollbackIndex];
  assert.match(
    stepRun(rollback),
    /rollback --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
    "rollback must still target the clean pre-apply capture"
  );
}

const ATTEST_LEDGER_STEP_NAME = "Attest pending PR migration ledger";
const OVERLAY_BLOB_STEP_NAME =
  "Bind overlaid migration bytes to attested blob OIDs";
const REQUIRE_LEDGER_APPLIED_STEP_NAME =
  "Require pending migrations recorded applied";
const REASSERT_LEDGER_STEP_NAME = "Re-assert pending migration ledger";
const RESTORE_LEDGER_STEP_NAME = "Restore migration ledger to baseline";
const VERIFY_NONEMPTY_STEP_NAME =
  "Require trusted capture contents are non-empty";
const UPLOAD_LEDGER_STEP_NAME = "Upload pending migration ledger";
const DOWNLOAD_LEDGER_STEP_NAME = "Download pending migration ledger";

/**
 * #1529 r5: attest the migration LEDGER, not just schema bytes. A
 * schema-changing PR with no migration file makes migrate deploy a
 * no-op; post-apply == baseline and live-match would pass. Empty
 * captures compare-equal-and-pass unless CONTENTS are checked.
 * @param {unknown} doc
 */
export function assertLedgerAttestation(doc) {
  const applySteps = jobSteps(doc, "apply");
  const verifySteps = jobSteps(doc, "verify");
  const provisionSteps = jobSteps(doc, "provision");

  const overlayIndex = stepIndexByName(applySteps, OVERLAY_STEP_NAME);
  const attestIndex = stepIndexByName(applySteps, ATTEST_LEDGER_STEP_NAME);
  const overlayBlobIndex = stepIndexByName(applySteps, OVERLAY_BLOB_STEP_NAME);
  const deployIndex = stepIndexByName(applySteps, TRUSTED_APPLY_STEP_NAME);
  const appliedIndex = stepIndexByName(
    applySteps,
    REQUIRE_LEDGER_APPLIED_STEP_NAME
  );
  const postCaptureIndex = stepIndexByName(
    applySteps,
    POST_APPLY_CAPTURE_STEP_NAME
  );
  assert.ok(overlayIndex >= 0, "missing apply overlay of PR prisma/migrations");
  assert.ok(
    attestIndex >= 0,
    "missing apply attest-pending-ledger (schema-changing PR with no migration must fail closed before deploy)"
  );
  assert.ok(deployIndex >= 0, "missing trusted migrate deploy");
  assert.ok(
    appliedIndex >= 0,
    "missing apply assert-ledger-applied (pending names must be recorded in _prisma_migrations after deploy)"
  );
  assert.ok(postCaptureIndex >= 0, "missing post-apply capture");
  assert.ok(
    overlayIndex < attestIndex,
    "apply must overlay PR SQL before attesting the pending set (trusted git objects HEAD..refs/pr-merge; overlay still precedes deploy)"
  );
  assert.ok(
    overlayBlobIndex >= 0,
    "missing apply assert-overlay-blob-oids (overlaid bytes must match attested PR blob OIDs before deploy)"
  );
  assert.ok(
    attestIndex < overlayBlobIndex,
    "apply must attest blob OIDs from the trusted raw diff BEFORE overlay OID binding"
  );
  assert.ok(
    overlayBlobIndex < deployIndex,
    "apply must bind overlaid bytes to attested PR blob OIDs BEFORE migrate deploy"
  );
  assert.ok(
    attestIndex < deployIndex,
    "apply must attest the pending PR migration set BEFORE migrate deploy"
  );
  assert.ok(
    deployIndex < appliedIndex,
    "apply must require pending migrations recorded applied AFTER migrate deploy"
  );
  assert.ok(
    appliedIndex < postCaptureIndex,
    "apply must attest the ledger before capturing post-apply schema"
  );

  const attest = applySteps[attestIndex];
  const attestRun = stepRun(attest);
  assert.doesNotMatch(
    attestRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "ledger attest must not execute the PR-tree rollback helper"
  );
  const attestEnv =
    /** @type {{ env?: Record<string, string> }} */ (attest).env ?? {};
  assert.equal(
    attestEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    attestRun,
    /attest-pending-ledger --dir/,
    "apply must run attest-pending-ledger against the ledger directory"
  );
  assert.match(
    attestRun,
    /git show HEAD:prisma\/schema\.prisma/,
    "apply must compare the trusted baseline schema.prisma (HEAD, not a merge-ref checkout)"
  );
  assert.match(
    attestRun,
    /git show refs\/pr-merge:prisma\/schema\.prisma/,
    "apply must compare the PR schema.prisma via the overlay fetch (refs/pr-merge as git data)"
  );
  assert.match(
    attestRun,
    /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge -- prisma\/migrations prisma\/schema\.prisma/,
    "apply must compute the pending set from a trusted NUL-delimited git-object --raw diff (HEAD..refs/pr-merge -z --no-renames --abbrev=40), not filesystem-minus-live"
  );
  assert.doesNotMatch(
    attestRun,
    /git diff --name-status/,
    "apply must not use name-status (name-status has no mode/OID; a symlink at an allowlisted path would false-green)"
  );
  assert.match(
    attestRun,
    /trusted-diff\.raw/,
    "apply must persist the trusted raw-diff dump for attest-pending-ledger"
  );
  assert.doesNotMatch(
    attestRun,
    /trusted-diff\.name-status/,
    "apply must not persist a name-status dump"
  );
  assert.doesNotMatch(
    attestRun,
    /git diff --raw[^\n]*HEAD -- /,
    "apply must not git diff HEAD -- (working-tree/overlay filesystem); two-dot commit range only"
  );

  const overlayBlob = applySteps[overlayBlobIndex];
  const overlayBlobRun = stepRun(overlayBlob);
  assert.doesNotMatch(
    overlayBlobRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "overlay blob OID bind must not execute the PR-tree rollback helper"
  );
  const overlayBlobEnv =
    /** @type {{ env?: Record<string, string> }} */ (overlayBlob).env ?? {};
  assert.equal(
    overlayBlobEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    overlayBlobRun,
    /assert-overlay-blob-oids --dir "\$\{\{ runner\.temp \}\}\/rehearsal-ledger"/,
    "apply must bind overlaid files to attested PR blob OIDs before migrate deploy"
  );
  assert.match(
    attestRun,
    /schema\.prisma changed/,
    "apply must fail closed when schema.prisma changed with no pending migration"
  );

  const applied = applySteps[appliedIndex];
  const appliedRun = stepRun(applied);
  assert.doesNotMatch(
    appliedRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "assert-ledger-applied must not execute the PR-tree rollback helper"
  );
  const appliedEnv =
    /** @type {{ env?: Record<string, string> }} */ (applied).env ?? {};
  assert.equal(
    appliedEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    appliedRun,
    /assert-ledger-applied --dir "\$\{\{ runner\.temp \}\}\/rehearsal-ledger"/,
    "apply must assert the pending set against _prisma_migrations after deploy"
  );

  const provisionCapture = provisionSteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Capture pre-apply schema on rehearsal branch"
  );
  assert.ok(provisionCapture, "missing provision pre-apply capture");
  assert.match(
    stepRun(provisionCapture),
    /assert-capture-nonempty --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
    "pre-apply capture must validate CONTENTS (empty capture must not compare-equal-and-pass)"
  );

  const postCapture = applySteps[postCaptureIndex];
  assert.match(
    stepRun(postCapture),
    /assert-capture-nonempty --dir "\$\{\{ runner\.temp \}\}\/rehearsal-post-apply"/,
    "post-apply capture must validate CONTENTS (empty capture must not compare-equal-and-pass)"
  );

  const uploadLedger = applySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === UPLOAD_LEDGER_STEP_NAME
  );
  assert.ok(uploadLedger, "missing upload of the attested pending ledger");
  const uploadWith =
    /** @type {{ with?: Record<string, unknown> }} */ (uploadLedger).with ?? {};
  assert.match(
    String(uploadWith.name ?? ""),
    /neon-rehearsal-ledger-/,
    "ledger artifact name must be neon-rehearsal-ledger-*"
  );
  assert.equal(
    uploadWith["if-no-files-found"],
    "error",
    "missing ledger capture must fail closed"
  );

  const downloadLedger = verifySteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === DOWNLOAD_LEDGER_STEP_NAME
  );
  assert.ok(downloadLedger, "verify must download the attested pending ledger");
  const downloadWith =
    /** @type {{ with?: Record<string, unknown> }} */ (downloadLedger).with ??
    {};
  if (doc.jobs.provision.outputs.pre_apply_id) {
    assert.equal(downloadWith.name, undefined);
    assert.equal(downloadWith["artifact-ids"], "${{ needs.apply.outputs.ledger_id }}");
    assert.equal(doc.jobs.apply.outputs.ledger_id, "${{ steps.ledger.outputs.artifact-id }}");
    assert.equal(uploadLedger.id, "ledger");
  } else assert.match(
    String(downloadWith.name ?? ""),
    /neon-rehearsal-ledger-/,
    "verify must download the neon-rehearsal-ledger-* artifact"
  );
  assert.match(
    String(downloadWith.path ?? ""),
    /rehearsal-ledger/,
    "verify must place the ledger under rehearsal-ledger"
  );

  const nonemptyIndex = stepIndexByName(verifySteps, VERIFY_NONEMPTY_STEP_NAME);
  const reassertIndex = stepIndexByName(verifySteps, REASSERT_LEDGER_STEP_NAME);
  const rollbackIndex = stepIndexByName(
    verifySteps,
    "Roll back PR migrations and verify schema"
  );
  const restoreIndex = stepIndexByName(verifySteps, RESTORE_LEDGER_STEP_NAME);
  assert.ok(
    nonemptyIndex >= 0,
    "verify must re-check capture CONTENTS (empty/forged captures fail closed)"
  );
  assert.ok(
    reassertIndex >= 0,
    "verify must re-assert the attested pending ledger before rollback"
  );
  assert.ok(rollbackIndex >= 0, "missing rollback step on verify");
  assert.ok(
    restoreIndex >= 0,
    "verify must restore _prisma_migrations to the pre-apply applied set after schema rollback"
  );
  assert.ok(
    nonemptyIndex < reassertIndex,
    "verify must reject empty captures before ledger re-assert"
  );
  assert.ok(
    reassertIndex < rollbackIndex,
    "verify must re-assert the live ledger BEFORE rollback"
  );
  assert.ok(
    rollbackIndex < restoreIndex,
    "verify must restore the ledger AFTER schema rollback"
  );

  const nonemptyRun = stepRun(verifySteps[nonemptyIndex]);
  assert.doesNotMatch(
    nonemptyRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "capture nonempty check must not execute the PR-tree rollback helper"
  );
  assert.match(
    nonemptyRun,
    /assert-capture-nonempty --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
    "verify must validate pre-apply capture contents"
  );
  assert.match(
    nonemptyRun,
    /assert-capture-nonempty --dir "\$\{\{ runner\.temp \}\}\/rehearsal-post-apply"/,
    "verify must validate post-apply capture contents"
  );
  assert.match(
    nonemptyRun,
    /assert-capture-nonempty --dir "\$\{\{ runner\.temp \}\}\/rehearsal-ledger"/,
    "verify must validate ledger capture contents"
  );

  const reassert = verifySteps[reassertIndex];
  const reassertRun = stepRun(reassert);
  assert.doesNotMatch(
    reassertRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "ledger re-assert must not execute the PR-tree rollback helper"
  );
  const reassertEnv =
    /** @type {{ env?: Record<string, string> }} */ (reassert).env ?? {};
  assert.equal(
    reassertEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    reassertRun,
    /assert-ledger-applied --dir "\$\{\{ runner\.temp \}\}\/rehearsal-ledger"/,
    "verify must re-assert the attested pending set against live _prisma_migrations"
  );

  const restore = verifySteps[restoreIndex];
  const restoreRun = stepRun(restore);
  assert.doesNotMatch(
    restoreRun,
    /node scripts\/neon-rehearsal-rollback\.mjs/,
    "ledger restore must not execute the PR-tree rollback helper"
  );
  const restoreEnv =
    /** @type {{ env?: Record<string, string> }} */ (restore).env ?? {};
  assert.equal(
    restoreEnv.PINNED_ROLLBACK,
    "${{ runner.temp }}/neon-rehearsal-rollback.mjs"
  );
  assert.match(
    restoreRun,
    /restore-ledger --dir "\$\{\{ runner\.temp \}\}\/rehearsal-ledger"/,
    "verify must restore the ledger to the pre-apply applied set"
  );

  for (const step of [
    attest,
    overlayBlob,
    applied,
    reassert,
    restore,
    verifySteps[nonemptyIndex],
  ]) {
    assert.ok(
      !Object.hasOwn(
        /** @type {{ env?: Record<string, unknown> }} */ (step).env ?? {},
        "NEON_API_KEY"
      ),
      "ledger/non-empty steps must not interpolate NEON_API_KEY"
    );
  }
}

/**
 * cleanup is a separate job: needs provision+rehearse+verify, always() AND
 * same-repo (never bare always()), and must not consume job outputs.
 * @param {unknown} doc
 */
export function assertCleanupSeparateJobNoRehearseOutputs(doc) {
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (
    /** @type {{ jobs?: unknown }} */ (doc)
  ).jobs;
  const rehearse = jobs?.["rehearse"];
  const cleanup = jobs?.["cleanup"];
  assert.ok(rehearse && typeof rehearse === "object", "missing rehearse job");
  assert.ok(cleanup && typeof cleanup === "object", "missing cleanup job");

  const needs = /** @type {{ needs?: unknown }} */ (cleanup).needs;
  const needsList = Array.isArray(needs) ? needs : [needs];
  for (const required of ["provision", "apply", "rehearse", "verify"]) {
    assert.ok(
      needsList.includes(required),
      `cleanup.needs must include ${required}; got ${JSON.stringify(needs)}`
    );
  }

  const cleanupIf = String(/** @type {{ if?: unknown }} */ (cleanup).if ?? "");
  assert.notEqual(
    cleanupIf,
    "always()",
    "cleanup must not use a bare always() (that would run for fork PRs)"
  );
  assert.match(cleanupIf, /always\(\)/, "cleanup.if must include always()");
  assert.match(
    cleanupIf,
    /github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository/,
    "cleanup.if must include the same-repo condition"
  );

  const cleanupStrings = collectStrings(cleanup);
  const consumesJobOutputs = cleanupStrings.some(([, value]) =>
    /needs\.(rehearse|provision|apply|verify)\.outputs/.test(String(value))
  );
  assert.equal(
    consumesJobOutputs,
    false,
    "cleanup must not consume job outputs (recompute the namespaced name from GitHub context)"
  );
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (rehearse).outputs ?? {}, "database_url"),
    "rehearse must not output database_url"
  );

  const cleanupPrCheckout = jobSteps(doc, "cleanup").some(
    (step) =>
      step &&
      typeof step === "object" &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.equal(
    cleanupPrCheckout,
    false,
    "cleanup must not check out the PR merge ref (fresh runner that never executed PR code)"
  );
}

/** A `cp scripts/lib/is-main.mjs <dest>` statement, anchored to its own line. */
const HELPER_CP_RE = /^[ \t]*cp[ \t]+scripts\/lib\/is-main\.mjs[ \t]+(\S.*?)[ \t]*$/gm;

/** The only destination the guard can actually import from. */
const HELPER_PINNED_DEST_RE =
  /^(?:\$\{\{[ \t]*runner\.temp[ \t]*\}\}|\$\{(?:RUNNER_TEMP|DEST)\}|\$(?:RUNNER_TEMP|DEST))\/lib\/is-main\.mjs$/;

/** Drop `#` comments so a decoy comment cannot stand in for a real command. */
function stripShellComments(run) {
  return run
    .split("\n")
    .map((line) => line.replace(/(^|[ \t])#.*$/, "$1"))
    .join("\n");
}

function unquote(token) {
  return token.replace(/^["']|["']$/g, "");
}

/**
 * The `chmod a-w` statement itself: from `chmod a-w` through the last
 * backslash-continued line, so a path further down the script cannot be
 * mistaken for one of its arguments.
 */
function chmodArguments(run) {
  const lines = stripShellComments(run).split("\n");
  const start = lines.findIndex((line) => /(^|\s)chmod\s+a-w(\s|$)/.test(line));
  if (start === -1) return [];
  const statement = [lines[start]];
  for (let i = start; lines[i]?.trimEnd().endsWith("\\"); i += 1) {
    statement.push(lines[i + 1] ?? "");
  }
  return statement
    .join(" ")
    .replace(/\\/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map(unquote);
}

// Parse JavaScript rather than matching import-shaped text. Every reachable local
// module must be a real file inside this trusted tree; unknown dynamic imports
// cannot establish a closed inventory. Builtins and packages are not staged.
function moduleImportClosure(entries, root = repoRoot) {
  const closure = new Set();
  const visit = (source) => {
    assert.match(source, /^scripts\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.mjs$/,
      "relative import must resolve to a repository mjs file");
    if (closure.has(source)) return;
    const path = resolve(root, source);
    assert.equal(realpathSync(path), path, "relative import must not follow a symlink");
    assert.ok(statSync(path).isFile(), "relative import must resolve to a file");
    const ast = ts.createSourceFile(source, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    assert.equal(ast.parseDiagnostics.length, 0, "relative import graph must parse");
    closure.add(source);
    const dependency = (specifier) => {
      assert.ok(ts.isStringLiteral(specifier) || ts.isNoSubstitutionTemplateLiteral(specifier),
        "dynamic import must have a static literal specifier");
      const value = specifier.text;
      if (value.startsWith(".")) visit(relative(root, resolve(dirname(path), value)));
      else assert.ok(!value.startsWith("/") && !value.startsWith("file:"), "absolute imports escape the staged closure");
    };
    const walk = (node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) dependency(node.moduleSpecifier);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        assert.ok(node.arguments.length >= 1, "dynamic import requires a specifier");
        dependency(node.arguments[0]);
      }
      ts.forEachChild(node, walk);
    };
    walk(ast);
  };
  for (const entry of entries) visit(entry);
  return [...closure].sort();
}

function operatorIdentifierImportClosure() {
  return moduleImportClosure(["scripts/neon-rehearsal-resources.mjs"])
    .filter(source => source.includes("/lib/"));
}

const stagingLines = (run) => run.replace(/\\\n[ \t]*/g, " ").split("\n")
  .map(line => line.replace(/^[ \t]+|[ \t]+$/g, ""))
  .filter(line => line && !line.startsWith("#"));

// A deliberately small shell language: no evaluation, quoting of commands,
// control flow, assignments beyond DEST, or implicit destination directories.
// Validate operations once, then compare their effects to the source graph.
function stagedFiles(run) {
  const lines = stagingLines(run);
  assert.deepEqual(lines.splice(0, 2), ["set -euo pipefail", 'DEST="${{ runner.temp }}"'], "resources pin prelude");
  const copies = new Map(), readonly = new Set(), directories = new Set(["."]);
  for (const line of lines) {
    const copy = line.match(/^cp ([a-zA-Z0-9_./-]+) "\$\{DEST\}\/([a-zA-Z0-9_./-]+)"$/);
    if (copy) {
      const [, source, dest] = copy;
      assert.equal(dest, source.replace(/^scripts\//, ""), "resources pin copy destination");
      assert.ok(directories.has(dirname(dest)), "resources pin copy requires its directory first");
      assert.ok(!copies.has(source), "resources pin duplicate copy");
      copies.set(source, dest);
      continue;
    }
    const operation = line.match(/^(mkdir -p|chmod a-w) ((?:"\$\{DEST\}\/[a-zA-Z0-9_./-]+"(?: +|$))+)$/);
    assert.ok(operation, `resources pin unsupported staging command: ${line}`);
    const paths = [...operation[2].matchAll(/"\$\{DEST\}\/([a-zA-Z0-9_./-]+)"/g)].map(match => match[1]);
    for (const path of paths) {
      assert.ok(!path.split("/").includes(".."), "resources pin path escapes destination");
      if (operation[1] === "mkdir -p") {
        assert.ok(!directories.has(path), "resources pin duplicate directory");
        directories.add(path);
      } else {
        assert.ok([...copies.values()].includes(path), "resources pin chmod must follow copy");
        assert.ok(!readonly.has(path), "resources pin duplicate chmod");
        readonly.add(path);
      }
    }
  }
  assert.deepEqual([...readonly].sort(), [...copies.values()].sort(), "resources pin read-only inventory");
  assert.deepEqual([...directories].sort(), [...new Set([".", ...[...copies.values()].map(dirname)])].sort(), "resources pin directory inventory");
  return [...copies.keys()].sort();
}

export function assertResourcesOperatorIdentifierHelpersPinned(doc, root = repoRoot) {
  assert.deepEqual(doc.env ?? {}, {}, "resources pin workflow environment");
  for (const jobId of ["provision", "cleanup"]) {
    const job = doc.jobs[jobId], steps = jobSteps(doc, jobId);
    for (const step of steps) {
      for (const key of ["BASH_ENV", "ENV", "PATH", "SHELLOPTS", "BASHOPTS", "NODE_OPTIONS", "NODE_PATH"]) {
        assert.ok(!Object.hasOwn(step.env ?? {}, key), `resources pin unsafe step environment: ${key}`);
      }
    }
    assert.deepEqual(job.env, { NEON_DB_NAME: "neondb", NEON_ROLE_NAME: "neondb_owner", NODE_OPTIONS: "--max-old-space-size=6144" }, "resources pin allowed job environment");
    for (const defaults of [doc.defaults, job.defaults]) {
      assert.deepEqual(defaults ?? {}, {}, "resources pin execution defaults");
    }
    const checkouts = steps.filter(step => String(step.uses ?? "").startsWith("actions/checkout@"));
    assert.equal(checkouts.length, 1, `${jobId} resources pin requires one trusted checkout (sparse-checkout owner)`);
    const checkout = checkouts[0], checkoutIndex = steps.indexOf(checkout);
    assert.deepEqual(Object.keys(checkout).sort(), ["name", "uses", "with"], "resources pin unconditional checkout");
    assert.match(checkout.uses, /^actions\/checkout@[0-9a-f]{40}$/, "resources pin immutable checkout");
    const pins = steps.filter(step => /cp scripts\/neon-rehearsal-resources\.mjs /.test(stepRun(step)));
    assert.equal(pins.length, 1, `${jobId} resources pin must be unique`);
    const pin = pins[0];
    assert.equal(steps[checkoutIndex + 1], pin, "resources pin must directly follow trusted checkout");
    assert.deepEqual(Object.keys(pin).sort(), ["name", "run"], "resources pin must have only name and run");
    // Nothing before checkout may alter the process context or runner command
    // files. Keep the two legitimate refusal steps explicit and closed.
    const prefix = steps.slice(0, checkoutIndex).map(step => ({ ...step, run: stagingLines(stepRun(step)) }));
    assert.deepEqual(prefix, [
      { name: "Refuse fork PRs", run: ["set -euo pipefail",
        'if [ "${{ github.event.pull_request.head.repo.full_name }}" != "${{ github.repository }}" ]; then',
        'echo "::error title=Fork PR::schema rehearsal does not run for fork PRs (privileged trigger)"', "exit 1", "fi"] },
      ...(jobId === "provision" ? [{ name: "Reject unknown operation", if: "inputs.operation != 'create' && inputs.operation != 'delete'",
        run: ['echo "::error::operation must be create or delete"', "exit 1"] }] : []),
    ], "resources pin prior steps must not mutate execution context");
    const copies = stagedFiles(stepRun(pin));
    const entries = new Set(["scripts/neon-rehearsal-resources.mjs"]);
    for (const [, value] of collectStrings(steps.slice(checkoutIndex + 2))) {
      for (const match of value.matchAll(/\$\{\{ runner\.temp \}\}\/([a-zA-Z0-9_-]+\.mjs)/g)) entries.add(`scripts/${match[1]}`);
    }
    const expected = [...moduleImportClosure([...entries], root), "config/install-database-map.json"].sort();
    assert.deepEqual(copies, expected, `${jobId} resources pin staged import closure`);
    const sparse = checkout.with["sparse-checkout"];
    const expectedWith = { repository: "${{ github.repository }}", ref: "${{ github.workflow_sha }}", "persist-credentials": false };
    if (jobId === "cleanup") {
      assert.equal(typeof sparse, "string", "cleanup sparse-checkout must be an exact path list");
      assert.deepEqual(sparse.split("\n").filter(line => line.trim()).sort(), expected, "cleanup sparse-checkout import closure");
      Object.assign(expectedWith, { "sparse-checkout": sparse, "sparse-checkout-cone-mode": false });
    }
    assert.deepEqual(checkout.with, expectedWith, "resources pin checkout context and sparse-checkout");
  }
}

/**
 * Every job that runs the pinned cow-guard must also pin the helper the
 * guard imports (./lib/is-main.mjs) and, when it uses a sparse checkout,
 * include that helper — otherwise node fails ERR_MODULE_NOT_FOUND and the
 * job never reaches its trust check (observed: cleanup could not delete
 * the COW branch).
 * @param {unknown} doc
 */
export function assertGuardHelperPinnedInEveryGuardJob(doc) {
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (
    /** @type {{ jobs?: unknown }} */ (doc)
  ).jobs ?? {};
  const guardJobs = Object.keys(jobs).filter((jobId) =>
    jobSteps(doc, jobId).some((step) =>
      collectStrings(step).some(([, value]) =>
        String(value).includes("neon-rehearsal-cow-guard.mjs")
      )
    )
  );
  assert.ok(guardJobs.length > 0, "no job runs the cow-guard");

  for (const jobId of guardJobs) {
    const steps = jobSteps(doc, jobId);
    // Statement-anchored and destination-bound: the guard resolves
    // ./lib/is-main.mjs next to its own pinned copy, so the destination of the
    // cp itself must be <runner temp>/lib/is-main.mjs — a copy landing
    // anywhere else still fails module resolution, and a decoy comment naming
    // the right path must not satisfy the check. Write protection must cover
    // that same destination, or PR code can swap the is-main answer the guard
    // trusts.
    const pinnedDests = steps.flatMap((step) => {
      const run = stepRun(step);
      return [...stripShellComments(run).matchAll(HELPER_CP_RE)]
        .map((match) => unquote(match[1]))
        .filter((dest) => HELPER_PINNED_DEST_RE.test(dest))
        .map((dest) => ({ dest, run }));
    });
    assert.ok(
      pinnedDests.length > 0,
      `${jobId} runs the cow-guard but never copies scripts/lib/is-main.mjs to <runner temp>/lib/is-main.mjs`
    );

    // Same step as the cp: a later step runs after PR code could have been
    // checked out, so protection has to land with the copy.
    const protectsHelper = pinnedDests.some(({ dest, run }) =>
      chmodArguments(run).includes(dest)
    );
    assert.ok(
      protectsHelper,
      `${jobId} pins scripts/lib/is-main.mjs but never chmod a-w's the pinned copy`
    );

    for (const step of steps) {
      const sparse = String(
        /** @type {{ with?: Record<string, unknown> }} */ (step)?.with?.[
          "sparse-checkout"
        ] ?? ""
      );
      if (!sparse || !sparse.includes("neon-rehearsal-cow-guard.mjs")) continue;
      assert.match(
        sparse,
        /scripts\/lib\/is-main\.mjs/,
        `${jobId} sparse-checkout carries the cow-guard but not the ./lib/is-main.mjs it imports`
      );
    }
  }
}

/**
 * Namespaced name is cow/pr-<n>-<run>, recomputed from GitHub context.
 * @param {unknown} doc
 */
export function assertNamespacedNameShapeInWorkflow(doc) {
  const create = jobSteps(doc, "provision").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === CREATE_STEP_NAME
  );
  const del = jobSteps(doc, "cleanup").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Delete Neon rehearsal branch"
  );
  assert.ok(create, "missing provision step");
  assert.ok(del, "missing cleanup delete step");
  const createRun = stripShellComments(stepRun(create));
  const delRun = stripShellComments(stepRun(del));
  const createEnv = /** @type {{ env?: Record<string, string> }} */ (create).env ?? {};
  const delEnv = /** @type {{ env?: Record<string, string> }} */ (del).env ?? {};
  assert.match(
    createRun,
    /node "\$\{RESOURCES\}" create/,
    "provision must create through the pinned resources CLI"
  );
  assert.match(
    delRun,
    /node "\$\{RESOURCES\}" delete/,
    "cleanup must delete through the pinned resources CLI"
  );
  const createFn = createRehearsalChild.toString();
  const deleteFn = deleteRehearsalChild.toString();
  assert.match(createFn, /expectedRehearsalBranchName/, "create CLI must derive the namespaced branch");
  assert.match(deleteFn, /expectedRehearsalBranchName/, "delete CLI must recompute the namespaced branch");
  assert.match(deleteFn, /assertDeleteTarget/, "delete CLI must authenticate the namespaced branch");
  assert.match(deleteFn, /assertTrustedCaller/, "delete CLI must reauthenticate the caller");
  assert.match(expectedRehearsalBranchName.toString(), /cow\/pr-/, "namespace must stay cow/pr-<n>-<run>");
  assert.match(deleteFn, /delete readback did not return HTTP 404/, "delete may treat HTTP 404 as already gone only after readback");
  assert.match(deleteFn, /inventoryAbsent: true/, "delete receipt requires exhaustive absence");
  assert.doesNotMatch(deleteFn, /input\.branchId/, "delete CLI must not select by a supplied branch id");
  assert.equal(Object.hasOwn(createEnv, "BRANCH_ID"), false, "create env must not carry an arbitrary branch id");
  assert.equal(Object.hasOwn(delEnv, "BRANCH_ID"), false, "delete env must not carry an arbitrary branch id");
  assert.equal(createEnv.PR_NUMBER, "${{ github.event.pull_request.number }}");
  assert.equal(createEnv.RUN_ID, "${{ github.run_id }}");
  assert.equal(delEnv.PR_NUMBER, "${{ github.event.pull_request.number }}");
  assert.equal(delEnv.RUN_ID, "${{ github.run_id }}");
  assert.equal(delEnv.RUN_ATTEMPT, "${{ github.run_attempt }}");
  assert.equal(delEnv.OPERATION, "${{ inputs.operation }}");
  assert.doesNotMatch(
    createRun,
    /ci-rehearsal-pr-/,
    "provision must not use the retired ci-rehearsal-pr-* name"
  );
  assert.doesNotMatch(
    delRun,
    /ci-rehearsal-pr-/,
    "cleanup must not use the retired ci-rehearsal-pr-* name"
  );
  assert.doesNotMatch(
    delRun,
    /needs\.rehearse/,
    "cleanup must not read rehearse outputs when resolving the delete target"
  );
  assert.doesNotMatch(
    delRun,
    /inputs\.branch_id/,
    "delete must not consume inputs.branch_id"
  );
  assert.doesNotMatch(createRun, /inputs\.branch_id/, "create must not consume inputs.branch_id");
  assert.match(delRun, /set -euo pipefail/, "delete must fail closed when the CLI does not succeed");
  assert.doesNotMatch(delRun, /\|\| true/, "delete must not swallow a CLI failure");
  assert.match(delRun, /exit 1/, "delete must fail closed when Neon secrets are missing");
}

/**
 * @param {unknown} doc
 */
export function findForkRefusalStep(doc) {
  return neonCowSteps(doc).find((step) =>
    stepRun(step).includes(FORK_REFUSAL_ERROR)
  );
}

/**
 * @param {unknown} doc
 */
export function assertForkRefusalIsFirst(doc) {
  const steps = neonCowSteps(doc);
  assert.ok(steps.length > 0, "provision must have steps");
  const first = steps[0];
  assert.ok(
    first && typeof first === "object",
    "provision first step must be an object"
  );
  const run = stepRun(first);
  assert.ok(
    run.includes(FORK_REFUSAL_ERROR),
    "fork refusal must be the FIRST step of provision (before checkout and Neon create)"
  );
  assert.ok(
    run.includes(FORK_REFUSAL_COMPARISON),
    "first step must compare head.repo.full_name against github.repository"
  );
  const createIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === CREATE_STEP_NAME
  );
  assert.ok(createIndex > 0, "Neon create step must exist after fork refusal");
  const prCheckoutIndex = jobSteps(doc, "rehearse").findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.ok(
    prCheckoutIndex >= 0,
    "PR merge-ref checkout must exist on rehearse"
  );
}

/**
 * @param {unknown} doc
 */
export function assertForkRefusalFailsClosed(doc) {
  const step = findForkRefusalStep(doc);
  assert.ok(step && typeof step === "object", "missing fork refusal step");
  assert.ok(
    !Object.hasOwn(step, "if"),
    "fork refusal must not skip via if: (a skipped job satisfies a required check)"
  );
  assert.ok(
    !Object.hasOwn(step, "continue-on-error"),
    "fork refusal must not set continue-on-error (that would green a fork PR)"
  );
  const run = stepRun(step);
  assert.ok(
    run.includes(FORK_REFUSAL_COMPARISON),
    "fork refusal must use != so an empty/absent head repo is also a refusal"
  );
  assert.match(
    run,
    /^\s*exit 1\s*$/m,
    "fork refusal must exit non-zero rather than skip or succeed"
  );
  assert.doesNotMatch(
    run,
    /^\s*exit 0\s*$/m,
    "fork refusal must not exit 0 (that would green a fork PR)"
  );
}

/**
 * @param {unknown} doc
 */
export function assertNoUnsafePrCheckout(doc) {
  const jobs = /** @type {{ jobs?: Record<string, { steps?: unknown[] }> }} */ (
    doc
  ).jobs;
  assert.ok(jobs && typeof jobs === "object");
  let checkoutCount = 0;
  for (const job of Object.values(jobs)) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    for (const step of steps) {
      if (
        !(
          step &&
          typeof step === "object" &&
          typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
          String(/** @type {{ uses: string }} */ (step).uses).startsWith(
            "actions/checkout@"
          )
        )
      ) {
        continue;
      }
      checkoutCount += 1;
      const withBlock =
        /** @type {{ with?: Record<string, unknown> }} */ (step).with ?? {};
      assert.ok(
        !Object.hasOwn(withBlock, "allow-unsafe-pr-checkout"),
        "no actions/checkout in this workflow may set allow-unsafe-pr-checkout"
      );
    }
  }
  assert.ok(checkoutCount > 0, "workflow must have actions/checkout steps");
}

/**
 * @param {unknown} doc
 */
export function assertGuardLoadedFromWorkflowPin(doc) {
  const steps = neonCowSteps(doc);
  const trustedCheckout = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      String(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "") ===
        "${{ github.workflow_sha }}"
  );
  assert.ok(
    trustedCheckout,
    "missing github.workflow_sha checkout of the trusted tree (cow-guard)"
  );
  const trustedWith =
    /** @type {{ with?: Record<string, unknown> }} */ (trustedCheckout).with ??
    {};
  assert.equal(
    trustedWith.ref,
    "${{ github.workflow_sha }}",
    "guard must load from github.workflow_sha (caller workflow commit; job.workflow_sha does not exist)"
  );
  assert.equal(
    trustedWith.repository,
    "${{ github.repository }}",
    "guard must load from github.repository (same-repo reusable workflow; job.workflow_repository does not exist)"
  );
  assert.notEqual(
    trustedWith.ref,
    "${{ github.sha }}",
    "guard checkout must not use github.sha in place of github.workflow_sha"
  );
  assert.notEqual(
    trustedWith.ref,
    "${{ job.workflow_sha }}",
    "job.workflow_sha is not a GitHub context property (actionlint)"
  );
  assert.notEqual(
    trustedWith.repository,
    "${{ job.workflow_repository }}",
    "job.workflow_repository is not a GitHub context property (actionlint)"
  );
  const pin = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /neon-rehearsal-cow-guard\.mjs/.test(stepRun(step))
  );
  assert.ok(pin, "provision must pin neon-rehearsal-cow-guard.mjs into runner temp");
  const auth = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === "Authenticate caller"
  );
  assert.ok(auth, "missing Authenticate caller step");
  const authEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (auth).env ?? {};
  assert.ok(
    !Object.hasOwn(authEnv, "JOB_WORKFLOW_FILE_PATH"),
    "JOB_WORKFLOW_FILE_PATH must not exist: job.workflow_file_path is not a GitHub context property"
  );
  assert.equal(authEnv.WORKFLOW_REF, "${{ github.workflow_ref }}");
}

/**
 * @param {unknown} doc
 */
export function assertBaselineScrubbedPrecondition(doc) {
  const create = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === CREATE_STEP_NAME
  );
  assert.ok(create, "missing Neon create step");
  const run = stepRun(create);
  assert.match(
    run,
    /scrubbed\/schema-only/,
    "create step must state schema-rehearsal-baseline is scrubbed/schema-only"
  );
  assert.match(
    run,
    /cloned data/,
    "create step must state unique child credentials do not protect cloned data"
  );
  assert.match(
    run,
    /parent password/,
    "create step must state unique child credentials protect the parent password only"
  );
  assert.match(
    run,
    /PRECONDITION/,
    "baseline scrubbed/schema-only must be an enforced precondition, not an assumption"
  );
}

/**
 * @param {unknown} doc
 */
export function assertSerializesAsYaml(doc) {
  const yaml = dump(doc, { lineWidth: -1 });
  assert.equal(typeof yaml, "string");
  assert.ok(yaml.length > 0, "dump must produce YAML text");
  const reparsed = load(yaml);
  assert.ok(reparsed && typeof reparsed === "object");
}

const INIT_STEP_NAME = "Initialize rehearsal child from the trusted commit";
const REQUIRE_DATABASE_URL_STEP_NAME = "Require rehearsal DATABASE_URL";
const CAPTURE_PRE_APPLY_STEP_NAME = "Capture pre-apply schema on rehearsal branch";
const PRE_APPLY_UPLOAD_STEP_NAME = "Upload pre-apply schema capture";
const PUBLISH_STEP_NAME = "Publish rehearsal database_url";

/**
 * @param {unknown} step
 */
function stepNameOf(step) {
  return step && typeof step === "object"
    ? /** @type {{ name?: unknown }} */ (step).name
    : undefined;
}

/**
 * @param {unknown} step
 * @param {string} key
 */
function stepHasEnvKey(step, key) {
  return Object.hasOwn(
    /** @type {{ env?: object }} */ (step)?.env ?? {},
    key
  );
}

/**
 * Explicit `env -i` assignments for the initializer process. HOME, TMPDIR,
 * and CI may be empty. NODE_OPTIONS is the provision job heap cap, literal
 * so the parent value (a possible `--require`) is not forwarded. DATABASE_URL
 * is copied from the same-job environment create wrote, not from step env.
 */
const INITIALIZER_CLOSED_ENV_ASSIGNMENTS = [
  'PATH="${PATH}"',
  'HOME="${HOME:-}"',
  'TMPDIR="${TMPDIR:-}"',
  'CI="${CI:-}"',
  'DATABASE_URL="${DATABASE_URL}"',
  'EVENT_NAME="${EVENT_NAME}"',
  'WORKFLOW_REF="${WORKFLOW_REF}"',
  'REPOSITORY="${REPOSITORY}"',
  'WORKFLOW_SHA="${WORKFLOW_SHA}"',
  'PR_NUMBER="${PR_NUMBER}"',
  'RUN_ID="${RUN_ID}"',
  'JOB_ID="${JOB_ID}"',
  'REHEARSAL_MANIFEST_PATH="${REHEARSAL_MANIFEST_PATH}"',
  'INIT_RECEIPT_PATH="${INIT_RECEIPT_PATH}"',
  'NODE_OPTIONS="--max-old-space-size=6144"',
];

const INITIALIZER_STEP_ENV_KEYS = [
  "EVENT_NAME",
  "INIT_RECEIPT_PATH",
  "JOB_ID",
  "PR_NUMBER",
  "REHEARSAL_MANIFEST_PATH",
  "REPOSITORY",
  "RUN_ID",
  "WORKFLOW_REF",
  "WORKFLOW_SHA",
];

/**
 * @param {unknown} step
 */
function assertClosedInitializerLaunch(step, workflowName) {
  const run = stripShellComments(stepRun(step));
  const lines = run
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const launches = lines.filter((line) =>
    /neon-rehearsal-initialize\.mjs/.test(line)
  );
  assert.equal(
    launches.length,
    1,
    "initializer must launch exactly once from the trusted checkout"
  );
  const launch = String(launches[0]).replace(/\s+/g, " ");
  const env =
    /** @type {{ env?: Record<string, unknown> }} */ (step)?.env ?? {};
  const hasPrivateInventory = ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"].includes(workflowName);
  assert.equal(env.CONFERENCEOS_DATABASE_IDENTIFIERS, hasPrivateInventory ? "${{ secrets.CONFERENCEOS_DATABASE_IDENTIFIERS }}" : undefined);
  const assignments = [...INITIALIZER_CLOSED_ENV_ASSIGNMENTS];
  if (hasPrivateInventory) {
    assignments.splice(5, 0, 'CONFERENCEOS_DATABASE_IDENTIFIERS="${CONFERENCEOS_DATABASE_IDENTIFIERS}"');
  }
  assert.equal(
    launch,
    `env -i ${assignments.join(" ")} node scripts/neon-rehearsal-initialize.mjs`,
    "initializer must launch under env -i with the closed allowlist, not an inherited process environment"
  );
  assert.doesNotMatch(
    launch,
    /runner\.temp|GITHUB_OUTPUT|GITHUB_ENV|NEON_API_KEY|NEON_API|CONSENT|REHEARSAL_TEST|PGPASSWORD/,
    "closed launch must not pass key, consent, output, or override names"
  );
  assert.match(
    run,
    /initializer process must be key-free/,
    "parent shell must still refuse NEON_API_KEY before the closed launch"
  );
  const expectedEnvKeys = hasPrivateInventory
    ? [...INITIALIZER_STEP_ENV_KEYS, "CONFERENCEOS_DATABASE_IDENTIFIERS"].sort()
    : INITIALIZER_STEP_ENV_KEYS;
  assert.deepEqual(
    Object.keys(env).sort(),
    expectedEnvKeys,
    "initializer step env must be the seven context values plus manifest and receipt paths"
  );
}

/**
 * Key-free init, then capture, then late publish. Create and delete stay
 * the only key steps. Job env must not override the resources CLI origin.
 * @param {unknown} doc
 */
export function assertKeyFreeInitAndLatePublish(doc, workflowName = "legacy") {
  const provision = jobById(doc, "provision");
  const cleanup = jobById(doc, "cleanup");
  assert.equal(
    /** @type {{ outputs?: { database_url?: unknown } }} */ (provision).outputs
      ?.database_url,
    "${{ steps.publish.outputs.database_url }}",
    "provision must output database_url only from the publish step"
  );
  assert.equal(
    Object.hasOwn(
      /** @type {{ env?: object }} */ (provision).env ?? {},
      "NEON_API"
    ),
    false,
    "provision job env must not set NEON_API (the resources CLI refuses it)"
  );
  assert.equal(
    Object.hasOwn(/** @type {{ env?: object }} */ (cleanup).env ?? {}, "NEON_API"),
    false,
    "cleanup job env must not set NEON_API (the resources CLI refuses it)"
  );

  const steps = jobSteps(doc, "provision");
  const indexNamed = (name) =>
    steps.findIndex((step) => stepNameOf(step) === name);
  const createIndex = indexNamed(CREATE_STEP_NAME);
  const npmIndex = steps.findIndex((step) =>
    stripShellComments(stepRun(step))
      .split("\n")
      .some((line) => line.trim() === "npm ci --ignore-scripts")
  );
  const initIndex = indexNamed(INIT_STEP_NAME);
  const captureIndex = indexNamed(CAPTURE_PRE_APPLY_STEP_NAME);
  const uploadIndex = indexNamed(PRE_APPLY_UPLOAD_STEP_NAME);
  const publishIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ id?: unknown }} */ (step).id === "publish"
  );
  assert.ok(createIndex >= 0, "missing create step");
  assert.ok(
    npmIndex > createIndex,
    "trusted npm ci --ignore-scripts must follow create"
  );
  assert.ok(initIndex > npmIndex, "initializer must follow trusted npm ci");
  assert.ok(captureIndex > initIndex, "capture must follow the initializer");
  assert.ok(
    uploadIndex > captureIndex,
    "pre-apply upload must follow capture"
  );
  assert.ok(
    publishIndex > uploadIndex,
    "publish must follow capture and the pre-apply upload"
  );

  const setupIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      String(
        /** @type {{ uses?: unknown }} */ (step).uses ?? ""
      ).startsWith("actions/setup-node@")
  );
  assert.ok(
    setupIndex >= 0 && setupIndex < createIndex,
    "setup-node must run before create"
  );
  const setupWith =
    /** @type {{ with?: Record<string, unknown> }} */ (steps[setupIndex]).with ??
    {};
  assert.equal(
    String(setupWith["node-version"]),
    "22",
    "provision must use Node 22 before the resources module"
  );

  assertClosedInitializerLaunch(steps[initIndex], workflowName);
  assert.equal(
    stepHasEnvKey(steps[initIndex], "NEON_API_KEY"),
    false,
    "initializer must not receive NEON_API_KEY"
  );
  assert.equal(
    stepHasEnvKey(steps[captureIndex], "NEON_API_KEY"),
    false,
    "capture must not receive NEON_API_KEY"
  );
  const publish = steps[publishIndex];
  assert.equal(
    stepNameOf(publish),
    PUBLISH_STEP_NAME,
    "publish id must belong to the publish step"
  );
  assert.match(
    stripShellComments(stepRun(publish)),
    /neon-rehearsal-resources\.mjs" publish/,
    "publish must run the resources CLI"
  );
  assert.equal(
    stepHasEnvKey(publish, "NEON_API_KEY"),
    false,
    "publish must not receive NEON_API_KEY"
  );

  const createRun = stripShellComments(stepRun(steps[createIndex]));
  assert.doesNotMatch(
    createRun,
    />>\s*["']?\$\{?GITHUB_OUTPUT\}?["']?/,
    "create must not append to GITHUB_OUTPUT"
  );
  assert.doesNotMatch(
    createRun,
    /echo\s+["']?database_url=/,
    "create must not write a database_url output line"
  );
  assert.match(
    createRun,
    /if \[ -s "\$\{GITHUB_OUTPUT:-\}" \]; then/,
    "create must refuse any job output before initialization and capture"
  );

  const requireIndex = indexNamed(REQUIRE_DATABASE_URL_STEP_NAME);
  assert.ok(
    requireIndex > createIndex && npmIndex > requireIndex,
    "Require rehearsal DATABASE_URL must sit between create and trusted npm ci"
  );
  const requireRun = stripShellComments(stepRun(steps[requireIndex]));
  assert.match(
    requireRun,
    /\[ -z "\$\{DATABASE_URL:-}" \]/,
    "missing DATABASE_URL must still fail closed"
  );
  assert.match(requireRun, /failing closed/);
  assert.match(requireRun, /\bexit 1\b/);
  assert.doesNotMatch(
    requireRun,
    /::add-mask::/,
    "Require DATABASE_URL must not emit a duplicate add-mask; create already registered the escaped mask"
  );
  assert.doesNotMatch(
    requireRun,
    /echo\b[^\n]*\$\{DATABASE_URL/,
    "Require DATABASE_URL must not echo the raw URI"
  );

  const pin = steps.find((step) => {
    const run = stepRun(step);
    return (
      run.includes("chmod a-w") && run.includes("neon-rehearsal-resources.mjs")
    );
  });
  assert.ok(pin, "provision must pin the resources CLI");
  const pinRun = stepRun(pin);
  assert.match(
    pinRun,
    /config\/install-database-map\.json/,
    "provision pin must copy the install map"
  );
  const chmod = chmodArguments(pinRun);
  assert.ok(
    chmod.some((arg) => arg.includes("neon-rehearsal-resources.mjs")),
    "provision must chmod a-w the pinned resources CLI"
  );
  assert.ok(
    chmod.some((arg) => arg.includes("install-database-map.json")),
    "provision must chmod a-w the pinned install map"
  );

  const cleanupSteps = jobSteps(doc, "cleanup");
  const sparseStep = cleanupSteps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      Object.hasOwn(
        /** @type {{ with?: object }} */ (step).with ?? {},
        "sparse-checkout"
      )
  );
  assert.ok(sparseStep, "cleanup must sparse-checkout the delete modules");
  const sparse = String(
    /** @type {{ with?: Record<string, unknown> }} */ (sparseStep).with?.[
      "sparse-checkout"
    ] ?? ""
  );
  for (const path of [
    "scripts/neon-rehearsal-resources.mjs",
    "scripts/neon-rehearsal-cow-guard.mjs",
    "scripts/lib/is-main.mjs",
    "config/install-database-map.json",
  ]) {
    assert.ok(
      sparse.includes(path),
      `cleanup sparse-checkout must include ${path}`
    );
  }
  assert.equal(
    sparse.includes("neon-rehearsal-initialize.mjs"),
    false,
    "cleanup sparse-checkout must not include the initializer"
  );
  assert.equal(
    cleanupSteps.some((step) => /npm ci/.test(stepRun(step))),
    false,
    "cleanup must not run npm ci"
  );
  const cleanupSetup = cleanupSteps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      String(
        /** @type {{ uses?: unknown }} */ (step).uses ?? ""
      ).startsWith("actions/setup-node@")
  );
  const deleteIndex = stepIndexByName(
    cleanupSteps,
    "Delete Neon rehearsal branch"
  );
  assert.ok(
    cleanupSetup >= 0 && deleteIndex > cleanupSetup,
    "cleanup must setup Node before delete"
  );
  const cleanupSetupWith =
    /** @type {{ with?: Record<string, unknown> }} */ (cleanupSteps[cleanupSetup])
      .with ?? {};
  assert.equal(
    String(cleanupSetupWith["node-version"]),
    "22",
    "cleanup must use Node 22"
  );

  const del = cleanupSteps[deleteIndex];
  const delEnv =
    /** @type {{ env?: Record<string, unknown> }} */ (del).env ?? {};
  assert.equal(
    delEnv.OPERATION,
    "${{ inputs.operation }}",
    "delete must record inputs.operation so inner and outer cleanup stay distinct"
  );
  assert.equal(
    delEnv.RUN_ATTEMPT,
    "${{ github.run_attempt }}",
    "delete must record github.run_attempt"
  );
  assert.equal(
    Object.hasOwn(del, "if"),
    false,
    "delete step must not be conditional; a failed delete stays a failure"
  );
  assert.equal(
    Object.hasOwn(del, "continue-on-error"),
    false,
    "delete step must not set continue-on-error; a failed delete stays a failure"
  );
  const upload = cleanupSteps.find(
    (step) => stepNameOf(step) === "Upload rehearsal delete receipt"
  );
  assert.ok(upload, "missing delete receipt upload");
  const artifact = String(
    /** @type {{ with?: Record<string, unknown> }} */ (upload).with?.name ?? ""
  );
  assert.match(
    artifact,
    /\$\{\{\s*inputs\.operation\s*\}\}/,
    "delete artifact must include inputs.operation"
  );
  assert.match(
    artifact,
    /\$\{\{\s*github\.run_attempt\s*\}\}/,
    "delete artifact must include github.run_attempt"
  );
}

export const COW_PROPERTY_HELPERS = {
  forkRefusalIsFirst: assertForkRefusalIsFirst,
  forkRefusalFailsClosed: assertForkRefusalFailsClosed,
  noUnsafePrCheckout: assertNoUnsafePrCheckout,
  guardPinnedToWorkflowRevision: assertGuardLoadedFromWorkflowPin,
  baselineScrubbedPrecondition: assertBaselineScrubbedPrecondition,
  secretOnlyOnProvisionAndCleanup: assertSecretOnlyOnProvisionAndCleanup,
  keyStepBeforePrCheckout: assertKeyStepBeforePrCheckout,
  verifiersFromRunnerTempBeforeNpmCi: assertVerifiersFromRunnerTempBeforeNpmCi,
  cleanupSeparateJobNoRehearseOutputs: assertCleanupSeparateJobNoRehearseOutputs,
  namespacedNameShape: assertNamespacedNameShapeInWorkflow,
  keyFreeInitAndLatePublish: assertKeyFreeInitAndLatePublish,
  trustedPostApplyGate: assertTrustedPostApplyGate,
  ledgerAttestation: assertLedgerAttestation,
};

/**
 * Mutation proof: the cloned doc still dumps as YAML, the named helper
 * throws, and every other property helper still passes.
 * @param {unknown} doc
 * @param {keyof typeof COW_PROPERTY_HELPERS} failingName
 */
export function assertOnlyHelperThrows(doc, failingName, workflowName = "legacy") {
  assertSerializesAsYaml(doc);
  for (const [name, fn] of Object.entries(COW_PROPERTY_HELPERS)) {
    if (name === failingName) {
      assert.throws(
        () => fn(doc, workflowName),
        `${name} should throw after this mutation`
      );
    } else {
      assert.doesNotThrow(
        () => fn(doc, workflowName),
        `${name} should still pass after a mutation of ${failingName}`
      );
    }
  }
}

/**
 * @param {unknown} doc
 */
export function assertPullRequestGuardHasNoNeonKey(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const triggers = triggerNames(/** @type {{ on?: unknown }} */ (doc).on);
  assert.ok(
    triggers.includes("pull_request"),
    `schema-migration-guard.yml must remain pull_request-triggered; got ${JSON.stringify(triggers)}`
  );
  const keyPaths = collectStrings(doc)
    .filter(([, value]) => value.includes("secrets.NEON_API_KEY"))
    .map(([path]) => path);
  assert.deepEqual(
    keyPaths,
    [],
    `pull_request workflow must not interpolate secrets.NEON_API_KEY; got ${JSON.stringify(keyPaths)}`
  );
  const secretExprPaths = collectStrings(doc)
    .filter(([, value]) => /secrets\./.test(value) || value.includes("${{ secrets"))
    .map(([path]) => path);
  assert.deepEqual(
    secretExprPaths,
    [],
    `pull_request workflow must not interpolate secrets.*; got ${JSON.stringify(secretExprPaths)}`
  );
  const root = /** @type {{ secrets?: unknown, jobs?: Record<string, unknown> }} */ (
    doc
  );
  assert.notEqual(
    root.secrets,
    "inherit",
    "schema-migration-guard.yml must not use secrets: inherit"
  );
  assert.ok(
    !Object.hasOwn(root, "secrets"),
    "schema-migration-guard.yml must not have a workflow-level secrets: block"
  );
  const jobs = root.jobs;
  assert.ok(
    !Object.hasOwn(jobs ?? {}, "neon-schema-rehearsal"),
    "schema-migration-guard.yml must not keep neon-schema-rehearsal (secret-bearing job moved)"
  );
  for (const [id, job] of Object.entries(jobs ?? {})) {
    if (!job || typeof job !== "object") continue;
    assert.notEqual(
      /** @type {{ secrets?: unknown }} */ (job).secrets,
      "inherit",
      `job ${id} must not use secrets: inherit`
    );
    assert.ok(
      !Object.hasOwn(job, "secrets"),
      `job ${id} must not have a secrets: map`
    );
  }
}

/**
 * @param {Record<string, unknown>} docsByFile
 */
export function assertNeonWorkflowInventory(docsByFile) {
  const keyHolders = [];
  const cowCallers = [];
  for (const [name, doc] of Object.entries(docsByFile)) {
    const strings = collectStrings(doc);
    const holdsKey = strings.some(
      ([, value]) =>
        value.includes("secrets.NEON_API_KEY") ||
        (name === "neon-rehearsal-cow.yml" &&
          (value === "NEON_API_KEY" || value.includes("NEON_API_KEY:")))
    );
    // workflow_call secrets: NEON_API_KEY is a key name, not a string value.
    const asObject = doc && typeof doc === "object" ? doc : {};
    const callSecrets =
      /** @type {{ on?: { workflow_call?: { secrets?: object } } }} */ (asObject)
        .on?.workflow_call?.secrets;
    if (holdsKey || Object.hasOwn(callSecrets ?? {}, "NEON_API_KEY")) {
      keyHolders.push(name);
    }
    const usesCow = strings.some(([, value]) => usesCowWorkflow(value));
    if (usesCow) {
      cowCallers.push(name);
    }
  }
  const unexpectedKey = keyHolders
    .filter((name) => !NEON_API_KEY_WORKFLOW_ALLOWLIST.includes(name))
    .sort();
  assert.deepEqual(
    unexpectedKey,
    [],
    `workflow(s) interpolate NEON_API_KEY outside the allowlist ${JSON.stringify(NEON_API_KEY_WORKFLOW_ALLOWLIST)}: ${JSON.stringify(unexpectedKey)}`
  );
  const unexpectedCaller = cowCallers
    .filter((name) => !COW_CALLER_ALLOWLIST.includes(name))
    .sort();
  assert.deepEqual(
    unexpectedCaller,
    [],
    `workflow(s) call neon-rehearsal-cow.yml or neon-rehearsal-cow-v2.yml outside ${JSON.stringify(COW_CALLER_ALLOWLIST)}: ${JSON.stringify(unexpectedCaller)}`
  );
}

/**
 * @param {string} dir
 */
export function loadWorkflowDocs(dir) {
  /** @type {Record<string, unknown>} */
  const docs = {};
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    docs[name] = load(readFileSync(join(dir, name), "utf8"));
  }
  return docs;
}

const realCows = ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v2.yml", "neon-rehearsal-cow-v3.yml"].map(name =>
  [name, load(readFileSync(join(WORKFLOWS_DIR, name), "utf8"))]);
const realGuard = load(readFileSync(GUARD_PATH, "utf8"));
const realWorkflows = loadWorkflowDocs(WORKFLOWS_DIR);

test("trusted caller .github/workflows/neon-schema-rehearsal.yml exists (fail closed)", () => {
  assert.equal(
    existsSync(CALLER_PATH),
    true,
    "missing .github/workflows/neon-schema-rehearsal.yml — the trusted pull_request_target caller must exist; skipping caller tests is forbidden"
  );
});

function loadRealCaller() {
  assert.equal(
    existsSync(CALLER_PATH),
    true,
    "missing .github/workflows/neon-schema-rehearsal.yml"
  );
  return load(readFileSync(CALLER_PATH, "utf8"));
}

const COW_USES_PREFIX = `${TRUSTED_REPOSITORY}/${TRUSTED_CALLEE_PATH}@`;

/**
 * A well-formed 40-hex SHA that is not a commit on any fixture origin.
 * Local absence of this SHA is NOT an orphan signal — fetch must prove
 * the remote also lacks it before any squash fallback.
 */
const UNREACHABLE_PIN_SHA = "ffffffffffffffffffffffffffffffffffffffff";
/** A second well-formed 40-hex SHA, also not a commit on any fixture origin. */
const OTHER_UNREACHABLE_PIN_SHA = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/**
 * Resolution logic for the caller `uses:` SHA pin vs this tree's callee
 * (#1539 Option 2). Do not reorder. Cannot-verify must throw, never skip.
 *
 * The pin must address the EXACT callee content in this tree — an attacker
 * must not be able to point it at different/older callee content. Immutability
 * of the pin (40-hex SHA, not a branch/tag) is unchanged.
 *
 * 1. Still assert the `uses:` value is SHA-pinned (assertShaPinnedCowUses) —
 *    no branch/tag refs.
 * 2. If the pinned commit is present locally, `git show <sha>:…cow.yml` must
 *    byte-equal this tree's callee. Missing file at a present pin throws —
 *    do not fall back.
 * 3. Local `git cat-file` absence is NOT the orphan signal (a shallow CI
 *    checkout can lack an older SHA that GitHub will still resolve). Fetch
 *    the pin from origin first (`git fetch --depth=1 origin <sha>` when the
 *    repo is already shallow; never `--depth=1` on a full clone — that
 *    converts it to shallow). If fetch succeeds, run the strong byte-equality
 *    check against the fetched object. No fallback.
 * 4. Only if fetch proves the commit is not on the remote (`not our ref` —
 *    the true squash-orphan case) may we fall back, and only when the
 *    caller's `uses:` VALUE (the whole pin ref) is unchanged from BOTH
 *    the merge-base AND origin/main. A legit squash-orphan never changes
 *    `uses:` on main (the value was already there pre-squash); only an
 *    attacker introducing a new/different pin changes it. Then: this
 *    tree's callee MUST byte-equal origin/main's callee, AND the PR must
 *    not change the callee (merge-base bytes == current). A PR that
 *    changes the `uses:` pin OR the callee must name a fetchable commit
 *    with matching content — no orphan allowance.
 * 5. Fetch cannot-verify (network / no remote / unclassified error) OR
 *    merge-base/main callee or caller `uses:` unreadable: FAIL.
 *    cannot-verify is not is-safe.
 *
 * Security property: the pin cannot address callee content that differs
 * from what GitHub will actually run. Fetchable pins are compared by
 * bytes; only a provably-unreachable squash-orphan whose `uses:` value is
 * unchanged from merge-base and origin/main may use the fallback.
 */
export const PINNED_COW_RESOLUTION = `
1. assertShaPinnedCowUses — 40-hex SHA only, no branch/tag refs.
2. If git cat-file -e <sha>^{commit} succeeds: git show <sha>:${TRUSTED_CALLEE_PATH}
   MUST byte-equal this tree's callee (strong path). Missing file at a present
   pin throws; do not fall back.
3. If the pinned commit is absent locally: git fetch origin <sha>
   (--depth=1 only when the repo is already shallow). Fetch success → strong
   path against the fetched object. No fallback.
4. Only if fetch proves the commit is not on the remote (not our ref):
   permit fallback ONLY when the caller's uses: VALUE (the whole pin ref) is
   unchanged from BOTH the merge-base AND origin/main, AND this tree's callee
   byte-equals both of those trees' callee. A PR that changes the uses: pin
   must name a fetchable matching commit — no orphan allowance.
5. Fetch cannot-verify, or merge-base/main callee or caller uses: unreadable:
   FAIL. cannot-verify is not is-safe.
`.trim();

/**
 * @param {string} cwd
 * @param {string} sha
 * @returns {boolean}
 */
export function pinnedCommitExists(cwd, sha) {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} cwd
 * @returns {boolean}
 */
function isShallowRepository(cwd) {
  try {
    return (
      execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim() === "true"
    );
  } catch {
    return false;
  }
}

/**
 * Local absence is not the orphan signal. Fetch the pin; only `not our ref`
 * (or `couldn't find remote ref`) proves the commit is not on the remote.
 *
 * Never pass `--depth=1` on a full clone: git converts that repository into
 * a shallow one, which would break later quality-job steps.
 *
 * @param {string} cwd
 * @param {string} sha
 * @param {string} [remote]
 * @returns {"fetched" | "not-on-remote" | "cannot-verify"}
 */
export function tryFetchPinnedCommit(cwd, sha, remote = "origin") {
  const args = isShallowRepository(cwd)
    ? ["fetch", "--depth=1", remote, sha]
    : ["fetch", "--no-tags", remote, sha];
  try {
    execFileSync("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return "fetched";
  } catch (err) {
    const stderr = [
      Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString("utf8")
        : String(err?.stderr ?? ""),
      Buffer.isBuffer(err?.stdout)
        ? err.stdout.toString("utf8")
        : String(err?.stdout ?? ""),
      String(err?.message ?? ""),
    ].join("\n");
    if (
      /\bnot our ref\b/i.test(stderr) ||
      /couldn't find remote ref/i.test(stderr)
    ) {
      return "not-on-remote";
    }
    return "cannot-verify";
  }
}

/**
 * @param {Buffer | string} actual
 * @param {Buffer | string} expected
 * @param {string} message
 */
function assertCalleeBytesEqual(actual, expected, message) {
  const a = Buffer.isBuffer(actual) ? actual : Buffer.from(String(actual));
  const b = Buffer.isBuffer(expected) ? expected : Buffer.from(String(expected));
  if (Buffer.compare(a, b) === 0) {
    return;
  }
  assert.equal(a.toString("utf8"), b.toString("utf8"), message);
  assert.fail(message);
}

/**
 * @param {string} cwd
 * @param {string} spec
 * @returns {Buffer | null}
 */
function tryGitShowBytes(cwd, spec) {
  try {
    return execFileSync("git", ["show", spec], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

/**
 * @param {string} cwd
 * @param {string} [originRef]
 * @returns {string | null}
 */
function tryMergeBaseWithOrigin(cwd, originRef = "origin/main") {
  try {
    const out = execFileSync("git", ["merge-base", "HEAD", originRef], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/**
 * Whole `uses:` pin ref of the trusted caller at a git spec, or null if
 * the caller YAML / job / uses string is missing or unparseable.
 *
 * @param {string} cwd
 * @param {string} spec
 * @returns {string | null}
 */
function tryCallerUsesAt(cwd, spec) {
  const bytes = tryGitShowBytes(cwd, `${spec}:${TRUSTED_CALLER_FILE_PATH}`);
  if (bytes === null) {
    return null;
  }
  try {
    const doc = load(bytes.toString("utf8"));
    const uses = /** @type {{ jobs?: Record<string, { uses?: unknown }> }} */ (
      doc
    )?.jobs?.["neon-schema-rehearsal"]?.uses;
    return typeof uses === "string" && uses.length > 0 ? uses : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} cwd
 * @param {string} sha
 * @param {Buffer | string} currentCallee
 * @returns {{ mode: "pinned", sha: string }}
 */
function assertStrongPinnedCallee(cwd, sha, currentCallee, calleePath) {
  const pinned = tryGitShowBytes(cwd, `${sha}:${calleePath}`);
  if (pinned === null) {
    throw new Error(
      `uses: pin ${sha} is a reachable commit but ${calleePath} is not at that revision; cannot-verify is not is-safe`
    );
  }
  assertCalleeBytesEqual(
    pinned,
    currentCallee,
    `uses: pin ${sha} must address this tree's neon-rehearsal-cow.yml (update the pin after changing the callee)`
  );
  return { mode: "pinned", sha };
}

/**
 * @param {{
 *   uses: string,
 *   currentCallee: Buffer | string,
 *   cwd: string,
 *   label?: string,
 *   originRef?: string,
 *   remote?: string,
 * }} opts
 * @returns {{ mode: "pinned" | "merge-base", sha: string, mergeBase?: string }}
 */
export function assertPinnedCalleeMatchesTree(opts) {
  const uses = String(opts.uses ?? "");
  const cwd = opts.cwd;
  const label = opts.label ?? "real caller";
  const originRef = opts.originRef ?? "origin/main";
  const remote = opts.remote ?? "origin";

  assertShaPinnedCowUses(uses, label);
  const sha = uses.split("@")[1];
  const calleePath = uses.split("@")[0].slice(`${TRUSTED_REPOSITORY}/`.length);

  if (pinnedCommitExists(cwd, sha)) {
    return assertStrongPinnedCallee(cwd, sha, opts.currentCallee, calleePath);
  }

  const fetchResult = tryFetchPinnedCommit(cwd, sha, remote);
  if (fetchResult === "fetched" || pinnedCommitExists(cwd, sha)) {
    if (!pinnedCommitExists(cwd, sha)) {
      throw new Error(
        `uses: pin ${sha} fetch from ${remote} reported success but the commit is still missing; cannot-verify is not is-safe`
      );
    }
    return assertStrongPinnedCallee(cwd, sha, opts.currentCallee, calleePath);
  }
  if (fetchResult !== "not-on-remote") {
    throw new Error(
      `uses: pin ${sha} is not present locally and could not be fetched from ${remote}; cannot-verify is not is-safe`
    );
  }

  const mergeBase = tryMergeBaseWithOrigin(cwd, originRef);
  if (!mergeBase) {
    throw new Error(
      `uses: pin ${sha} is not a reachable commit on ${remote} and merge-base with ${originRef} could not be resolved; cannot-verify is not is-safe`
    );
  }
  const mergeBaseUses = tryCallerUsesAt(cwd, mergeBase);
  const mainUses = tryCallerUsesAt(cwd, originRef);
  if (mergeBaseUses === null || mainUses === null) {
    throw new Error(
      `uses: pin ${sha} is not a reachable commit on ${remote} and ${originRef}/merge-base ${mergeBase} does not contain a SHA-pinned ${TRUSTED_CALLER_FILE_PATH} uses: value; cannot-verify is not is-safe`
    );
  }
  if (uses !== mergeBaseUses || uses !== mainUses) {
    throw new Error(
      `uses: pin ${sha} is unreachable from ${remote}; a PR that changes the uses: pin must name a fetchable commit with matching content — no orphan allowance`
    );
  }
  const mergeBaseCallee = tryGitShowBytes(
    cwd,
    `${mergeBase}:${calleePath}`
  );
  const mainCallee = tryGitShowBytes(
    cwd,
    `${originRef}:${calleePath}`
  );
  if (mergeBaseCallee === null || mainCallee === null) {
    throw new Error(
      `uses: pin ${sha} is not a reachable commit on ${remote} and ${originRef}/merge-base ${mergeBase} does not contain ${calleePath}; cannot-verify is not is-safe`
    );
  }
  assertCalleeBytesEqual(
    mergeBaseCallee,
    opts.currentCallee,
    `uses: pin ${sha} is unreachable from ${remote} (squash-orphan); a PR that changes the callee must name a fetchable commit with matching content — no orphan allowance (pin refers to different callee content)`
  );
  assertCalleeBytesEqual(
    mainCallee,
    opts.currentCallee,
    `uses: pin ${sha} is unreachable from ${remote} (squash-orphan); this tree's callee must byte-equal ${originRef}'s neon-rehearsal-cow.yml (the pin must have named content now on main)`
  );
  return { mode: "merge-base", sha, mergeBase };
}

const PIN_FIXTURE_GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "cow-pin-fixture",
  GIT_AUTHOR_EMAIL: "cow-pin@invalid",
  GIT_COMMITTER_NAME: "cow-pin-fixture",
  GIT_COMMITTER_EMAIL: "cow-pin@invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function gitPinFixture(cwd, args) {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: PIN_FIXTURE_GIT_ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * @param {string} body
 * @param {{ originMain?: boolean, extraCommit?: string, callerUses?: string | true }} opts
 * @param {(dir: string, sha: string) => void} fn
 */
function withPinFixture(body, opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), "cow-pin-"));
  const originDir = mkdtempSync(join(tmpdir(), "cow-pin-origin-"));
  try {
    gitPinFixture(dir, ["init", "-b", "main"]);
    gitPinFixture(dir, ["config", "user.name", "cow-pin-fixture"]);
    gitPinFixture(dir, ["config", "user.email", "cow-pin@invalid"]);
    const sha = commitFixtureCow(dir, body);
    if (opts.callerUses !== undefined) {
      commitFixtureCaller(
        dir,
        opts.callerUses === true ? sha : String(opts.callerUses)
      );
    }
    gitPinFixture(originDir, ["init", "--bare", "-b", "main"]);
    gitPinFixture(originDir, [
      "config",
      "uploadpack.allowReachableSHA1InWant",
      "true",
    ]);
    gitPinFixture(dir, ["remote", "add", "origin", originDir]);
    if (opts.originMain !== false) {
      gitPinFixture(dir, ["push", "-u", "origin", "HEAD:refs/heads/main"]);
    }
    if (typeof opts.extraCommit === "string") {
      commitFixtureCow(dir, opts.extraCommit);
    }
    fn(dir, sha);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(originDir, { recursive: true, force: true });
  }
}

/**
 * Origin history is older callee then current callee. Returns a depth-1
 * clone that does not contain the older SHA locally, with origin still
 * able to advertise it.
 *
 * @param {string} oldBody
 * @param {string} newBody
 * @param {(dir: string, oldSha: string) => void} fn
 */
function withShallowOlderPinFixture(oldBody, newBody, fn) {
  const root = mkdtempSync(join(tmpdir(), "cow-pin-shallow-"));
  try {
    const src = join(root, "src");
    const bare = join(root, "origin.git");
    const clone = join(root, "clone");
    mkdirSync(src);
    gitPinFixture(src, ["init", "-b", "main"]);
    gitPinFixture(src, ["config", "user.name", "cow-pin-fixture"]);
    gitPinFixture(src, ["config", "user.email", "cow-pin@invalid"]);
    const oldSha = commitFixtureCow(src, oldBody);
    commitFixtureCow(src, newBody);
    gitPinFixture(root, ["clone", "--bare", src, bare]);
    gitPinFixture(bare, [
      "config",
      "uploadpack.allowReachableSHA1InWant",
      "true",
    ]);
    // --no-local: a path clone hard-links .git/objects, so --depth=1 would
    // still contain the older SHA and miss the shallow-checkout attack.
    gitPinFixture(root, ["clone", "--depth=1", "--no-local", bare, clone]);
    fn(clone, oldSha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * @param {string} dir
 * @param {string} body
 * @returns {string}
 */
function commitFixtureCow(dir, body) {
  const wf = join(dir, ".github", "workflows");
  mkdirSync(wf, { recursive: true });
  writeFileSync(join(wf, "neon-rehearsal-cow.yml"), body);
  gitPinFixture(dir, ["add", TRUSTED_CALLEE_PATH]);
  gitPinFixture(dir, ["commit", "-m", "cow"]);
  return gitPinFixture(dir, ["rev-parse", "HEAD"]).trim();
}

/**
 * Commit a minimal trusted caller whose `uses:` is the whole pin ref.
 * Needed so the squash-orphan fallback can observe whether that value
 * is unchanged from merge-base and origin/main.
 *
 * @param {string} dir
 * @param {string} sha
 */
function commitFixtureCaller(dir, sha) {
  const wf = join(dir, ".github", "workflows");
  mkdirSync(wf, { recursive: true });
  writeFileSync(
    join(wf, "neon-schema-rehearsal.yml"),
    `jobs:\n  neon-schema-rehearsal:\n    uses: ${fixtureCowUses(sha)}\n`
  );
  gitPinFixture(dir, ["add", TRUSTED_CALLER_FILE_PATH]);
  gitPinFixture(dir, ["commit", "-m", "caller"]);
}

/**
 * @param {string} sha
 */
function fixtureCowUses(sha) {
  return `${COW_USES_PREFIX}${sha}`;
}

for (const [workflowName, realCow] of realCows) {
describe(workflowName, () => {
test("pull_request schema-migration-guard.yml does not interpolate NEON_API_KEY (#1437)", () => {
  assertPullRequestGuardHasNoNeonKey(realGuard);
});

test("neon-schema-rehearsal.yml is a pull_request_target caller SHA-pinned to the cow", () => {
  const realCaller = loadRealCaller();
  assertCallerTrustBoundary(realCaller);
  assertCallerPermissions(realCaller);
  assertDetectReadsPrAsGitData(realCaller);
  assertDetectFetchesAreAuthenticated(realCaller);
});

/**
 * @param {unknown} doc
 * @returns {{ run: string, env: Record<string, string> }}
 */
function findDetectStep(doc) {
  const steps =
    /** @type {{ jobs?: Record<string, { steps?: unknown[] }> }} */ (doc).jobs?.[
      "detect-prisma-paths"
    ]?.steps ?? [];
  const step = steps.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      /** @type {{ id?: unknown }} */ (entry).id === "detect"
  );
  assert.ok(step, "missing detect step (id: detect)");
  return /** @type {{ run: string, env: Record<string, string> }} */ (step);
}

test("detect-prisma-paths fetches carry the job token (credential-free checkout)", () => {
  const realCaller = loadRealCaller();
  assert.doesNotThrow(() => assertDetectFetchesAreAuthenticated(realCaller));

  const noToken = structuredClone(realCaller);
  const noTokenStep = findDetectStep(noToken);
  noTokenStep.env = {};
  assert.throws(
    () => assertDetectFetchesAreAuthenticated(noToken),
    /secrets\.GITHUB_TOKEN/
  );

  const noHeader = structuredClone(realCaller);
  const noHeaderStep = findDetectStep(noHeader);
  noHeaderStep.run = noHeaderStep.run.replace(
    /http\.https:\/\/github\.com\/\.extraheader/g,
    "http.other.extraheader"
  );
  assert.throws(
    () => assertDetectFetchesAreAuthenticated(noHeader),
    /extraheader/
  );
});

test("neon-rehearsal-cow.yml authenticates its caller and isolates NEON_API_KEY from PR code", () => {
  assertCowTrustBoundary(realCow);
});

test("guard-helper pin check is destination- and chmod-bound (non-vacuity)", () => {
  assertGuardHelperPinnedInEveryGuardJob(realCow);

  const wrongDest = structuredClone(realCow);
  let rewrote = 0;
  for (const job of Object.values(
    /** @type {{ jobs: Record<string, { steps?: Array<{ run?: string }> }> }} */ (
      wrongDest
    ).jobs
  )) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run !== "string") continue;
      if (!/cp\s+scripts\/lib\/is-main\.mjs/.test(step.run)) continue;
      // Copies the helper, but not next to the guard the runner executes.
      step.run = step.run.replace(
        /cp scripts\/lib\/is-main\.mjs "\$\{\{ [^}]*\}\}\/lib\/is-main\.mjs"|cp scripts\/lib\/is-main\.mjs "\$\{DEST\}\/lib\/is-main\.mjs"/g,
        'cp scripts/lib/is-main.mjs "./is-main.mjs"'
      );
      rewrote += 1;
    }
  }
  assert.ok(rewrote > 0, "mutation must have rewritten at least one cp");
  assert.throws(
    () => assertGuardHelperPinnedInEveryGuardJob(wrongDest),
    /runner temp/
  );

  const noChmod = structuredClone(realCow);
  for (const job of Object.values(
    /** @type {{ jobs: Record<string, { steps?: Array<{ run?: string }> }> }} */ (
      noChmod
    ).jobs
  )) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run !== "string") continue;
      if (!/chmod\s+a-w/.test(step.run)) continue;
      step.run = step.run.slice(0, step.run.indexOf("chmod a-w"));
    }
  }
  assert.throws(
    () => assertGuardHelperPinnedInEveryGuardJob(noChmod),
    /chmod a-w/
  );

  // The class this file's header warns about: a decoy comment naming the right
  // path while the real cp/chmod land somewhere the guard cannot import from.
  const decoyComments = structuredClone(realCow);
  let decoyed = 0;
  for (const job of Object.values(
    /** @type {{ jobs: Record<string, { steps?: Array<{ run?: string }> }> }} */ (
      decoyComments
    ).jobs
  )) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run !== "string") continue;
      if (!/cp\s+scripts\/lib\/is-main\.mjs/.test(step.run)) continue;
      step.run = step.run
        // Drops the /lib/ segment: exactly the ERR_MODULE_NOT_FOUND shape.
        .replace(/\/lib\/is-main\.mjs"/g, '/is-main.mjs"')
        .concat(
          '\n          # pinned helper: "${DEST}/lib/is-main.mjs"\n' +
            '          echo "wrote ${DEST}/lib/is-main.mjs"\n'
        );
      decoyed += 1;
    }
  }
  assert.ok(decoyed > 0, "decoy mutation must have rewritten at least one step");
  assert.throws(
    () => assertGuardHelperPinnedInEveryGuardJob(decoyComments),
    /runner temp/
  );
});

test("inventory: only allowlisted workflows read NEON_API_KEY or call the callee", () => {
  assertNeonWorkflowInventory(realWorkflows);
  const allowlisted = [...NEON_API_KEY_WORKFLOW_ALLOWLIST].sort();
  const present = Object.keys(realWorkflows)
    .filter((name) => NEON_API_KEY_WORKFLOW_ALLOWLIST.includes(name))
    .sort();
  assert.deepEqual(
    present,
    allowlisted,
    "every allowlisted workflow must exist on disk (inventory is not a comment)"
  );
});

test("v2 inventory entry admits only the exact reusable workflow path", () => {
  const v2 = realWorkflows["neon-rehearsal-cow-v2.yml"];
  assertNeonWorkflowInventory({ "neon-rehearsal-cow-v2.yml": v2 });
});

test("v3 inventory entry admits only the exact additive workflow path", () => {
  const v2 = realWorkflows["neon-rehearsal-cow-v2.yml"];
  const v3 = realWorkflows["neon-rehearsal-cow-v3.yml"];
  assertNeonWorkflowInventory({ "neon-rehearsal-cow-v3.yml": v3 });
  for (const name of ["neon-rehearsal-cow-v4.yml", "neon-rehearsal-cow-v3.yaml"]) {
    assert.throws(() => assertNeonWorkflowInventory({ [name]: v2 }), /outside the allowlist/);
  }
});

test("inventory: unallowlisted v1 and v2 callers cannot bypass detection with inherited secrets", () => {
  for (const callee of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v2.yml", "neon-rehearsal-cow-v3.yml"]) {
    for (const uses of [
      `./.github/workflows/${callee}`,
      `$/.github/workflows/${callee}`,
      ...["The-AIE/conference-os", "the-aie/conference-os", "The-AIE/Conference-OS"].map(
        repo => `${repo}/.github/workflows/${callee}@0123456789abcdef0123456789abcdef01234567`
      ),
    ]) {
      for (const secrets of ["inherit", undefined]) {
        const doc = {
          jobs: {
            rehearsal: {
              uses,
              ...(secrets ? { secrets } : {}),
            },
          },
        };
        assert.throws(
          () => assertNeonWorkflowInventory({ "unexpected-caller.yml": doc }),
          /workflow\(s\) call .* outside .*unexpected-caller\.yml/,
          `${uses} must be classified as a caller even without an explicit key reference`
        );
        assertNeonWorkflowInventory({ "neon-schema-rehearsal.yml": doc });
      }
    }
  }
});

test("inventory: caller rejection names both supported reusable workflow files", () => {
  assert.throws(
    () => assertNeonWorkflowInventory({
      "unexpected-caller.yml": {
        jobs: {
          rehearsal: {
            uses: "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@0123456789abcdef0123456789abcdef01234567",
            secrets: "inherit",
          },
        },
      },
    }),
    /workflow\(s\) call neon-rehearsal-cow\.yml or neon-rehearsal-cow-v2\.yml outside /
  );
});

test("inventory: allowlisted neon-schema-rehearsal workflow remains valid with either callee", () => {
  for (const callee of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v2.yml"]) {
    const doc = structuredClone(realWorkflows["neon-schema-rehearsal.yml"]);
    let changed = 0;
    for (const job of Object.values(doc.jobs)) {
      if (typeof job.uses !== "string") continue;
      job.uses = job.uses.replace("neon-rehearsal-cow.yml@", `${callee}@`);
      changed += 1;
    }
    assert.ok(changed > 0, "fixture must exercise a real reusable-workflow call");
    assertNeonWorkflowInventory({ "neon-schema-rehearsal.yml": doc });
  }
});

function assertV3CallerRewrite(doc) {
  for (const id of ["neon-schema-rehearsal", "neon-cow-delete"]) {
    assert.equal(doc.jobs[id].uses.split("@")[0], `${TRUSTED_REPOSITORY}/.github/workflows/neon-rehearsal-cow-v3.yml`);
    assertShaPinnedCowUses(doc.jobs[id].uses);
  }
  assertCallerTrustBoundary(doc);
  assertNeonWorkflowInventory({ "neon-schema-rehearsal.yml": doc });
}
test("inventory: additive v3 remains valid for the allowlisted schema caller", () => {
  const doc = structuredClone(realWorkflows["neon-schema-rehearsal.yml"]);
  for (const job of Object.values(doc.jobs)) {
    if (typeof job.uses === "string") {
      job.uses = job.uses.replace("neon-rehearsal-cow-v2.yml@", "neon-rehearsal-cow-v3.yml@");
    }
  }
  assertV3CallerRewrite(doc);
  for (const id of ["neon-schema-rehearsal", "neon-cow-delete"]) {
    for (const path of ["neon-rehearsal-cow-v2.yml", "neon-rehearsal-cow-v3.yaml"]) {
      const broken = structuredClone(doc);
      broken.jobs[id].uses = broken.jobs[id].uses.replace("neon-rehearsal-cow-v3.yml", path);
      assert.throws(() => assertV3CallerRewrite(broken));
    }
  }
});

test("inventory: caller matching is limited to the exact supported reusable workflow files", () => {
  for (const path of [
    "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-v4.yml",
    "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-v2.yaml",
    "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml.extra",
    "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-v2.yml.extra",
    "other/The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml",
    "other/conference-os/.github/workflows/neon-rehearsal-cow-v2.yml",
    "The-AIE/conference-os/.github/workflows/Neon-rehearsal-cow-v2.yml",
    "The-AIE/conference-os/.github/Workflows/neon-rehearsal-cow.yml",
  ]) {
    assertNeonWorkflowInventory({
      "unrelated-workflow.yml": {
        jobs: { unrelated: { uses: `${path}@0123456789abcdef0123456789abcdef01234567` } },
      },
    });
  }
});

test("inventory: relative caller paths are exact and cannot carry a ref", () => {
  for (const prefix of ["./", "$/"]) {
    for (const callee of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v2.yml", "neon-rehearsal-cow-v3.yml"]) {
      for (const suffix of ["@main", ".extra", ".yaml"]) {
        assertNeonWorkflowInventory({ "unrelated.yml": {
          jobs: { unrelated: { uses: `${prefix}.github/workflows/${callee}${suffix}` } },
        } });
      }
    }
  }
});

test("neon-rehearsal-baseline-sync.yml earns its NEON_API_KEY entry: dispatch/push-to-main/schedule only, never PR code", () => {
  const doc =
    /** @type {{ on?: Record<string, unknown>, jobs?: Record<string, { steps?: Array<Record<string, unknown>> }> }} */ (
      realWorkflows["neon-rehearsal-baseline-sync.yml"]
    );
  assert.ok(doc, "neon-rehearsal-baseline-sync.yml must exist on disk");
  assert.deepEqual(
    Object.keys(doc.on ?? {}).sort(),
    ["push", "schedule", "workflow_dispatch"],
    "only workflow_dispatch, a push to main, or a schedule may trigger it; a PR-driven trigger would run PR code beside NEON_API_KEY"
  );
  const pushOn =
    /** @type {{ branches?: unknown }} */ (doc.on ?? {})["push"];
  assert.deepEqual(
    pushOn?.branches,
    ["main"],
    "push trigger must be scoped to main only - push runs already-merged code, but a broader branch filter would defeat that guarantee"
  );
  const scheduleOn = /** @type {unknown} */ ((doc.on ?? {})["schedule"]);
  assert.ok(
    Array.isArray(scheduleOn) && scheduleOn.length > 0,
    "schedule trigger must be a non-empty list of cron entries"
  );
  for (const entry of scheduleOn) {
    assert.deepEqual(
      Object.keys(/** @type {Record<string, unknown>} */ (entry)),
      ["cron"],
      "a schedule entry carries only a cron expression - GitHub always runs it from the default branch, so it can never reach PR code"
    );
  }
  for (const [id, job] of Object.entries(doc.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (!/actions\/checkout/.test(String(step.uses ?? ""))) continue;
      const inputs =
        /** @type {{ with?: Record<string, unknown> }} */ (step).with ?? {};
      assert.ok(
        !Object.hasOwn(inputs, "ref") && !Object.hasOwn(inputs, "repository"),
        `job ${id} must check out the default branch, never a PR ref or another repository`
      );
    }
  }
  const prControlled = collectStrings(doc)
    .filter(([, value]) =>
      /github\.event\.pull_request|refs\/pull\/|github\.head_ref/.test(value)
    )
    .map(([path]) => path);
  assert.deepEqual(
    prControlled,
    [],
    `must not reference PR-controlled values; got ${JSON.stringify(prControlled)}`
  );
});

test("SHA pin on the real caller resolves to this tree's selected rehearsal workflow", () => {
  const realCaller = loadRealCaller();
  const uses = String(
    /** @type {{ jobs?: Record<string, { uses?: string }> }} */ (realCaller)
      .jobs?.["neon-schema-rehearsal"]?.uses ?? ""
  );
  assertShaPinnedCowUses(uses, "real caller");
  const result = assertPinnedCalleeMatchesTree({
    uses,
    currentCallee: readFileSync(join(repoRoot, uses.split("@")[0].slice(`${TRUSTED_REPOSITORY}/`.length))),
    cwd: repoRoot,
  });
  const sha = uses.split("@")[1];
  // A present (or fetchable) pin MUST take the strong byte-equality
  // check. Only a fetch-proven unreachable pin (post-squash) may take
  // merge-base — local cat-file absence is not that signal.
  assert.equal(
    result.mode,
    pinnedCommitExists(repoRoot, sha) ? "pinned" : "merge-base"
  );
});

const CALLEE_A = "callee-content-a\n";
const CALLEE_B = "callee-content-b\n";

test("pin content (a) present SHA + matching callee passes (strong path)", () => {
  withPinFixture(CALLEE_A, {}, (dir, sha) => {
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(sha),
      currentCallee: CALLEE_A,
      cwd: dir,
    });
    assert.equal(result.mode, "pinned", "matching present pin must use git show, not merge-base");
    // Mutation: same present pin, different current bytes → must fail the
    // strong check. Proves (a) is not a skip-green.
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(sha),
          currentCallee: CALLEE_B,
          cwd: dir,
        }),
      /must address this tree's neon-rehearsal-cow\.yml/
    );
  });
  // Callee-change PR: re-pin to a commit on this branch that has the new
  // content. merge-base still has the old callee. The strong path must
  // PASS — comparing merge-base first would false-gate a legitimate
  // re-pin (the exact PR #1529 shape that arms the landmine).
  withPinFixture(CALLEE_A, { extraCommit: CALLEE_B }, (dir) => {
    const head = gitPinFixture(dir, ["rev-parse", "HEAD"]).trim();
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(head),
      currentCallee: CALLEE_B,
      cwd: dir,
    });
    assert.equal(result.mode, "pinned");
  });
});

test("pin content (b) present SHA + different callee fails", () => {
  withPinFixture(CALLEE_A, { extraCommit: CALLEE_B }, (dir, sha) => {
    assert.equal(pinnedCommitExists(dir, sha), true);
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(sha),
          currentCallee: CALLEE_B,
          cwd: dir,
        }),
      /must address this tree's neon-rehearsal-cow\.yml/
    );
    // Mutation: restore matching current bytes → the strong path passes.
    // Proves (b) failed on content, not on reachability.
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(sha),
      currentCallee: CALLEE_A,
      cwd: dir,
    });
    assert.equal(result.mode, "pinned");
  });
});

test("pin content (c) orphaned SHA + merge-base matches passes (squash fallback)", () => {
  // Legit squash-orphan: uses: on main still names the now-orphaned SHA.
  withPinFixture(CALLEE_A, { callerUses: UNREACHABLE_PIN_SHA }, (dir) => {
    assert.equal(pinnedCommitExists(dir, UNREACHABLE_PIN_SHA), false);
    assert.equal(
      tryFetchPinnedCommit(dir, UNREACHABLE_PIN_SHA),
      "not-on-remote",
      "fallback is allowed only after fetch proves the pin is not on origin"
    );
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
      currentCallee: CALLEE_A,
      cwd: dir,
    });
    assert.equal(result.mode, "merge-base", "orphaned pin must take the squash fallback, not skip");
    // Mutation: drift the current callee from main → must fail.
    // Proves (c) compared content, not "object missing ⇒ pass".
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
          currentCallee: CALLEE_B,
          cwd: dir,
        }),
      /squash-orphan|different callee content|no orphan allowance/
    );
    // Mutation: a different nonexistent pin with matching callee must fail.
    // Proves (c) required uses: unchanged, not "any orphan + matching callee".
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(OTHER_UNREACHABLE_PIN_SHA),
          currentCallee: CALLEE_A,
          cwd: dir,
        }),
      /changes the uses: pin|must name a fetchable/
    );
  });
});

test("pin content (c-re-pin) changing uses: to a nonexistent SHA is rejected even if callee content matches", () => {
  // Residual hole after round 2: an arbitrary nonexistent pin was accepted
  // whenever callee bytes matched main. A re-pin must be fetchable.
  withPinFixture(CALLEE_A, { callerUses: true }, (dir, sha) => {
    assert.equal(pinnedCommitExists(dir, UNREACHABLE_PIN_SHA), false);
    assert.equal(
      tryFetchPinnedCommit(dir, UNREACHABLE_PIN_SHA),
      "not-on-remote"
    );
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
          currentCallee: CALLEE_A,
          cwd: dir,
        }),
      /changes the uses: pin|must name a fetchable/
    );
    // Mutation: restore the original uses: value (present, matching) →
    // strong path. Proves (c-re-pin) failed because uses: changed, not
    // because callee content drifted.
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(sha),
      currentCallee: CALLEE_A,
      cwd: dir,
    });
    assert.equal(result.mode, "pinned");
  });
});

test("pin content (c-closed) local absence with matching merge-base is not an orphan without fetch proof", () => {
  // Recreates the false-positive: origin/main ref exists, current == merge-base,
  // pin is missing locally, but fetch cannot prove the SHA is absent from the
  // remote (no origin remote). Must FAIL, not take the squash fallback.
  withPinFixture(CALLEE_A, { originMain: false }, (dir, sha) => {
    gitPinFixture(dir, ["remote", "remove", "origin"]);
    gitPinFixture(dir, ["update-ref", "refs/remotes/origin/main", sha]);
    assert.equal(pinnedCommitExists(dir, UNREACHABLE_PIN_SHA), false);
    assert.equal(tryFetchPinnedCommit(dir, UNREACHABLE_PIN_SHA), "cannot-verify");
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
          currentCallee: CALLEE_A,
          cwd: dir,
        }),
      /cannot-verify is not is-safe/
    );
  });
});

test("pin content (d) orphaned SHA + merge-base differs fails", () => {
  withPinFixture(
    CALLEE_A,
    { extraCommit: CALLEE_B, callerUses: UNREACHABLE_PIN_SHA },
    (dir) => {
      assert.equal(pinnedCommitExists(dir, UNREACHABLE_PIN_SHA), false);
      assert.throws(
        () =>
          assertPinnedCalleeMatchesTree({
            uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
            currentCallee: CALLEE_B,
            cwd: dir,
          }),
        /no orphan allowance|squash-orphan|different callee content/
      );
      // Mutation: current bytes restored to main → fallback passes.
      // Proves (d) failed on the PR changing the callee, not on the SHA itself.
      const result = assertPinnedCalleeMatchesTree({
        uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
        currentCallee: CALLEE_A,
        cwd: dir,
      });
      assert.equal(result.mode, "merge-base");
    }
  );
});

test("pin content (e) neither pinned object nor merge-base resolvable fails", () => {
  withPinFixture(
    CALLEE_A,
    { originMain: false, callerUses: UNREACHABLE_PIN_SHA },
    (dir) => {
      assert.equal(pinnedCommitExists(dir, UNREACHABLE_PIN_SHA), false);
      assert.throws(
        () =>
          assertPinnedCalleeMatchesTree({
            uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
            currentCallee: CALLEE_A,
            cwd: dir,
          }),
        /cannot-verify is not is-safe/
      );
      // Mutation: push HEAD to origin/main so merge-base is resolvable with
      // matching content → (c). Proves (e) failed because verification was
      // impossible, not because an orphaned pin is always refused (that would
      // be a false gate on main after squash).
      gitPinFixture(dir, ["push", "-u", "origin", "HEAD:refs/heads/main"]);
      const result = assertPinnedCalleeMatchesTree({
        uses: fixtureCowUses(UNREACHABLE_PIN_SHA),
        currentCallee: CALLEE_A,
        cwd: dir,
      });
      assert.equal(result.mode, "merge-base");
    }
  );
  // Present pin whose tree lacks the callee file must FAIL, not fall back
  // to merge-base (merge-base can match current and would skip-green).
  withPinFixture(CALLEE_A, {}, (dir) => {
    gitPinFixture(dir, ["rm", "-f", TRUSTED_CALLEE_PATH]);
    gitPinFixture(dir, ["commit", "-m", "drop-cow"]);
    const head = gitPinFixture(dir, ["rev-parse", "HEAD"]).trim();
    assert.equal(pinnedCommitExists(dir, head), true);
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(head),
          currentCallee: CALLEE_A,
          cwd: dir,
        }),
      /cannot-verify is not is-safe/
    );
  });
});

test("pin content (f) older different-callee pin under a shallow checkout is rejected", () => {
  withShallowOlderPinFixture(CALLEE_A, CALLEE_B, (dir, oldSha) => {
    assert.equal(
      pinnedCommitExists(dir, oldSha),
      false,
      "precondition: shallow clone must not contain the older pin"
    );
    assert.throws(
      () =>
        assertPinnedCalleeMatchesTree({
          uses: fixtureCowUses(oldSha),
          currentCallee: CALLEE_B,
          cwd: dir,
        }),
      /must address this tree's neon-rehearsal-cow\.yml/
    );
    // Fetch-before-fallback retrieved the older pin; the strong check then
    // failed on bytes. Proves the shallow-older-pin attack cannot skip-green
    // through the squash fallback.
    assert.equal(
      pinnedCommitExists(dir, oldSha),
      true,
      "fetch-before-fallback must retrieve the older pin from origin"
    );
    // Mutation: current bytes match the fetched older pin → strong path
    // passes. Proves (f) failed on content, not on reachability.
    const result = assertPinnedCalleeMatchesTree({
      uses: fixtureCowUses(oldSha),
      currentCallee: CALLEE_A,
      cwd: dir,
    });
    assert.equal(result.mode, "pinned");
  });
});

test("assertTrustedCaller accepts the control-plane path and rejects others", () => {
  const good = {
    eventName: TRUSTED_EVENT_NAME,
    workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
    repository: TRUSTED_REPOSITORY,
    jobId: "provision",
  };
  assert.doesNotThrow(() => assertTrustedCaller(good));
  assert.doesNotThrow(() =>
    assertTrustedCaller({ ...good, jobId: "cleanup" })
  );
  assert.doesNotThrow(() =>
    assertTrustedCaller({ ...good, workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/release` })
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, jobId: "" }),
    /empty github\.job/
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, jobId: undefined }),
    /empty github\.job/
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, jobId: "rehearse" }),
    /provision, cleanup/
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, jobId: "apply" }),
    /provision, cleanup/
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, jobId: "neon-cow" }),
    /provision, cleanup/
  );
  assert.throws(
    () => assertTrustedCaller({ ...good, eventName: "pull_request" }),
    /pull_request_target/
  );
  assert.throws(
    () =>
      assertTrustedCaller({
        ...good,
        workflowRef: `The-AIE/conference-os/.github/workflows/evil.yml@refs/heads/main`,
      }),
    /workflow file path|trusted control-plane|names the caller/
  );
  assert.throws(
    () =>
      assertTrustedCaller({
        ...good,
        workflowRef: `${TRUSTED_CALLER_PATH}@refs/pull/1/merge`,
      }),
    /caller ref/
  );
  assert.throws(
    () =>
      assertTrustedCaller({
        ...good,
        workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/attacker`,
      }),
    /caller ref/
  );
});

const GOOD_CALLER_CTX = {
  eventName: TRUSTED_EVENT_NAME,
  workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
  repository: TRUSTED_REPOSITORY,
  jobId: "provision",
};

const CALLEE_WORKFLOW_REF = `${TRUSTED_REPOSITORY}/${TRUSTED_CALLEE_PATH}@refs/heads/main`;
const PATH_CHECK_NEEDLE = "if (parsed.filePath !== TRUSTED_CALLER_FILE_PATH)";
const COW_GUARD_SOURCE = join(repoRoot, "scripts/neon-rehearsal-cow-guard.mjs");
const IS_MAIN_SOURCE = join(repoRoot, "scripts/lib/is-main.mjs");

/**
 * Mutation fixtures import a copy of the guard from a temp dir. The
 * shipping file now loads ./lib/is-main.mjs, so the fixture must ship
 * that helper too (same layout as the workflow pin into $RUNNER_TEMP).
 * @param {string} dir
 * @param {string} source
 * @returns {string}
 */
function writeMutatedCowGuard(dir, source) {
  mkdirSync(join(dir, "lib"), { recursive: true });
  const file = join(dir, "neon-rehearsal-cow-guard.mjs");
  writeFileSync(file, source);
  writeFileSync(join(dir, "lib", "is-main.mjs"), readFileSync(IS_MAIN_SOURCE));
  return file;
}

test("path derived from workflow_ref is mandatory and is the caller file, not TRUSTED_CALLEE_PATH", () => {
  const parsedCaller = parseWorkflowRef(GOOD_CALLER_CTX.workflowRef);
  assert.equal(parsedCaller.filePath, TRUSTED_CALLER_FILE_PATH);
  assert.doesNotThrow(() => assertTrustedWorkflowPath(GOOD_CALLER_CTX.workflowRef));

  const parsedCallee = parseWorkflowRef(CALLEE_WORKFLOW_REF);
  assert.equal(
    parsedCallee.filePath,
    TRUSTED_CALLEE_PATH,
    "control: this fixture's derived path is TRUSTED_CALLEE_PATH (the callee YAML)"
  );
  assert.notEqual(parsedCallee.filePath, TRUSTED_CALLER_FILE_PATH);

  // github.workflow_ref names the caller. A derived path of the callee file
  // must throw — this is the check that was dead when it read an empty
  // job.workflow_file_path.
  assert.throws(
    () => assertTrustedWorkflowPath(CALLEE_WORKFLOW_REF),
    /github\.workflow_ref names the caller, not /
  );
  assert.throws(
    () =>
      assertTrustedCaller({
        ...GOOD_CALLER_CTX,
        workflowRef: CALLEE_WORKFLOW_REF,
      }),
    /github\.workflow_ref names the caller, not /
  );

  assert.throws(() => parseWorkflowRef(""), /malformed github.workflow_ref/);
  assert.throws(() => parseWorkflowRef("no-at-sign"), /malformed github.workflow_ref/);
  assert.throws(
    () => parseWorkflowRef("The-AIE/conference-os/README.md@refs/heads/main"),
    /\.github\/workflows\//
  );
});

test("mutation: removing the derived-path inequality accepts TRUSTED_CALLEE_PATH", async () => {
  const source = readFileSync(COW_GUARD_SOURCE, "utf8");
  assert.ok(
    source.includes(PATH_CHECK_NEEDLE),
    `guard must contain ${PATH_CHECK_NEEDLE} so this mutation is real`
  );
  const mutated = source.replace(PATH_CHECK_NEEDLE, "if (false)");
  assert.notEqual(mutated, source, "mutation must change the source");
  const dir = mkdtempSync(join(tmpdir(), "cow-guard-path-mut-"));
  const file = writeMutatedCowGuard(dir, mutated);
  try {
    const mod = await import(`${pathToFileURL(file).href}?mut=${Date.now()}`);
    const parsed = mod.parseWorkflowRef(CALLEE_WORKFLOW_REF);
    assert.equal(parsed.filePath, TRUSTED_CALLEE_PATH);
    assert.doesNotThrow(() => mod.assertTrustedWorkflowPath(CALLEE_WORKFLOW_REF));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assertDeleteTarget accepts this run's namespace and refuses arbitrary ids/names", () => {
  const ids = { prNumber: "1442", runId: "99" };
  const name = expectedRehearsalBranchName(ids);
  assert.equal(name, "cow/pr-1442-99");
  assert.doesNotThrow(() => assertDeleteTarget({ branchName: name, ...ids }));
  assert.throws(
    () => assertDeleteTarget({ branchName: "main", ...ids }),
    /namespace/
  );
  assert.throws(
    () => assertDeleteTarget({ branchName: "cow/pr-1-2", ...ids }),
    /expected/
  );
  assert.throws(
    () => assertDeleteTarget({ branchName: "ci-rehearsal-pr-1442-99-1", ...ids }),
    /namespace/
  );
  assert.throws(
    () => assertDeleteTarget({ branchName: "cow/pr-1442-99-1", ...ids }),
    /namespace/
  );
  assert.throws(
    () => assertDeleteTarget({ branchName: "br-production-xyz", ...ids }),
    /namespace/
  );
});

test("assertShaPinnedCowUses requires 40-hex and rejects @main", () => {
  assert.doesNotThrow(() =>
    assertShaPinnedCowUses(
      "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@0123456789abcdef0123456789abcdef01234567"
    )
  );
  assert.throws(
    () =>
      assertShaPinnedCowUses(
        "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@main"
      ),
    /mutable ref/
  );
  assert.throws(
    () =>
      assertShaPinnedCowUses(
        "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@deadbeef"
      ),
    /40-hex SHA pin/
  );
});

test("mutation (i) relative uses: ./ follows the caller commit and fails the pin", () => {
  const doc = load(readFileSync(join(FIXTURES, "i-relative-uses.yml"), "utf8"));
  assert.throws(() => assertCallerTrustBoundary(doc), /relative \.\/ path|must be |40-hex/);
});

test("mutation (j) pull_request caller is merge-ref YAML and fails the trigger pin", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "j-pull-request-caller.yml"), "utf8")
  );
  assert.throws(() => assertCallerTrustBoundary(doc), /pull_request/);
});

test("mutation (k) NEON_API_KEY on the caller rehearsal job fails the caller pin", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "k-secret-on-rehearsal-job.yml"), "utf8")
  );
  assert.throws(() => assertCallerTrustBoundary(doc), /NEON_API_KEY/);
});

test("mutation (l) cow workflow with pull_request trigger fails workflow_call-only", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "l-cow-pull-request.yml"), "utf8")
  );
  assert.throws(() => assertCowTrustBoundary(doc), /workflow_call-only/);
});

test("mutation (m) delete job without if: always() fails the cleanup pin", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "m-delete-without-always.yml"), "utf8")
  );
  assert.throws(() => assertCallerTrustBoundary(doc), /always\(\)/);
});

test("mutation (n) putting NEON_API_KEY back on the pull_request guard fails", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "n-secret-on-pull-request-guard.yml"), "utf8")
  );
  assert.throws(
    () => assertPullRequestGuardHasNoNeonKey(doc),
    /must not interpolate secrets\.NEON_API_KEY/
  );
});

test("mutation (o) added malicious caller of the callee fails the inventory", () => {
  const malicious = load(
    readFileSync(join(FIXTURES, "o-malicious-caller.yml"), "utf8")
  );
  const docs = { ...realWorkflows, "o-malicious-caller.yml": malicious };
  assert.throws(
    () => assertNeonWorkflowInventory(docs),
    /o-malicious-caller\.yml/
  );
});

test("mutation (p) mutable @main pin fails SHA pin", () => {
  const doc = load(readFileSync(join(FIXTURES, "p-mutable-ref.yml"), "utf8"));
  assert.throws(() => assertCallerTrustBoundary(doc), /mutable ref|40-hex/);
});

test("mutation (q) DATABASE_URL as a reusable-workflow output fails (must stay callee-internal)", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "q-masked-job-output.yml"), "utf8")
  );
  assert.throws(
    () => assertCowTrustBoundary(doc),
    /database_url|workflow_call-only|neon-cow/
  );
});

test("guard CLI authenticate-caller / delete-target / expected-branch-name", () => {
  const guard = join(repoRoot, "scripts/neon-rehearsal-cow-guard.mjs");
  const goodEnv = {
    ...process.env,
    EVENT_NAME: "pull_request_target",
    WORKFLOW_REF: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
    REPOSITORY: TRUSTED_REPOSITORY,
    JOB_ID: "provision",
    PR_NUMBER: "1442",
    RUN_ID: "99",
    BRANCH_NAME: "cow/pr-1442-99",
  };
  const auth = execFileSync(process.execPath, [guard, "authenticate-caller"], {
    encoding: "utf8",
    env: goodEnv,
  });
  assert.match(auth, /caller authenticated/);
  const del = execFileSync(
    process.execPath,
    [guard, "authenticate-delete-target"],
    { encoding: "utf8", env: goodEnv }
  );
  assert.match(del, /delete target authenticated/);
  const expected = execFileSync(
    process.execPath,
    [guard, "expected-branch-name"],
    { encoding: "utf8", env: goodEnv }
  );
  assert.equal(expected, "cow/pr-1442-99");

  try {
    execFileSync(process.execPath, [guard, "authenticate-caller"], {
      encoding: "utf8",
      env: { ...goodEnv, EVENT_NAME: "pull_request" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.fail("authenticate-caller should reject pull_request");
  } catch (err) {
    const text = `${err instanceof Error ? err.message : ""} ${/** @type {{ stderr?: string }} */ (err).stderr ?? ""}`;
    assert.match(text, /pull_request_target/);
  }
  const cleanupAuth = execFileSync(
    process.execPath,
    [guard, "authenticate-caller"],
    { encoding: "utf8", env: { ...goodEnv, JOB_ID: "cleanup" } }
  );
  assert.match(cleanupAuth, /caller authenticated/);
  try {
    execFileSync(process.execPath, [guard, "authenticate-caller"], {
      encoding: "utf8",
      env: { ...goodEnv, JOB_ID: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.fail("authenticate-caller should reject empty JOB_ID");
  } catch (err) {
    const text = `${err instanceof Error ? err.message : ""} ${/** @type {{ stderr?: string }} */ (err).stderr ?? ""}`;
    assert.match(text, /empty github\.job/);
  }
  try {
    execFileSync(process.execPath, [guard, "authenticate-delete-target"], {
      encoding: "utf8",
      env: { ...goodEnv, BRANCH_NAME: "main" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.fail("authenticate-delete-target should reject main");
  } catch (err) {
    const text = `${err instanceof Error ? err.message : ""} ${/** @type {{ stderr?: string }} */ (err).stderr ?? ""}`;
    assert.match(text, /namespace/);
  }
});

test("real cow workflow: fork refusal first, fail-closed, no unsafe checkout, pin, baseline precondition", () => {
  assertForkRefusalIsFirst(realCow);
  assertForkRefusalFailsClosed(realCow);
  assertNoUnsafePrCheckout(realCow);
  assertGuardLoadedFromWorkflowPin(realCow);
  assertBaselineScrubbedPrecondition(realCow);
  assertSecretOnlyOnProvisionAndCleanup(realCow);
  assertKeyStepBeforePrCheckout(realCow);
  assertVerifiersFromRunnerTempBeforeNpmCi(realCow);
  assertCleanupSeparateJobNoRehearseOutputs(realCow);
  assertNamespacedNameShapeInWorkflow(realCow);
  assertKeyFreeInitAndLatePublish(realCow, workflowName);
  assertTrustedPostApplyGate(realCow);
  assertLedgerAttestation(realCow);
  assertSerializesAsYaml(realCow);
  assert.deepEqual(
    [...TRUSTED_CALLEE_JOB_ID],
    ["provision", "cleanup"],
    "TRUSTED_CALLEE_JOB_ID must be the provision/cleanup allowlist"
  );
});

test("mutation: swapping the first step fails only forkRefusalIsFirst (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const steps = neonCowSteps(doc);
  const originalFirst = steps[0];
  steps[0] = steps[1];
  steps[1] = originalFirst;
  assertOnlyHelperThrows(doc, "forkRefusalIsFirst", workflowName);
});

test("mutation: exit 0 on fork refusal fails only forkRefusalFailsClosed (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const step = findForkRefusalStep(doc);
  assert.ok(step && typeof step === "object");
  /** @type {{ run: string }} */ (step).run = stepRun(step).replace(
    /^\s*exit 1\s*$/m,
    "exit 0"
  );
  assertOnlyHelperThrows(doc, "forkRefusalFailsClosed", workflowName);
});

test("mutation: allow-unsafe-pr-checkout on merge-ref checkout fails only noUnsafePrCheckout (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const prCheckout = jobSteps(doc, "rehearse").find(
    (step) =>
      step &&
      typeof step === "object" &&
      isPrCheckoutRef(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "")
  );
  assert.ok(prCheckout && typeof prCheckout === "object");
  const withBlock =
    /** @type {{ with?: Record<string, unknown> }} */ (prCheckout).with;
  assert.ok(withBlock);
  withBlock["allow-unsafe-pr-checkout"] = true;
  assertOnlyHelperThrows(doc, "noUnsafePrCheckout", workflowName);
});

test("mutation: restoring job.workflow_file_path fails only guardPinnedToWorkflowRevision (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const auth = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === "Authenticate caller"
  );
  assert.ok(auth && typeof auth === "object");
  const env =
    /** @type {{ env?: Record<string, unknown> }} */ (auth).env ?? {};
  env.JOB_WORKFLOW_FILE_PATH = "${{ job.workflow_file_path }}";
  /** @type {{ env: Record<string, unknown> }} */ (auth).env = env;
  assertOnlyHelperThrows(doc, "guardPinnedToWorkflowRevision", workflowName);
});

test("mutation: guard checkout at github.sha fails only guardPinnedToWorkflowRevision (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const trustedCheckout = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      String(/** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? "") ===
        "${{ github.workflow_sha }}"
  );
  assert.ok(trustedCheckout && typeof trustedCheckout === "object");
  const withBlock =
    /** @type {{ with?: Record<string, unknown> }} */ (trustedCheckout).with;
  assert.ok(withBlock);
  withBlock.ref = "${{ github.sha }}";
  assertOnlyHelperThrows(doc, "guardPinnedToWorkflowRevision", workflowName);
});

test("mutation: dropping the baseline precondition fails only baselineScrubbedPrecondition (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const create = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === CREATE_STEP_NAME
  );
  assert.ok(create && typeof create === "object");
  /** @type {{ run: string }} */ (create).run = stepRun(create)
    .replace(/PRECONDITION:/g, "NOTE:")
    .replace(/scrubbed\/schema-only/g, "whatever-the-baseline-is")
    .replace(/cloned data/g, "the child role")
    .replace(/parent password/g, "the API key");
  assertOnlyHelperThrows(doc, "baselineScrubbedPrecondition", workflowName);
});

test("mutation: NEON_API_KEY on npm ci fails only secretOnlyOnProvisionAndCleanup (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const npmCi = jobSteps(doc, "rehearse").find((step) =>
    /npm ci --ignore-scripts/.test(stepRun(step))
  );
  assert.ok(npmCi && typeof npmCi === "object");
  /** @type {{ env?: Record<string, unknown> }} */ (npmCi).env = {
    .../** @type {{ env?: Record<string, unknown> }} */ (npmCi).env,
    NEON_API_KEY: "${{ secrets.NEON_API_KEY }}",
  };
  assertOnlyHelperThrows(doc, "secretOnlyOnProvisionAndCleanup", workflowName);
});

test("mutation: PR checkout on provision fails only keyStepBeforePrCheckout (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const steps = neonCowSteps(doc);
  steps.push({
    uses: "actions/checkout@v7",
    with: {
      ref: "refs/pull/${{ github.event.pull_request.number }}/merge",
      "persist-credentials": false,
    },
  });
  assertOnlyHelperThrows(doc, "keyStepBeforePrCheckout", workflowName);
});

test("mutation: PR-tree schema-diff-guard import fails only verifiersFromRunnerTempBeforeNpmCi (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const destructive = jobSteps(doc, "rehearse").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Reject destructive SQL in committed migrations"
  );
  assert.ok(destructive && typeof destructive === "object");
  const env =
    /** @type {{ env?: Record<string, unknown> }} */ (destructive).env ?? {};
  env.PINNED_DIFF_GUARD = "./scripts/schema-diff-guard.mjs";
  /** @type {{ env: Record<string, unknown> }} */ (destructive).env = env;
  /** @type {{ run: string }} */ (destructive).run =
    'import { inspectCommittedMigrations } from "./scripts/schema-diff-guard.mjs";\n';
  assertOnlyHelperThrows(doc, "verifiersFromRunnerTempBeforeNpmCi", workflowName);
});

test("mutation: bare always() on cleanup fails only cleanupSeparateJobNoRehearseOutputs (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const cleanup = jobById(doc, "cleanup");
  /** @type {{ if: unknown }} */ (cleanup).if = "always()";
  assertOnlyHelperThrows(doc, "cleanupSeparateJobNoRehearseOutputs", workflowName);
});

test("mutation: dropping the live == post-apply check fails only trustedPostApplyGate (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const steps = jobSteps(doc, "verify");
  const liveMatchIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === LIVE_MATCH_STEP_NAME
  );
  assert.ok(liveMatchIndex >= 0, "fixture must include the live-match step so this mutation is real");
  steps.splice(liveMatchIndex, 1);
  assertOnlyHelperThrows(doc, "trustedPostApplyGate", workflowName);
});

test("mutation: pointing live-match at the pre-apply baseline fails only trustedPostApplyGate (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const liveMatch = jobSteps(doc, "verify").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === LIVE_MATCH_STEP_NAME
  );
  assert.ok(liveMatch && typeof liveMatch === "object");
  /** @type {{ run: string }} */ (liveMatch).run = stepRun(liveMatch).replace(
    /rehearsal-post-apply/g,
    "rehearsal-rollback"
  );
  assertOnlyHelperThrows(doc, "trustedPostApplyGate", workflowName);
});

test("mutation: dropping the ledger attestation fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const applySteps = jobSteps(doc, "apply");
  const verifySteps = jobSteps(doc, "verify");
  const dropByName = (steps, name) => {
    const index = steps.findIndex(
      (step) =>
        step &&
        typeof step === "object" &&
        /** @type {{ name?: unknown }} */ (step).name === name
    );
    assert.ok(index >= 0, `fixture must include ${name} so this mutation is real`);
    steps.splice(index, 1);
  };
  dropByName(applySteps, ATTEST_LEDGER_STEP_NAME);
  dropByName(applySteps, REQUIRE_LEDGER_APPLIED_STEP_NAME);
  dropByName(applySteps, UPLOAD_LEDGER_STEP_NAME);
  dropByName(verifySteps, DOWNLOAD_LEDGER_STEP_NAME);
  dropByName(verifySteps, REASSERT_LEDGER_STEP_NAME);
  dropByName(verifySteps, RESTORE_LEDGER_STEP_NAME);
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: reverting attest-pending-ledger to filesystem-minus-live is visible in source", () => {
  const src = readFileSync(
    join(repoRoot, "scripts/neon-rehearsal-rollback.mjs"),
    "utf8"
  );
  const start = src.indexOf("export async function runAttestPendingLedger");
  const end = src.indexOf("export async function runAssertLedgerApplied");
  assert.ok(start >= 0, "runAttestPendingLedger must exist so this mutation is real");
  assert.ok(end > start, "runAssertLedgerApplied must follow runAttestPendingLedger");
  const body = src.slice(start, end);
  assert.match(
    body,
    /classifyTrustedMigrationDiff/,
    "pending set must be classified from a trusted git-object diff"
  );
  assert.match(body, /readTrustedGitRawDiff/);
  assert.doesNotMatch(
    body,
    /listFilesystemMigrationNames/,
    "runAttestPendingLedger must not scan prisma/migrations on disk"
  );
  assert.doesNotMatch(
    body,
    /newlyAppliedMigrationNames\(\s*applied\s*,\s*filesystem\s*\)/,
    "reverting pending = filesystem − live must turn this suite RED"
  );
});

test("mutation: dropping the trusted git raw diff fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const attest = jobSteps(doc, "apply").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === ATTEST_LEDGER_STEP_NAME
  );
  assert.ok(attest && typeof attest === "object");
  const original = stepRun(attest);
  assert.match(
    original,
    /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge/,
    "fixture must include the trusted git-object --raw diff so this mutation is real"
  );
  /** @type {{ run: string }} */ (attest).run = original.replace(
    /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge -- prisma\/migrations prisma\/schema\.prisma > "\$LEDGER\/trusted-diff\.raw"\n/,
    ""
  );
  assert.notEqual(stepRun(attest), original, "mutation must remove the git-object diff");
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: reverting trusted git raw diff to name-status fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const attest = jobSteps(doc, "apply").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === ATTEST_LEDGER_STEP_NAME
  );
  assert.ok(attest && typeof attest === "object");
  const original = stepRun(attest);
  assert.match(
    original,
    /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge/,
    "fixture must include --raw so this mutation is real"
  );
  /** @type {{ run: string }} */ (attest).run = original.replace(
    "git diff --raw -z --no-renames --abbrev=40 HEAD..refs/pr-merge",
    "git diff --name-status -z --no-renames HEAD..refs/pr-merge"
  );
  assert.notEqual(stepRun(attest), original, "mutation must revert --raw to name-status");
  assert.match(
    stepRun(attest),
    /git diff --name-status -z --no-renames HEAD\.\.refs\/pr-merge/,
    "mutated step must look like the round-8 command"
  );
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: reverting trusted git raw diff to non--z fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const attest = jobSteps(doc, "apply").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === ATTEST_LEDGER_STEP_NAME
  );
  assert.ok(attest && typeof attest === "object");
  const original = stepRun(attest);
  assert.match(
    original,
    /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge/,
    "fixture must include -z --no-renames --abbrev=40 so this mutation is real"
  );
  /** @type {{ run: string }} */ (attest).run = original.replace(
    "git diff --raw -z --no-renames --abbrev=40 HEAD..refs/pr-merge",
    "git diff --raw HEAD..refs/pr-merge"
  );
  assert.notEqual(stepRun(attest), original, "mutation must drop -z --no-renames --abbrev=40");
  assert.match(
    stepRun(attest),
    /git diff --raw HEAD\.\.refs\/pr-merge/,
    "mutated step must look like a non--z raw diff"
  );
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: dropping overlay blob-OID binding fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const applySteps = jobSteps(doc, "apply");
  const index = applySteps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === OVERLAY_BLOB_STEP_NAME
  );
  assert.ok(index >= 0, "fixture must include overlay blob-OID binding so this mutation is real");
  applySteps.splice(index, 1);
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: dropping the capture non-empty guard fails only ledgerAttestation (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const stripNonempty = (step) => {
    assert.ok(step && typeof step === "object");
    /** @type {{ run: string }} */ (step).run = stepRun(step).replace(
      /node "\$\{PINNED_ROLLBACK\}" assert-capture-nonempty[^\n]*/g,
      "true"
    );
  };
  const provisionCapture = jobSteps(doc, "provision").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Capture pre-apply schema on rehearsal branch"
  );
  const postCapture = jobSteps(doc, "apply").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === POST_APPLY_CAPTURE_STEP_NAME
  );
  const verifyNonempty = jobSteps(doc, "verify").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === VERIFY_NONEMPTY_STEP_NAME
  );
  stripNonempty(provisionCapture);
  stripNonempty(postCapture);
  const verifySteps = jobSteps(doc, "verify");
  const nonemptyIndex = verifySteps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name === VERIFY_NONEMPTY_STEP_NAME
  );
  assert.ok(nonemptyIndex >= 0, "fixture must include the nonempty step so this mutation is real");
  verifySteps.splice(nonemptyIndex, 1);
  assert.ok(verifyNonempty, "fixture must include verify nonempty so this mutation is real");
  assertOnlyHelperThrows(doc, "ledgerAttestation", workflowName);
});

test("mutation: dropping namespaced-name shape check fails only namespacedNameShape (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const del = jobSteps(doc, "cleanup").find(
    (step) =>
      step &&
      typeof step === "object" &&
      /** @type {{ name?: unknown }} */ (step).name ===
        "Delete Neon rehearsal branch"
  );
  assert.ok(del && typeof del === "object");
  const original = stepRun(del);
  assert.match(
    original,
    /node "\$\{RESOURCES\}" delete/,
    "fixture must delete through the resources CLI so this mutation is real"
  );
  /** @type {{ run: string }} */ (del).run = original.replace(
    'node "${RESOURCES}" delete',
    "echo skip-delete"
  );
  assert.notEqual(stepRun(del), original, "mutation must remove the delete CLI");
  assertOnlyHelperThrows(doc, "namespacedNameShape", workflowName);
});

const keyFreeInitMutations = [
  {
    name: "mutation: dropping the initializer step fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const steps = jobSteps(doc, "provision");
      const index = steps.findIndex((step) => stepNameOf(step) === INIT_STEP_NAME);
      assert.ok(index >= 0, "fixture must include the initializer so this mutation is real");
      steps.splice(index, 1);
    },
  },
  {
    name: "mutation: publishing database_url from the create step fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const provision = jobById(doc, "provision");
      /** @type {{ outputs: { database_url: string } }} */ (provision).outputs.database_url =
        "${{ steps.create.outputs.database_url }}";
    },
  },
  {
    name: "mutation: NEON_API on the provision job env fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const provision = jobById(doc, "provision");
      /** @type {{ env: Record<string, unknown> }} */ (provision).env = {
        .../** @type {{ env?: Record<string, unknown> }} */ (provision).env,
        NEON_API: "https://console.neon.tech/api/v2",
      };
    },
  },
  {
    name: "mutation: bare npm ci on provision fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const npmCi = jobSteps(doc, "provision").find((step) =>
        /npm ci --ignore-scripts/.test(stepRun(step))
      );
      assert.ok(npmCi && typeof npmCi === "object", "fixture must include provision npm ci");
      /** @type {{ run: string }} */ (npmCi).run = "npm ci";
    },
  },
  {
    name: "mutation: a comment that mentions npm ci --ignore-scripts plus a bare npm ci fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const npmCi = jobSteps(doc, "provision").find((step) =>
        stripShellComments(stepRun(step))
          .split("\n")
          .some((line) => line.trim() === "npm ci --ignore-scripts")
      );
      assert.ok(npmCi && typeof npmCi === "object", "fixture must include provision npm ci");
      /** @type {{ run: string }} */ (npmCi).run = "# npm ci --ignore-scripts\nnpm ci";
    },
  },
  {
    name: "mutation: publishing before capture fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const steps = jobSteps(doc, "provision");
      const captureIndex = steps.findIndex((step) => stepNameOf(step) === CAPTURE_PRE_APPLY_STEP_NAME);
      const publishIndex = steps.findIndex(
        (step) => step && typeof step === "object" && /** @type {{ id?: unknown }} */ (step).id === "publish"
      );
      assert.ok(captureIndex >= 0 && publishIndex > captureIndex, "fixture order must be capture then publish");
      const [publish] = steps.splice(publishIndex, 1);
      steps.splice(captureIndex, 0, publish);
    },
  },
  {
    name: "mutation: inherited initializer launch fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const init = jobSteps(doc, "provision").find((step) => stepNameOf(step) === INIT_STEP_NAME);
      assert.ok(init && typeof init === "object");
      const original = stepRun(init);
      assert.match(original, /env -i/);
      const inherited = original.replace(
        /env -i[\s\S]*?node scripts\/neon-rehearsal-initialize\.mjs/,
        "node scripts/neon-rehearsal-initialize.mjs"
      );
      assert.notEqual(inherited, original, "mutation must remove the closed launch");
      assert.doesNotMatch(inherited, /env -i/);
      /** @type {{ run: string }} */ (init).run = inherited;
    },
  },
  {
    name: "mutation: raw Require DATABASE_URL add-mask fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const requireStep = jobSteps(doc, "provision").find(
        (step) => stepNameOf(step) === REQUIRE_DATABASE_URL_STEP_NAME
      );
      assert.ok(requireStep && typeof requireStep === "object");
      const original = stepRun(requireStep);
      assert.doesNotMatch(original, /::add-mask::/);
      /** @type {{ run: string }} */ (requireStep).run =
        `${original}\n          echo "::add-mask::\${DATABASE_URL}"\n`;
      assert.match(stepRun(requireStep), /::add-mask::\$\{DATABASE_URL\}/);
    },
  },
  {
    name: "mutation: if: always() on the delete step fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const del = deleteStep(doc);
      assert.equal(Object.hasOwn(del, "if"), false, "fixture delete step must be unconditional");
      /** @type {{ if: string }} */ (del).if = "always()";
    },
  },
  {
    name: "mutation: continue-on-error on the delete step fails only keyFreeInitAndLatePublish (YAML still valid)",
    apply(doc) {
      const del = deleteStep(doc);
      assert.equal(Object.hasOwn(del, "continue-on-error"), false, "fixture delete step must fail closed");
      /** @type {{ "continue-on-error": boolean }} */ (del)["continue-on-error"] = true;
    },
  },
];

function deleteStep(doc) {
  const del = jobSteps(doc, "cleanup").find((step) => stepNameOf(step) === "Delete Neon rehearsal branch");
  assert.ok(del && typeof del === "object");
  return del;
}

for (const item of keyFreeInitMutations) {
  test(item.name, () => {
    const doc = structuredClone(realCow);
    item.apply(doc);
    assertOnlyHelperThrows(doc, "keyFreeInitAndLatePublish", workflowName);
  });
}

const FIXTURE_INIT_PARENT = {
  HOME: "/nonexistent-fixture-home",
  TMPDIR: "/tmp",
  CI: "true",
  DATABASE_URL: "postgresql://fixture-user:fixture-pass@example.invalid/fixture",
  EVENT_NAME: "pull_request",
  WORKFLOW_REF:
    "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml@refs/heads/main",
  REPOSITORY: "The-AIE/conference-os",
  WORKFLOW_SHA: "9fe91be0be99074f32636098c8f7a774f636a59d",
  PR_NUMBER: "74",
  RUN_ID: "1",
  JOB_ID: "provision",
  REHEARSAL_MANIFEST_PATH: "/tmp/rehearsal-manifest.json",
  INIT_RECEIPT_PATH: "/tmp/rehearsal-init-receipt.json",
  PLANTED_UNRELATED_SECRET: "planted-not-real",
  GITHUB_ENV: "/tmp/github-env-must-not-reach-child",
  GITHUB_OUTPUT: "/tmp/github-output-must-not-reach-child",
  GITHUB_WORKSPACE: "/tmp/workspace-must-not-reach-child",
  NEON_PROJECT_ID: "planted-not-real",
  NEON_API: "https://example.invalid/api",
  NEON_API_ORIGIN: "https://example.invalid",
  REHEARSAL_TEST_MODE: "1",
  PGPASSWORD: "planted-not-real",
  CHECKPOINT_DISABLE: "1",
  NODE_OPTIONS: "--max-old-space-size=128",
};

/** macOS Node injects this after exec. It is not a parent variable we pass. */
const NODE_RUNTIME_INJECTED_ENV = new Set(["__CF_USER_TEXT_ENCODING"]);

/**
 * Shebang interpreters are split on the first space, so a node path such as
 * `/opt/Node Tools/bin/node` cannot be the shebang itself. `/bin/sh` execs
 * the quoted absolute path and a separate observer script. The shell sets
 * PWD; unset it so the closed initializer environment does not gain a name.
 * @param {string} dir
 * @param {string} nodePath
 */
function writeEnvObserverShim(dir, nodePath) {
  const observer = join(dir, "observer.mjs");
  writeFileSync(
    observer,
    'process.stdout.write(Object.entries(process.env).map(([key, value]) => key + "=" + value).sort().join("\\n") + "\\n");\n'
  );
  const shim = join(dir, "node");
  const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
  writeFileSync(
    shim,
    `#!/bin/sh\nunset PWD\nexec ${quote(nodePath)} ${quote(observer)} "$@"\n`
  );
  chmodSync(shim, 0o755);
  return shim;
}

/**
 * @param {string} run
 * @param {Record<string, string>} parent
 */
function spawnObservedNode(run, parent) {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-closed-env-"));
  const shim = writeEnvObserverShim(dir, process.execPath);
  const path = `${dir}:/usr/bin:/bin`;
  try {
    const result = spawnSync("/bin/bash", ["-c", run], {
      cwd: repoRoot,
      env: { ...parent, PATH: path },
      encoding: "utf8",
      timeout: 5000,
    });
    return { result, path };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * @param {string} stdout
 */
function childEnvMap(stdout) {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    const eq = line.indexOf("=");
    assert.ok(eq > 0, "child environment line must be name=value");
    const name = line.slice(0, eq);
    assert.equal(map.has(name), false, `duplicate child env name ${name}`);
    map.set(name, line.slice(eq + 1));
  }
  return map;
}

test("env observer shim runs when the node path contains a space", () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-node-space-"));
  try {
    const spaced = join(dir, "Node Tools");
    mkdirSync(spaced);
    const nodePath = join(spaced, "node");
    symlinkSync(process.execPath, nodePath);
    const shim = writeEnvObserverShim(dir, nodePath);
    const result = spawnSync(shim, [], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", MARKER: "space-ok" },
      timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^MARKER=space-ok$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The create step's GITHUB_OUTPUT refusal, taken from the workflow itself.
 * @param {string} run
 */
function createOutputGuard(run) {
  const lines = stripShellComments(run).split("\n");
  const start = lines.findIndex((line) => /if \[ .*GITHUB_OUTPUT/.test(line));
  assert.ok(start >= 0, "create step must guard GITHUB_OUTPUT");
  const end = lines.findIndex(
    (line, index) => index > start && line.trim() === "fi"
  );
  assert.ok(end > start, "create GITHUB_OUTPUT guard must close");
  return lines.slice(start, end + 1).join("\n");
}

/**
 * @param {string} guard
 * @param {string | undefined} outputText undefined means GITHUB_OUTPUT is unset
 */
function runCreateOutputGuard(guard, outputText) {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-create-output-"));
  try {
    const env = { ...process.env };
    if (outputText === undefined) {
      delete env.GITHUB_OUTPUT;
    } else {
      const file = join(dir, "output");
      writeFileSync(file, outputText);
      env.GITHUB_OUTPUT = file;
    }
    return spawnSync("/bin/bash", ["-c", `set -euo pipefail\n${guard}\n`], {
      env,
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("create step refuses any nonempty GITHUB_OUTPUT, including a heredoc database_url", () => {
  const create = jobSteps(realCow, "provision").find(
    (step) => stepNameOf(step) === CREATE_STEP_NAME
  );
  assert.ok(create, "missing create step");
  const guard = createOutputGuard(stepRun(create));
  const heredoc = runCreateOutputGuard(
    guard,
    "database_url<<EOF\npostgresql://example.invalid/db\nEOF\n"
  );
  assert.notEqual(
    heredoc.status,
    0,
    "heredoc database_url must not pass the create guard"
  );
  const plain = runCreateOutputGuard(guard, "database_url=abc\n");
  assert.notEqual(plain.status, 0, "database_url= must not pass the create guard");
  const other = runCreateOutputGuard(guard, "branch_id=br-123\n");
  assert.notEqual(
    other.status,
    0,
    "an unrelated job output must not pass the create guard"
  );
  const empty = runCreateOutputGuard(guard, "");
  assert.equal(empty.status, 0, empty.stderr);
  const missing = runCreateOutputGuard(guard, undefined);
  assert.equal(missing.status, 0, missing.stderr);
});

test("version requires inventory even when binding and forwarding are removed together", () => {
  if (workflowName === "neon-rehearsal-cow-v2.yml") return;
  for (const remove of ["binding", "forwarding", "both"]) {
    const doc = structuredClone(realCow);
    const init = jobSteps(doc, "provision").find(step => stepNameOf(step) === INIT_STEP_NAME);
    if (remove !== "forwarding") delete init.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
    if (remove !== "binding") init.run = init.run.replace(/^.*CONFERENCEOS_DATABASE_IDENTIFIERS=.*\n/m, "");
    assert.throws(() => assertKeyFreeInitAndLatePublish(doc, workflowName), undefined, remove);
  }
});

test("actual initializer shell is a closed environment; inherited launch passes PLANTED_UNRELATED_SECRET", () => {
  assertKeyFreeInitAndLatePublish(realCow, workflowName);
  const init = jobSteps(realCow, "provision").find(
    (step) => stepNameOf(step) === INIT_STEP_NAME
  );
  assert.ok(init && typeof init === "object");
  const run = stepRun(init);
  const parent = { ...FIXTURE_INIT_PARENT };
  if (["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"].includes(workflowName)) {
    parent.CONFERENCEOS_DATABASE_IDENTIFIERS = '{"fictional":"inventory"}';
  }
  const closed = spawnObservedNode(run, parent);
  assert.equal(closed.result.status, 0, closed.result.stderr);
  const child = childEnvMap(closed.result.stdout);
  assert.equal(child.has("PLANTED_UNRELATED_SECRET"), false);
  for (const name of [
    "PLANTED_UNRELATED_SECRET",
    "GITHUB_ENV",
    "GITHUB_OUTPUT",
    "GITHUB_WORKSPACE",
    "NEON_API_KEY",
    "NEON_PROJECT_ID",
    "NEON_API",
    "NEON_API_ORIGIN",
    "REHEARSAL_TEST_MODE",
    "PGPASSWORD",
    "CHECKPOINT_DISABLE",
  ]) {
    assert.equal(child.has(name), false, name);
  }
  assert.equal(child.get("PATH"), closed.path);
  assert.equal(
    child.get("CONFERENCEOS_DATABASE_IDENTIFIERS"),
    parent.CONFERENCEOS_DATABASE_IDENTIFIERS,
  );
  assert.equal(child.get("HOME"), FIXTURE_INIT_PARENT.HOME);
  assert.equal(child.get("TMPDIR"), FIXTURE_INIT_PARENT.TMPDIR);
  assert.equal(child.get("CI"), FIXTURE_INIT_PARENT.CI);
  assert.equal(child.get("DATABASE_URL"), FIXTURE_INIT_PARENT.DATABASE_URL);
  assert.equal(child.get("EVENT_NAME"), FIXTURE_INIT_PARENT.EVENT_NAME);
  assert.equal(child.get("WORKFLOW_REF"), FIXTURE_INIT_PARENT.WORKFLOW_REF);
  assert.equal(child.get("REPOSITORY"), FIXTURE_INIT_PARENT.REPOSITORY);
  assert.equal(child.get("WORKFLOW_SHA"), FIXTURE_INIT_PARENT.WORKFLOW_SHA);
  assert.equal(child.get("PR_NUMBER"), FIXTURE_INIT_PARENT.PR_NUMBER);
  assert.equal(child.get("RUN_ID"), FIXTURE_INIT_PARENT.RUN_ID);
  assert.equal(child.get("JOB_ID"), FIXTURE_INIT_PARENT.JOB_ID);
  assert.equal(
    child.get("REHEARSAL_MANIFEST_PATH"),
    FIXTURE_INIT_PARENT.REHEARSAL_MANIFEST_PATH
  );
  assert.equal(
    child.get("INIT_RECEIPT_PATH"),
    FIXTURE_INIT_PARENT.INIT_RECEIPT_PATH
  );
  assert.equal(child.get("NODE_OPTIONS"), "--max-old-space-size=6144");
  assert.notEqual(child.get("NODE_OPTIONS"), FIXTURE_INIT_PARENT.NODE_OPTIONS);
  const extras = [...child.keys()].filter(
    (name) =>
      !INITIALIZER_CLOSED_ENV_ASSIGNMENTS.some((assignment) =>
        assignment.startsWith(`${name}=`)
      ) &&
      !(name === "CONFERENCEOS_DATABASE_IDENTIFIERS" && parent.CONFERENCEOS_DATABASE_IDENTIFIERS !== undefined) &&
      !NODE_RUNTIME_INJECTED_ENV.has(name)
  );
  assert.deepEqual(extras, []);

  const inheritedRun = run.replace(
    /env -i[\s\S]*?node scripts\/neon-rehearsal-initialize\.mjs/,
    "node scripts/neon-rehearsal-initialize.mjs"
  );
  assert.notEqual(inheritedRun, run);
  const inherited = spawnObservedNode(inheritedRun, FIXTURE_INIT_PARENT);
  assert.equal(inherited.result.status, 0, inherited.result.stderr);
  const leaked = childEnvMap(inherited.result.stdout);
  assert.equal(leaked.get("PLANTED_UNRELATED_SECRET"), "planted-not-real");
  assert.equal(leaked.get("NODE_OPTIONS"), FIXTURE_INIT_PARENT.NODE_OPTIONS);
});

test("actual Require rehearsal DATABASE_URL shell does not emit a raw percent mask", () => {
  const requireStep = jobSteps(realCow, "provision").find(
    (step) => stepNameOf(step) === REQUIRE_DATABASE_URL_STEP_NAME
  );
  assert.ok(requireStep && typeof requireStep === "object");
  const run = stepRun(requireStep);
  const uri =
    "postgresql://fixture-user:planted%0A-password@example.invalid/fixture";
  const present = spawnSync("/bin/bash", ["-c", run], {
    env: { PATH: "/usr/bin:/bin", DATABASE_URL: uri },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(present.status, 0, present.stderr);
  const masks = present.stdout
    .split("\n")
    .filter((line) => line.startsWith("::add-mask::"));
  const escaped = `::add-mask::${uri.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`;
  assert.equal(masks.includes(`::add-mask::${uri}`), false);
  assert.equal(masks.length === 0 || masks.includes(escaped), true);
  assert.equal(masks.length, 0);
  assert.equal(present.stdout.includes(uri), false);
  assert.equal(present.stderr.includes(uri), false);
  const missing = spawnSync("/bin/bash", ["-c", run], {
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /failing closed/);
  assert.equal(missing.stdout.includes("::add-mask::"), false);
  assert.equal(missing.stdout.includes("postgresql://"), false);
});

const EMPTY_JOB_BLOCK =
  'if (!jobId) {\n    throw new Error(\n      `refusing empty github.job; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`\n    );\n  }\n  if (!TRUSTED_CALLEE_JOB_ID.includes(jobId)) {\n    throw new Error(\n      `refusing github.job \'${jobId}\'; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`\n    );\n  }';

const EMPTY_JOB_FAIL_OPEN =
  'if (jobId && !TRUSTED_CALLEE_JOB_ID.includes(jobId)) {\n    throw new Error(\n      `refusing github.job \'${jobId}\'; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`\n    );\n  }';

test("mutation: skipping empty jobId re-opens fail-open (empty accepted)", async () => {
  const source = readFileSync(COW_GUARD_SOURCE, "utf8");
  assert.ok(
    source.includes(EMPTY_JOB_BLOCK),
    "guard must refuse empty github.job so this mutation is real"
  );
  const mutated = source.replace(EMPTY_JOB_BLOCK, EMPTY_JOB_FAIL_OPEN);
  assert.notEqual(mutated, source, "mutation must change the source");
  const dir = mkdtempSync(join(tmpdir(), "cow-guard-job-mut-"));
  const file = writeMutatedCowGuard(dir, mutated);
  try {
    const mod = await import(`${pathToFileURL(file).href}?mut=${Date.now()}`);
    assert.doesNotThrow(() =>
      mod.assertTrustedCaller({
        eventName: TRUSTED_EVENT_NAME,
        workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
        repository: TRUSTED_REPOSITORY,
        jobId: "",
      })
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

});
}

test("v3 stages the resources CLI operator-identifier import closure read-only", () => {
  const v3 = realWorkflows["neon-rehearsal-cow-v3.yml"];
  assertResourcesOperatorIdentifierHelpersPinned(v3);
});

test("v3 resources helper contract rejects incomplete staging inventories", () => {
  const original = realWorkflows["neon-rehearsal-cow-v3.yml"];
  const helpers = operatorIdentifierImportClosure();
  for (const jobId of ["provision", "cleanup"]) {
    for (const source of helpers) {
      const destination = `\${DEST}/${source.replace(/^scripts\//, "")}`;
      const noCopy = structuredClone(original);
      const copyStep = jobSteps(noCopy, jobId).find((step) =>
        stepRun(step).includes(`cp ${source} `)
      );
      assert.ok(copyStep, `mutation precondition: ${jobId} copies ${source}`);
      copyStep.run = stepRun(copyStep)
        .split("\n")
        .filter((line) => !line.trimStart().startsWith(`cp ${source} `))
        .join("\n");
      assert.throws(
        () => assertResourcesOperatorIdentifierHelpersPinned(noCopy),
        /resources pin/
      );

      const writable = structuredClone(original);
      const chmodStep = jobSteps(writable, jobId).find((step) =>
        stepRun(step).includes(`cp ${source} `)
      );
      assert.ok(chmodStep, `mutation precondition: ${jobId} protects ${source}`);
      chmodStep.run = stepRun(chmodStep)
        .split("\n")
        .map((line) =>
          line.includes("chmod a-w")
            ? line.replaceAll(`"${destination}"`, "")
            : line
        )
        .join("\n");
      assert.throws(
        () => assertResourcesOperatorIdentifierHelpersPinned(writable),
        /read-only inventory/
      );

      if (jobId === "cleanup") {
        const noSparse = structuredClone(original);
        const sparseStep = jobSteps(noSparse, jobId).find((step) =>
          String(step?.with?.["sparse-checkout"] ?? "").includes(
            "scripts/neon-rehearsal-resources.mjs"
          )
        );
        assert.ok(sparseStep, "mutation precondition: cleanup has sparse inventory");
        sparseStep.with["sparse-checkout"] = String(sparseStep.with["sparse-checkout"])
          .split("\n")
          .filter((line) => line.trim() !== source)
          .join("\n");
        assert.throws(
          () => assertResourcesOperatorIdentifierHelpersPinned(noSparse),
          /sparse-checkout/
        );
      }
    }
  }
});

test("v3 resources helper contract rejects unsafe cleanup sparse patterns", async (t) => {
  const guard = "scripts/lib/operator-identifiers-guard.mjs";
  const mutations = {
    "guard exclusion": (with_) => { with_["sparse-checkout"] += `\n!${guard}`; },
    "helper glob exclusion": (with_) => { with_["sparse-checkout"] += "\n!scripts/lib/*"; },
    "glob inclusion": (with_) => { with_["sparse-checkout"] += "\nscripts/lib/*"; },
    "duplicate entry": (with_) => { with_["sparse-checkout"] += `\n${guard}`; },
    "extra exact path": (with_) => { with_["sparse-checkout"] += "\nscripts/schema-diff-guard.mjs"; },
    "glob instead of guard": (with_) => {
      with_["sparse-checkout"] = with_["sparse-checkout"].replace(guard, "scripts/lib/*");
    },
    "padded guard entry": (with_) => {
      with_["sparse-checkout"] = with_["sparse-checkout"].replace(guard, ` ${guard} `);
    },
    "cone mode enabled": (with_) => { with_["sparse-checkout-cone-mode"] = true; },
    "cone mode omitted": (with_) => { delete with_["sparse-checkout-cone-mode"]; },
  };
  for (const [shape, mutate] of Object.entries(mutations)) {
    await t.test(shape, () => {
      const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
      const checkout = jobSteps(doc, "cleanup").find((step) =>
        String(step?.uses ?? "").startsWith("actions/checkout@") &&
        step?.with?.ref === "${{ github.workflow_sha }}"
      );
      assert.ok(checkout, "mutation precondition: cleanup has trusted checkout");
      const before = structuredClone(checkout.with);
      mutate(checkout.with);
      assert.notDeepEqual(checkout.with, before, `mutation precondition: ${shape} changes checkout`);
      assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc), /sparse-checkout/);
    });
  }
});

test("v3 resources helper contract rejects pin execution overrides", async (t) => {
  for (const jobId of ["provision", "cleanup"]) {
    for (const scope of ["step", "job"]) {
      for (const [field, value] of [
        ["shell", "true {0}"],
        ["shell", "bash -c 'exit 0' {0}"],
        ["shell", "true"],
        ["working-directory", "untrusted-checkout"],
      ]) {
        await t.test(`${jobId} ${scope}: ${field} = ${value}`, () => {
          const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
          const pin = jobSteps(doc, jobId).find((step) =>
            /^\s*cp scripts\/neon-rehearsal-resources\.mjs /m.test(stepRun(step))
          );
          assert.ok(pin, `mutation precondition: ${jobId} pins resources CLI`);
          if (scope === "step") pin[field] = value;
          else doc.jobs[jobId].defaults = { run: { [field]: value } };
          assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc), /resources pin/);
        });
      }
    }
  }
});

test("v3 resources helper contract rejects unreachable shell staging", async (t) => {
  for (const jobId of ["provision", "cleanup"]) {
    for (const shape of ["dead decoy", "quoted heredoc decoy", "sole dead block"]) {
      await t.test(`${jobId}: ${shape}`, () => {
        const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
        const pin = jobSteps(doc, jobId).find((step) =>
          /^\s*cp scripts\/neon-rehearsal-resources\.mjs /m.test(stepRun(step))
        );
        assert.ok(pin, `mutation precondition: ${jobId} pins resources CLI`);
        const block = stepRun(pin).split("\n").slice(2).join("\n");
        assert.ok(block, `mutation precondition: ${jobId} stages the helper block`);
        const incomplete = block.split("\n").filter((line) =>
          !line.trimStart().startsWith("cp scripts/lib/operator-identifiers-guard.mjs ")
        ).join("\n");
        assert.notEqual(incomplete, block, "mutation must remove the live guard copy");
        const replacement = shape === "dead decoy"
          ? `if false; then\n${block}\nfi\n${incomplete}`
          : shape === "quoted heredoc decoy"
            ? `cat <<'STAGING_DECOY'\n${block}\nSTAGING_DECOY\n${incomplete}`
            : `if false; then\n${block}\nfi`;
        pin.run = stepRun(pin).replace(block, replacement);
        assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc));
      });
    }
  }
});

test("v3 resources helper contract rejects ambiguous or malformed shell staging", async (t) => {
  const guardCopy = 'cp scripts/lib/operator-identifiers-guard.mjs "${DEST}/lib/operator-identifiers-guard.mjs"';
  for (const jobId of ["provision", "cleanup"]) {
    const mutations = {
      "duplicate block": (block) => `${block}\n${block}`,
      "conditional helper": (block) => block.replace(guardCopy, `if false; then\n${guardCopy}\nfi`),
      "conditional read-only": (block) => block.replace(/^(chmod .*)$/m, 'if false; then\n$1\nfi'),
      "commented copy": (block) => block.replace(guardCopy, `# ${guardCopy}`),
      "non-shell indentation": (block) => block.replace(guardCopy, `\u00a0${guardCopy}`),
      "echoed block": (block) => `echo '${block}'`,
      "uninvoked function": (block) => `stage_helpers() {\n${block}\n}`,
      "early exit": (block) => `exit 0\n${block}`,
      "skipped condition": (block) => `if false; then\n${block}\nfi`,
      "missing terminator": (block) => `if true; then\n${block}`,
      "duplicate helper": (block) => block.replace(guardCopy, `${guardCopy}\n${guardCopy}`),
      "duplicate read-only": (block) => block.replace(/^(chmod .*)$/m, '$1\n$1'),
    };
    for (const [shape, mutate] of Object.entries(mutations)) {
      await t.test(`${jobId}: ${shape}`, () => {
        const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
        const pin = jobSteps(doc, jobId).find((step) => stepRun(step).includes(guardCopy));
        assert.ok(pin, `mutation precondition: ${jobId} has the guard copy`);
        const block = stepRun(pin).split("\n").slice(2).join("\n");
        assert.ok(block, `mutation precondition: ${jobId} stages the helper block`);
        const replacement = mutate(block);
        assert.notEqual(replacement, block, `mutation precondition: ${shape} changes staging`);
        pin.run = stepRun(pin).replace(block, replacement);
        assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc));
      });
    }
  }
});

test("v3 resources helper contract rejects a skipped complete pin decoy", () => {
  const guardHelper = "scripts/lib/operator-identifiers-guard.mjs";

  const skippedPinDecoy = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
  const provisionSteps = jobSteps(skippedPinDecoy, "provision");
  const livePinIndex = provisionSteps.findIndex((step) =>
    /^\s*cp scripts\/neon-rehearsal-resources\.mjs /m.test(stepRun(step))
  );
  assert.notEqual(livePinIndex, -1, "mutation precondition: provision pins resources CLI");
  const livePin = provisionSteps[livePinIndex];
  const pinDecoy = structuredClone(livePin);
  pinDecoy.name = "Skipped complete resources pin decoy";
  pinDecoy.if = false;
  livePin.run = stepRun(livePin)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(`cp ${guardHelper} `))
    .join("\n");
  provisionSteps.splice(livePinIndex, 0, pinDecoy);
  assert.throws(
    () => assertResourcesOperatorIdentifierHelpersPinned(skippedPinDecoy),
    /resources pin/
  );
});

test("v3 resources helper contract binds sparse inventory to the live trusted checkout", () => {
  const guardHelper = "scripts/lib/operator-identifiers-guard.mjs";
  const skippedSparseDecoy = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
  const cleanupSteps = jobSteps(skippedSparseDecoy, "cleanup");
  const liveCheckoutIndex = cleanupSteps.findIndex(
    (step) =>
      String(step?.uses ?? "").startsWith("actions/checkout@") &&
      step?.with?.ref === "${{ github.workflow_sha }}"
  );
  assert.notEqual(
    liveCheckoutIndex,
    -1,
    "mutation precondition: cleanup checks out github.workflow_sha"
  );
  const liveCheckout = cleanupSteps[liveCheckoutIndex];
  const sparseDecoy = structuredClone(liveCheckout);
  sparseDecoy.name = "Skipped complete resources sparse-checkout decoy";
  sparseDecoy.if = false;
  liveCheckout.with["sparse-checkout"] = String(liveCheckout.with["sparse-checkout"])
    .split("\n")
    .filter((line) => line.trim() !== guardHelper)
    .join("\n");
  cleanupSteps.splice(liveCheckoutIndex, 0, sparseDecoy);
  assert.throws(
    () => assertResourcesOperatorIdentifierHelpersPinned(skippedSparseDecoy),
    /cleanup.*sparse-checkout/
  );
});


test("v2 pin accepts only the exact path and preserves main-reachable byte equality", () => {
  const sha = "bd07602f3ebb36c821bc3001009face9e1d440ac";
  const prefix = "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-v2.yml";
  execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"], { cwd: repoRoot });
  const currentCallee = readFileSync(join(repoRoot, ".github/workflows/neon-rehearsal-cow-v2.yml"));
  assert.equal(assertPinnedCalleeMatchesTree({ uses: `${prefix}@${sha}`, currentCallee, cwd: repoRoot }).mode, "pinned");
  assert.throws(() => assertPinnedCalleeMatchesTree({ uses: `${prefix}@${sha}`, currentCallee: Buffer.concat([currentCallee, Buffer.from("# changed\n")]), cwd: repoRoot }));
  for (const uses of [`${prefix}@main`, `${prefix}@deadbeef`, `${prefix}x@${sha}`, `${prefix.replace("-v2", "-v4")}@${sha}`, `${prefix.replace("The-AIE", "other")}@${sha}`, `${prefix.replace("-v2", "-V2")}@${sha}`]) assert.throws(() => assertShaPinnedCowUses(uses));
});


test("v3 evidence is attempt-specific and rehearse consumes the single applied merge SHA", () => {
  const doc = realWorkflows["neon-rehearsal-cow-v3.yml"];
  assert.match(readFileSync(join(WORKFLOWS_DIR, "neon-rehearsal-cow-v3.yml"), "utf8"), /# Additive v3: the active caller remains pinned to v2 until a separate rollout\./);
  for (const [job, id, prefix] of [["provision", "pre_apply", "pre-apply"], ["apply", "post_apply", "post-apply"], ["apply", "ledger", "ledger"], ["verify", undefined, "rollback"]]) {
    const upload = jobSteps(doc, job).find(step => String(step.with?.name).startsWith(`neon-rehearsal-${prefix}-`));
    assert.equal(upload.with.name, `neon-rehearsal-${prefix}-\${{ github.event.pull_request.number }}-\${{ github.run_id }}-\${{ github.run_attempt }}`);
    if (id) assert.equal(upload.id, id);
  }
  const overlay = jobSteps(doc, "apply").find(step => step.name === "Overlay PR migration SQL as data");
  assert.equal(doc.jobs.apply.outputs.merge_sha, "${{ steps.overlay.outputs.merge_sha }}");
  assert.equal(overlay.id, "overlay");
  assert.match(overlay.run, /merge_sha=\$\(git rev-parse --verify 'refs\/pr-merge\^\{commit\}'\)/);
  assert.match(overlay.run, /echo "merge_sha=\$merge_sha" >> "\$GITHUB_OUTPUT"/);
  const rehearse = jobSteps(doc, "rehearse");
  const checkout = rehearse.find(step => step.uses?.startsWith("actions/checkout@") && step.with?.path !== "trusted-verifiers");
  assert.equal(checkout.with.ref, "${{ needs.apply.outputs.merge_sha }}");
  assert.doesNotMatch(dump(rehearse), /refs\/pull\/|git fetch/);
  const check = rehearse.find(step => step.name === "Require applied merge SHA");
  assert.equal(check.env.PR_MERGE_SHA, "${{ needs.apply.outputs.merge_sha }}");
  for (const sha of ["a".repeat(40), "b".repeat(40), ""]) {
    const result = spawnSync("bash", ["-c", `git() { echo '${"a".repeat(40)}'; };\n${check.run}`], { encoding: "utf8", env: { PATH: process.env.PATH, PR_MERGE_SHA: sha } });
    assert.equal(result.status, sha === "a".repeat(40) ? 0 : 1);
  }
});

test("v3 deleted-child retry fails with a fresh full-run direction before consuming evidence", () => {
  const steps = jobSteps(realWorkflows["neon-rehearsal-cow-v3.yml"], "verify");
  const index = steps.findIndex(step => step.name === "Require live run-owned rehearsal child");
  assert.ok(index > steps.findIndex(step => step.run === "npm ci --ignore-scripts"));
  assert.ok(index < steps.findIndex(step => step.name === "Require trusted artifact IDs"));
  const run = steps[index].run;
  const code = run.match(/<<'NODE'\n([\s\S]*)\nNODE/)[1];
  mkdirSync(join(repoRoot, "tmp"), { recursive: true });
  const dir = mkdtempSync(join(repoRoot, "tmp/child-retry-"));
  try {
    mkdirSync(join(dir, "node_modules/pg"), { recursive: true });
    writeFileSync(join(dir, "node_modules/pg/index.js"), `exports.Client = class { async connect() { if (process.env.CHILD_DELETED) throw Object.assign(new Error('private-connection-details'), {code:'3D000'}); } async query() { return { rows: [{ present: 1 }] }; } async end() {} };`);
    mkdirSync(join(dir, "scripts/lib"), { recursive: true });
    writeFileSync(join(dir, "scripts/lib/maintenance-database-policy.mjs"), readFileSync(join(repoRoot, "scripts/lib/maintenance-database-policy.mjs")));
    writeFileSync(join(dir, "probe.mjs"), code);
    for (const deleted of ["", "yes"]) {
      const result = spawnSync(process.execPath, [join(dir, "probe.mjs")], { encoding: "utf8", env: { CHILD_DELETED: deleted, USER: "fixture", DATABASE_URL: "postgresql://localhost/fixture" } });
      assert.equal(result.status, deleted ? 1 : 0, result.stderr);
      if (deleted) assert.equal(result.stderr.trim(), "::error::Run-owned rehearsal child is unavailable; start a fresh full workflow run (all jobs).");
      assert.doesNotMatch(result.stderr + result.stdout, /private-connection-details/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("exact v1 v2 v3 pins keep all exported trust consumers closed to mutable refs", () => {
  const sha = "a".repeat(40);
  for (const suffix of ["", "-v2", "-v3"]) {
    const path = `${TRUSTED_REPOSITORY}/.github/workflows/neon-rehearsal-cow${suffix}.yml`;
    for (const wrong of [path + ".extra", path.replace(".yml", ".yaml"), path.replace("neon-rehearsal", "Neon-rehearsal"), path.replace("The-AIE", "other")]) {
      assert.equal(TRUSTED_COW_USES_RE.test(`${wrong}@${sha}`), false);
      assert.throws(() => assertShaPinnedCowUses(`${wrong}@${sha}`));
    }
    for (const ref of [sha, "main", "refs/heads/main", "HEAD", "v3", "deadbeef", "a".repeat(39), "a".repeat(41), "g".repeat(40), `${sha}extra`, `${sha}\n`]) {
      const uses = `${path}@${ref}`;
      const doc = loadRealCaller();
      for (const id of ["neon-schema-rehearsal", "neon-cow-delete"]) doc.jobs[id].uses = uses;
      assert.equal(TRUSTED_COW_USES_RE.test(uses), ref === sha);
      for (const check of [() => assertShaPinnedCowUses(uses), () => assertCallerTrustBoundary(doc)]) {
        if (ref === sha) assert.doesNotThrow(check); else assert.throws(check);
      }
      if (ref !== sha) assert.throws(() => assertPinnedCalleeMatchesTree({ uses, currentCallee: "", cwd: repoRoot }), /mutable ref|40-hex/);
    }
  }
});

test("PR merge SHA whitespace cannot bypass any key-holding trust assertion", () => {
  for (const ref of ["${{needs.apply.outputs.merge_sha}}", "${{ needs.apply.outputs.merge_sha }}", "${{  needs . apply . outputs . merge_sha  }}", "${{\nneeds.apply.outputs.merge_sha\n}}"] ) {
    for (const job of ["provision", "cleanup"]) {
      const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
      doc.jobs[job].steps.push({ uses: "actions/checkout@v7", with: { ref } });
      for (const check of [assertCowTrustBoundary, assertKeyStepBeforePrCheckout, ...(job === "cleanup" ? [assertCleanupSeparateJobNoRehearseOutputs] : [])]) assert.throws(() => check(doc), undefined, `${job}: ${ref}`);
    }
    const doc = structuredClone(realWorkflows["neon-rehearsal-cow-v3.yml"]);
    const checkout = doc.jobs.rehearse.steps.find(step => step.with?.ref?.includes("needs.apply.outputs.merge_sha"));
    checkout.with.ref = ref;
    assert.doesNotThrow(() => assertCowTrustBoundary(doc));
  }
});

test("PR checkout classifier leaves non-PR refs clean", () => {
  for (const ref of [undefined, "refs/heads/main", "refs/heads/release", "${{ github.workflow_sha }}", "${{ needs.apply.outputs.other_sha }}", "0123456789abcdef0123456789abcdef01234567"]) assert.equal(isPrCheckoutRef(ref), false);
  assert.equal(isPrCheckoutRef("refs/pull/17/merge"), true);
});

test("v3 preserves v2 security commentary beside the unchanged guards", () => {
  const comments = source => source.split("\n").filter(line => /^\s*#/.test(line) && !line.includes("Additive v2:")).map(line => line.replace(/^\s*#\s*/, "").trim()).join(" ");
  const source = readFileSync(join(WORKFLOWS_DIR, "neon-rehearsal-cow-v3.yml"), "utf8");
  const retained = comments(source);
  for (const line of comments(readFileSync(join(WORKFLOWS_DIR, "neon-rehearsal-cow-v2.yml"), "utf8")).split(/(?<=\.) /)) assert.ok(retained.includes(line), `missing safety commentary: ${line}`);
  assertCowTrustBoundary(load(source));
});


test("resources closure rejects workflow context and checkout redirection", async (t) => {
  const original = realWorkflows["neon-rehearsal-cow-v3.yml"];
  for (const jobId of ["provision", "cleanup"]) {
    const mutations = {
      "workflow true shell": (doc) => { doc.defaults = { run: { shell: "true {0}" } }; },
      "workflow exit shell": (doc) => { doc.defaults = { run: { shell: "bash -c 'exit 0' {0}" } }; },
      "workflow directory": (doc) => { doc.defaults = { run: { "working-directory": "elsewhere" } }; },
      "checkout path": (_doc, _pin, checkout) => { checkout.with.path = "elsewhere"; },
      "secret step BASH_ENV": (doc) => { jobSteps(doc, jobId).find(step => step.env?.NEON_API_KEY).env.BASH_ENV = "fixture"; },
      "intervening step": (doc, pin) => { jobSteps(doc, jobId).splice(jobSteps(doc, jobId).indexOf(pin), 0, { run: "true" }); },
      "GITHUB_PATH write": (doc) => { jobSteps(doc, jobId)[0].run += '\necho /tmp/fixture >> "$GITHUB_PATH"'; },
      "GITHUB_ENV write": (doc) => { jobSteps(doc, jobId)[0].run += '\necho fixture=value >> "$GITHUB_ENV"'; },
    };
    for (const scope of ["workflow", "job", "step"]) {
      for (const key of ["BASH_ENV", "ENV", "PATH", "SHELLOPTS", "BASHOPTS", "NODE_OPTIONS"]) {
        mutations[`${scope} ${key}`] = (doc, pin) => {
          const target = scope === "workflow" ? doc : scope === "job" ? doc.jobs[jobId] : pin;
          target.env = { ...target.env, [key]: "fixture" };
        };
      }
    }
    for (const [shape, mutate] of Object.entries(mutations)) {
      await t.test(`${jobId}: ${shape}`, () => {
        const doc = structuredClone(original);
        const steps = jobSteps(doc, jobId);
        const pin = steps.find(step => stepRun(step).includes("cp scripts/neon-rehearsal-resources.mjs "));
        const checkout = steps.find(step => step.with?.ref === "${{ github.workflow_sha }}");
        assert.ok(pin && checkout);
        mutate(doc, pin, checkout);
        assert.notDeepEqual(doc, original);
        assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc));
      });
    }
  }
});

test("resources closure follows multiline, re-export, dynamic and transitive mjs imports", () => {
  const root = mkdtempSync(join(tmpdir(), "cos-import-closure-"));
  try {
    mkdirSync(join(root, "scripts/lib"), { recursive: true });
    const files = {
      "scripts/entry.mjs": 'import {\n value\n} from "./lib/a.mjs"; export * from "./lib/b.mjs"; import("./lib/c.mjs");',
      "scripts/lib/a.mjs": 'export { value } from "./nested.mjs";',
      "scripts/lib/b.mjs": 'import "./nested.mjs"; export * as ns from "./c.mjs";',
      "scripts/lib/c.mjs": 'import(`./nested.mjs`);',
      "scripts/lib/nested.mjs": 'export const value = 1;',
    };
    for (const [path, source] of Object.entries(files)) writeFileSync(join(root, path), source);
    assert.deepEqual(moduleImportClosure(["scripts/entry.mjs"], root), Object.keys(files).sort());
    for (const source of ['import "./missing.mjs";', 'import "../../outside.mjs";', 'import(variable);', 'import "./lib";', 'export {']) {
      writeFileSync(join(root, "scripts/entry.mjs"), source);
      assert.throws(() => moduleImportClosure(["scripts/entry.mjs"], root));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});


export function loadStagedResources(doc, jobId) {
  const root = mkdtempSync(join(tmpdir(), "cos-staged-resources-"));
  try {
    const workspace = join(root, "workspace"), dest = join(root, "staged");
    mkdirSync(workspace); mkdirSync(dest);
    const steps = jobSteps(doc, jobId);
    const checkout = steps.find(step => step.with?.ref === "${{ github.workflow_sha }}");
    assert.ok(checkout, "staging must use the trusted workflow revision");
    const files = checkout.with["sparse-checkout"]?.trim().split("\n") ??
      execFileSync("git", ["ls-files", "scripts", "config"], { cwd: repoRoot, encoding: "utf8" }).trim().split("\n");
    for (const path of files) {
      const target = join(workspace, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(join(repoRoot, path)));
    }
    const pin = steps.find(step => stepRun(step).includes("cp scripts/neon-rehearsal-resources.mjs "));
    assert.ok(pin);
    const staged = spawnSync("bash", ["--noprofile", "--norc", "-euo", "pipefail", "-c",
      stepRun(pin).replaceAll("${{ runner.temp }}", dest)], { cwd: workspace, encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.equal(staged.status, 0, staged.stderr);
    const loaded = spawnSync(process.execPath, ["--input-type=module", "-e", `
      globalThis.fetch = () => { throw new Error("network forbidden in closure regression"); };
      const resources = await import(${JSON.stringify(pathToFileURL(join(dest, "neon-rehearsal-resources.mjs")).href)});
      const guard = await import(${JSON.stringify(pathToFileURL(join(dest, "neon-rehearsal-cow-guard.mjs")).href)});
      guard.assertTrustedCaller(${JSON.stringify({ eventName: TRUSTED_EVENT_NAME, workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/main`, repository: TRUSTED_REPOSITORY, jobId })});
      if (typeof resources.createRehearsalChild !== "function" || typeof resources.deleteRehearsalChild !== "function") throw new Error("missing entrypoints");
    `], { cwd: workspace, encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.equal(loaded.status, 0, loaded.stderr);
    for (const source of moduleImportClosure(["scripts/neon-rehearsal-resources.mjs"])) {
      const path = join(dest, source.replace(/^scripts\//, ""));
      assert.deepEqual(readFileSync(path), readFileSync(join(repoRoot, source)), "staged bytes must come from the same trusted tree");
      assert.equal(statSync(path).mode & 0o222, 0, "staged closure must be read-only");
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("legacy and v3 staged trusted resources load for provision and standalone cleanup", async (t) => {
  for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) {
    for (const jobId of ["provision", "cleanup"]) {
      await t.test(`${name} ${jobId}`, () => {
        assertResourcesOperatorIdentifierHelpersPinned(realWorkflows[name]);
        loadStagedResources(realWorkflows[name], jobId);
      });
    }
  }
});


test("derived closure rejects unstaged transitive dependencies in real workflows", () => {
  const root = mkdtempSync(join(tmpdir(), "cos-transitive-staging-"));
  try {
    const entries = ["scripts/neon-rehearsal-resources.mjs", "scripts/neon-rehearsal-rollback.mjs"];
    for (const source of moduleImportClosure(entries)) {
      mkdirSync(dirname(join(root, source)), { recursive: true });
      writeFileSync(join(root, source), readFileSync(join(repoRoot, source)));
    }
    const guard = join(root, "scripts/lib/operator-identifiers-guard.mjs");
    for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) assertResourcesOperatorIdentifierHelpersPinned(realWorkflows[name], root);
    writeFileSync(guard, readFileSync(guard, "utf8") + '\nimport {\n fixture\n} from "./transitive.mjs";');
    writeFileSync(join(root, "scripts/lib/transitive.mjs"), "export const fixture = true;");
    for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) {
      assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(realWorkflows[name], root), /staged import closure/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("resources staging operations reject quoted commands, wrong targets and chmod before copy", async (t) => {
  for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) {
    const original = realWorkflows[name];
    assertResourcesOperatorIdentifierHelpersPinned(original);
    for (const jobId of ["provision", "cleanup"]) {
      const mutations = {
        "extra root module": run => run + '\ncp scripts/extra.mjs "${DEST}/extra.mjs"\nchmod a-w "${DEST}/extra.mjs"',
        "quoted copy": run => run.replace(/^cp /m, '"cp" '),
        "quoted chmod": run => run.replace(/^chmod /m, '"chmod" '),
        "echoed chmod": run => run.replace(/^chmod /m, 'echo chmod '),
        "conditional chmod": run => run.replace(/^chmod (.*)$/m, 'true && chmod $1'),
        "wrong destination": run => run.replace('"${DEST}/lib/operator-identifiers.mjs"', '"${DEST}/operator-identifiers.mjs"'),
        "chmod before copies": run => {
          const lines = run.trimEnd().split("\n"), index = lines.findIndex(line => line.startsWith("chmod "));
          lines.splice(3, 0, ...lines.splice(index, 1));
          return lines.join("\n");
        },
      };
      for (const [shape, mutate] of Object.entries(mutations)) {
        await t.test(`${name} ${jobId}: ${shape}`, () => {
          const doc = structuredClone(original);
          const pin = jobSteps(doc, jobId).find(step => stepRun(step).includes("cp scripts/neon-rehearsal-resources.mjs "));
          const before = stepRun(pin);
          pin.run = mutate(before);
          assert.notEqual(pin.run, before);
          assert.throws(() => assertResourcesOperatorIdentifierHelpersPinned(doc), /resources pin/);
        });
      }
    }
  }
});

test("standalone cleanup fails closed when a required trusted dependency is absent", () => {
  for (const name of ["neon-rehearsal-cow.yml", "neon-rehearsal-cow-v3.yml"]) {
    const doc = structuredClone(realWorkflows[name]);
    const checkout = jobSteps(doc, "cleanup").find(step => step.with?.ref === "${{ github.workflow_sha }}");
    checkout.with["sparse-checkout"] = checkout.with["sparse-checkout"].replace("scripts/lib/operator-identifiers-guard.mjs\n", "");
    assert.throws(() => loadStagedResources(doc, "cleanup"), /cannot stat.*operator-identifiers-guard/);
    assert.match(doc.jobs.cleanup.if, /always\(\)/);
    assert.ok(!jobSteps(doc, "cleanup").some(step => /needs\.provision\.outputs/.test(stepRun(step))));
  }
});
