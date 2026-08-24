/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Structural pin for #1437 / #1442: NEON_API_KEY must not be reachable from
 * a same-repo PR's edit of a pull_request-triggered workflow, the reusable
 * callee must authenticate its caller, DATABASE_URL must not ride masked
 * job outputs, and the callee pin must be a 40-hex SHA (not @main).
 *
 * Parse YAML objects (js-yaml). Do not indexOf the source text — a decoy
 * comment can satisfy a string search while the real job is inverted.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { dump, load } from "js-yaml";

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

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const CALLER_PATH = join(
  repoRoot,
  ".github/workflows/neon-schema-rehearsal.yml"
);
const COW_PATH = join(repoRoot, ".github/workflows/neon-rehearsal-cow.yml");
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

const COW_USES_NEEDLE =
  "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml";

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
    "reusable workflow must not output database_url (GitHub withholds masked job outputs)"
  );
  assert.ok(
    !Object.hasOwn(call?.inputs ?? {}, "branch_id"),
    "callee must not accept branch_id input (confused deputy)"
  );

  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  const cow = jobs?.["neon-cow"];
  assert.ok(cow && typeof cow === "object", "missing neon-cow job");
  assert.ok(
    !Object.hasOwn(/** @type {{ outputs?: object }} */ (cow).outputs ?? {}, "database_url"),
    "neon-cow job outputs must not include database_url"
  );

  const steps = /** @type {{ steps?: unknown[] }} */ (cow).steps;
  assert.ok(Array.isArray(steps), "neon-cow must have steps");

  const names = steps.map(
    (step) => /** @type {{ name?: string }} */ (step).name ?? ""
  );
  assert.ok(
    names.includes("Authenticate caller"),
    "neon-cow must authenticate its caller before using NEON_API_KEY"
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
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.[
          "sparse-checkout"
        ] ?? ""
      ).includes("neon-rehearsal-cow-guard.mjs")
  );
  assert.ok(
    trustedCheckout,
    "neon-cow must sparse-checkout neon-rehearsal-cow-guard.mjs from the pinned callee, not the PR merge ref"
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

  const prCheckout = steps.find(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? ""
      ).includes("refs/pull/")
  );
  assert.ok(prCheckout, "create path must check out the PR merge ref for rehearsal");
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
    [
      "Create Neon COW branch off the clean rehearsal baseline",
      "Delete Neon rehearsal branch",
    ],
    `NEON_API_KEY may only be step-scoped on create/delete; got ${JSON.stringify(keyNames)}`
  );

  const create = stepsWithKey[0];
  const createRun = String(/** @type {{ run?: string }} */ (create).run ?? "");
  assert.match(createRun, /reset_password/, "create must rotate the child role password");
  assert.match(createRun, /\.protected/, "create must read the baseline protected flag");
  assert.match(
    createRun,
    /GITHUB_ENV/,
    "DATABASE_URL must go to GITHUB_ENV (same-job consumption)"
  );
  assert.doesNotMatch(
    createRun,
    />>\s*"\$GITHUB_OUTPUT"/,
    "DATABASE_URL must not be written to GITHUB_OUTPUT (masked job outputs are empty downstream)"
  );
  assert.doesNotMatch(
    createRun,
    /database_url<<EOF/,
    "DATABASE_URL must not be a step output name (masked job outputs are empty downstream)"
  );
  const createEnv = /** @type {{ env?: Record<string, string> }} */ (create)
    .env ?? {};
  assert.equal(
    createEnv.PR_NUMBER,
    "${{ github.event.pull_request.number }}",
    "create must take pr number from github context, not a spoofable input"
  );
  assert.equal(createEnv.RUN_ID, "${{ github.run_id }}");

  const del = stepsWithKey[1];
  assert.equal(/** @type {{ if?: unknown }} */ (del).if, "always()");
  const delRun = String(/** @type {{ run?: string }} */ (del).run ?? "");
  assert.match(
    delRun,
    /authenticate-delete-target/,
    "delete must authenticate the namespaced branch name"
  );
  assert.doesNotMatch(
    delRun,
    /inputs\.branch_id/,
    "delete must not consume inputs.branch_id"
  );
  assert.match(
    delRun,
    /exit 1/,
    "delete must fail closed when Neon delete does not succeed"
  );
  assert.match(
    delRun,
    /HTTP 404/,
    "delete may treat HTTP 404 as already gone"
  );
}

const FORK_REFUSAL_ERROR =
  "schema rehearsal does not run for fork PRs (privileged trigger)";
const FORK_REFUSAL_COMPARISON =
  '"${{ github.event.pull_request.head.repo.full_name }}" != "${{ github.repository }}"';
const CREATE_STEP_NAME =
  "Create Neon COW branch off the clean rehearsal baseline";

/**
 * @param {unknown} doc
 * @returns {unknown[]}
 */
export function neonCowSteps(doc) {
  assert.equal(typeof doc, "object");
  assert.ok(doc && !Array.isArray(doc));
  const jobs = /** @type {{ jobs?: Record<string, unknown> }} */ (doc).jobs;
  const cow = jobs?.["neon-cow"];
  assert.ok(cow && typeof cow === "object", "missing neon-cow job");
  const steps = /** @type {{ steps?: unknown[] }} */ (cow).steps;
  assert.ok(Array.isArray(steps), "neon-cow must have steps");
  return steps;
}

/**
 * @param {unknown} step
 */
function stepRun(step) {
  return String(/** @type {{ run?: unknown }} */ (step)?.run ?? "");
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
  assert.ok(steps.length > 0, "neon-cow must have steps");
  const first = steps[0];
  assert.ok(
    first && typeof first === "object",
    "neon-cow first step must be an object"
  );
  const run = stepRun(first);
  assert.ok(
    run.includes(FORK_REFUSAL_ERROR),
    "fork refusal must be the FIRST step of neon-cow (before checkout and Neon create)"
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
  const prCheckoutIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      ) &&
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? ""
      ).includes("refs/pull/")
  );
  assert.ok(
    prCheckoutIndex > 0,
    "PR merge-ref checkout must exist after fork refusal"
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
  const steps = neonCowSteps(doc);
  const checkouts = steps.filter(
    (step) =>
      step &&
      typeof step === "object" &&
      typeof /** @type {{ uses?: unknown }} */ (step).uses === "string" &&
      String(/** @type {{ uses: string }} */ (step).uses).startsWith(
        "actions/checkout@"
      )
  );
  assert.ok(checkouts.length > 0, "neon-cow must have actions/checkout steps");
  for (const step of checkouts) {
    const withBlock =
      /** @type {{ with?: Record<string, unknown> }} */ (step).with ?? {};
    assert.ok(
      !Object.hasOwn(withBlock, "allow-unsafe-pr-checkout"),
      "no actions/checkout in this workflow may set allow-unsafe-pr-checkout"
    );
  }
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
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.[
          "sparse-checkout"
        ] ?? ""
      ).includes("neon-rehearsal-cow-guard.mjs")
  );
  assert.ok(
    trustedCheckout,
    "missing sparse-checkout of neon-rehearsal-cow-guard.mjs"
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

export const COW_PROPERTY_HELPERS = {
  forkRefusalIsFirst: assertForkRefusalIsFirst,
  forkRefusalFailsClosed: assertForkRefusalFailsClosed,
  noUnsafePrCheckout: assertNoUnsafePrCheckout,
  guardPinnedToWorkflowRevision: assertGuardLoadedFromWorkflowPin,
  baselineScrubbedPrecondition: assertBaselineScrubbedPrecondition,
};

/**
 * Mutation proof: the cloned doc still dumps as YAML, the named helper
 * throws, and every other property helper still passes.
 * @param {unknown} doc
 * @param {keyof typeof COW_PROPERTY_HELPERS} failingName
 */
export function assertOnlyHelperThrows(doc, failingName) {
  assertSerializesAsYaml(doc);
  for (const [name, fn] of Object.entries(COW_PROPERTY_HELPERS)) {
    if (name === failingName) {
      assert.throws(
        () => fn(doc),
        `${name} should throw after this mutation`
      );
    } else {
      assert.doesNotThrow(
        () => fn(doc),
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
    const usesCow = strings.some(([, value]) => value.includes(COW_USES_NEEDLE));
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
    `workflow(s) call neon-rehearsal-cow.yml outside ${JSON.stringify(COW_CALLER_ALLOWLIST)}: ${JSON.stringify(unexpectedCaller)}`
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

const realCow = load(readFileSync(COW_PATH, "utf8"));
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
function assertStrongPinnedCallee(cwd, sha, currentCallee) {
  const pinned = tryGitShowBytes(cwd, `${sha}:${TRUSTED_CALLEE_PATH}`);
  if (pinned === null) {
    throw new Error(
      `uses: pin ${sha} is a reachable commit but ${TRUSTED_CALLEE_PATH} is not at that revision; cannot-verify is not is-safe`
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

  if (pinnedCommitExists(cwd, sha)) {
    return assertStrongPinnedCallee(cwd, sha, opts.currentCallee);
  }

  const fetchResult = tryFetchPinnedCommit(cwd, sha, remote);
  if (fetchResult === "fetched" || pinnedCommitExists(cwd, sha)) {
    if (!pinnedCommitExists(cwd, sha)) {
      throw new Error(
        `uses: pin ${sha} fetch from ${remote} reported success but the commit is still missing; cannot-verify is not is-safe`
      );
    }
    return assertStrongPinnedCallee(cwd, sha, opts.currentCallee);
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
    `${mergeBase}:${TRUSTED_CALLEE_PATH}`
  );
  const mainCallee = tryGitShowBytes(
    cwd,
    `${originRef}:${TRUSTED_CALLEE_PATH}`
  );
  if (mergeBaseCallee === null || mainCallee === null) {
    throw new Error(
      `uses: pin ${sha} is not a reachable commit on ${remote} and ${originRef}/merge-base ${mergeBase} does not contain ${TRUSTED_CALLEE_PATH}; cannot-verify is not is-safe`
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

test("neon-rehearsal-cow.yml authenticates its caller and never outputs DATABASE_URL", () => {
  assertCowTrustBoundary(realCow);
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

test("SHA pin on the real caller resolves to this tree's neon-rehearsal-cow.yml", () => {
  const realCaller = loadRealCaller();
  const uses = String(
    /** @type {{ jobs?: Record<string, { uses?: string }> }} */ (realCaller)
      .jobs?.["neon-schema-rehearsal"]?.uses ?? ""
  );
  const result = assertPinnedCalleeMatchesTree({
    uses,
    currentCallee: readFileSync(COW_PATH),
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
    jobId: TRUSTED_CALLEE_JOB_ID,
  };
  assert.doesNotThrow(() => assertTrustedCaller(good));
  assert.doesNotThrow(() =>
    assertTrustedCaller({ ...good, workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/release` })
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
  jobId: TRUSTED_CALLEE_JOB_ID,
};

const CALLEE_WORKFLOW_REF = `${TRUSTED_REPOSITORY}/${TRUSTED_CALLEE_PATH}@refs/heads/main`;
const PATH_CHECK_NEEDLE = "if (parsed.filePath !== TRUSTED_CALLER_FILE_PATH)";
const COW_GUARD_SOURCE = join(repoRoot, "scripts/neon-rehearsal-cow-guard.mjs");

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
  const file = join(dir, "neon-rehearsal-cow-guard.mjs");
  writeFileSync(file, mutated);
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
  const ids = { prNumber: "1442", runId: "99", runAttempt: "1" };
  const name = expectedRehearsalBranchName(ids);
  assert.equal(name, "ci-rehearsal-pr-1442-99-1");
  assert.doesNotThrow(() => assertDeleteTarget({ branchName: name, ...ids }));
  assert.throws(
    () => assertDeleteTarget({ branchName: "main", ...ids }),
    /namespace/
  );
  assert.throws(
    () => assertDeleteTarget({ branchName: "ci-rehearsal-pr-1-2-3", ...ids }),
    /expected/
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

test("mutation (q) DATABASE_URL as a reusable/job output fails (masked values cannot propagate)", () => {
  const doc = load(
    readFileSync(join(FIXTURES, "q-masked-job-output.yml"), "utf8")
  );
  assert.throws(
    () => assertCowTrustBoundary(doc),
    /database_url|GITHUB_OUTPUT|masked/
  );
});

test("guard CLI authenticate-caller / delete-target / expected-branch-name", () => {
  const guard = join(repoRoot, "scripts/neon-rehearsal-cow-guard.mjs");
  const goodEnv = {
    ...process.env,
    EVENT_NAME: "pull_request_target",
    WORKFLOW_REF: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
    REPOSITORY: TRUSTED_REPOSITORY,
    JOB_ID: TRUSTED_CALLEE_JOB_ID,
    PR_NUMBER: "1442",
    RUN_ID: "99",
    RUN_ATTEMPT: "1",
    BRANCH_NAME: "ci-rehearsal-pr-1442-99-1",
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
  assert.equal(expected, "ci-rehearsal-pr-1442-99-1");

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
  assertSerializesAsYaml(realCow);
});

test("mutation: swapping the first step fails only forkRefusalIsFirst (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const steps = neonCowSteps(doc);
  const originalFirst = steps[0];
  steps[0] = steps[1];
  steps[1] = originalFirst;
  assertOnlyHelperThrows(doc, "forkRefusalIsFirst");
});

test("mutation: exit 0 on fork refusal fails only forkRefusalFailsClosed (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const step = findForkRefusalStep(doc);
  assert.ok(step && typeof step === "object");
  /** @type {{ run: string }} */ (step).run = stepRun(step).replace(
    /^\s*exit 1\s*$/m,
    "exit 0"
  );
  assertOnlyHelperThrows(doc, "forkRefusalFailsClosed");
});

test("mutation: allow-unsafe-pr-checkout on merge-ref checkout fails only noUnsafePrCheckout (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const prCheckout = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.ref ?? ""
      ).includes("refs/pull/")
  );
  assert.ok(prCheckout && typeof prCheckout === "object");
  const withBlock =
    /** @type {{ with?: Record<string, unknown> }} */ (prCheckout).with;
  assert.ok(withBlock);
  withBlock["allow-unsafe-pr-checkout"] = true;
  assertOnlyHelperThrows(doc, "noUnsafePrCheckout");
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
  assertOnlyHelperThrows(doc, "guardPinnedToWorkflowRevision");
});

test("mutation: guard checkout at github.sha fails only guardPinnedToWorkflowRevision (YAML still valid)", () => {
  const doc = structuredClone(realCow);
  const trustedCheckout = neonCowSteps(doc).find(
    (step) =>
      step &&
      typeof step === "object" &&
      String(
        /** @type {{ with?: Record<string, unknown> }} */ (step).with?.[
          "sparse-checkout"
        ] ?? ""
      ).includes("neon-rehearsal-cow-guard.mjs")
  );
  assert.ok(trustedCheckout && typeof trustedCheckout === "object");
  const withBlock =
    /** @type {{ with?: Record<string, unknown> }} */ (trustedCheckout).with;
  assert.ok(withBlock);
  withBlock.ref = "${{ github.sha }}";
  assertOnlyHelperThrows(doc, "guardPinnedToWorkflowRevision");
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
  assertOnlyHelperThrows(doc, "baselineScrubbedPrecondition");
});
