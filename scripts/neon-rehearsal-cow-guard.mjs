/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Trust predicates for the Neon rehearsal reusable workflow (#1437 / #1442).
 *
 * The callee receives NEON_API_KEY as a workflow_call secret. That is not a
 * boundary: any same-repo workflow can pass the repo secret. These helpers
 * authenticate the *caller* from GitHub-provided context (not spoofable
 * inputs) and refuse delete of anything outside this run's rehearsal
 * namespace (confused-deputy guard).
 *
 * No third-party imports — this file runs on the runner before npm ci, from
 * a checkout of github.workflow_sha (the caller workflow commit in this
 * same repo), never from PR code. job.workflow_sha does not exist.
 *
 * CLI:
 *   node scripts/neon-rehearsal-cow-guard.mjs authenticate-caller
 *   node scripts/neon-rehearsal-cow-guard.mjs authenticate-delete-target
 */

import { isMainModule } from "./lib/is-main.mjs";

export const TRUSTED_REPOSITORY = "The-AIE/conference-os";

/**
 * GitHub owner and repository names are case-insensitive: two repositories
 * cannot differ only by case, and github.repository reports whatever casing
 * the repository has today (The-AIE/Conference-OS after publication). Compare
 * the owner/repo identity case-insensitively; workflow file paths stay exact.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isTrustedRepository(value) {
  return String(value).toLowerCase() === TRUSTED_REPOSITORY.toLowerCase();
}

export const TRUSTED_CALLER_PATH =
  "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml";

export const TRUSTED_CALLEE_PATH = ".github/workflows/neon-rehearsal-cow.yml";

/** Relative file path encoded in TRUSTED_CALLER_PATH (github.workflow_ref is the caller). */
export const TRUSTED_CALLER_FILE_PATH =
  ".github/workflows/neon-schema-rehearsal.yml";

/**
 * Callee job ids that may run this guard (the jobs that hold
 * NEON_API_KEY). Empty github.job throws (fail closed — a missing job
 * id is not "trusted"). apply, rehearse, and verify never run this
 * guard.
 * @type {readonly string[]}
 */
export const TRUSTED_CALLEE_JOB_ID = Object.freeze(["provision", "cleanup"]);

export const TRUSTED_EVENT_NAME = "pull_request_target";

export const TRUSTED_CALLER_REFS = Object.freeze([
  "refs/heads/main",
  "refs/heads/release",
]);

export const REHEARSAL_BRANCH_RE = /^cow\/pr-([0-9]+)-([0-9]+)$/;

export const TRUSTED_COW_USES_RE =
  /^The-AIE\/conference-os\/\.github\/workflows\/neon-rehearsal-cow(?:-v[23]|-complete)?\.yml@[0-9a-f]{40}$/;

/** Workflows that may interpolate secrets.NEON_API_KEY. */
export const NEON_API_KEY_WORKFLOW_ALLOWLIST = Object.freeze([
  "neon-rehearsal-cow.yml",
  "neon-rehearsal-cow-v2.yml",
  "neon-rehearsal-cow-v3.yml",
  "neon-rehearsal-cow-complete.yml",
  "neon-schema-rehearsal.yml",
  "neon-preview-cleanup.yml",
  "production-migrate.yml",
  // workflow_dispatch-only maintenance job; never checks out or executes PR
  // code, so it does not share the pull_request_target callee's threat
  // model and does not need to go through it.
  "neon-rehearsal-baseline-sync.yml",
]);

/** Workflows that may call the rehearsal callee. */
export const COW_CALLER_ALLOWLIST = Object.freeze(["neon-schema-rehearsal.yml"]);

/**
 * Parse `github.workflow_ref` (`owner/repo/.github/workflows/file.yml@ref`).
 *
 * Inside a called reusable workflow this names the CALLER, not this callee.
 * GitHub: "When a reusable workflow is triggered by a caller workflow, the
 * github context is always associated with the caller workflow." The OIDC
 * `job_workflow_ref` claim is the callee, but it is not a github/job
 * expression — `job.workflow_file_path` does not exist (actionlint).
 *
 * Absent or unparseable input throws. Never skip.
 *
 * @param {string} [workflowRef]
 * @returns {{ path: string, ref: string, filePath: string }}
 */
export function parseWorkflowRef(workflowRef) {
  const value = String(workflowRef ?? "");
  const at = value.lastIndexOf("@");
  if (at <= 0) {
    throw new Error(`malformed github.workflow_ref '${value}'`);
  }
  const path = value.slice(0, at);
  const ref = value.slice(at + 1);
  if (!path || !ref) {
    throw new Error(`malformed github.workflow_ref '${value}'`);
  }
  const marker = "/.github/workflows/";
  const markerAt = path.indexOf(marker);
  if (markerAt < 0) {
    throw new Error(
      `github.workflow_ref '${value}' does not include a .github/workflows/ file path`
    );
  }
  const filePath = path.slice(markerAt + 1);
  if (!filePath) {
    throw new Error(
      `github.workflow_ref '${value}' is missing a workflow file path`
    );
  }
  return { path, ref, filePath };
}

/**
 * Mandatory workflow-file check derived from `github.workflow_ref`.
 *
 * This authenticates the CALLER YAML, not this callee. A derived path of
 * TRUSTED_CALLEE_PATH is a refusal — that would mean the reusable workflow
 * was invoked as if it were the control-plane. Do not read this as a
 * callee pin; GitHub does not expose the callee file path as a context
 * expression.
 *
 * @param {string} [workflowRef]
 * @returns {{ path: string, ref: string, filePath: string }}
 */
export function assertTrustedWorkflowPath(workflowRef) {
  const parsed = parseWorkflowRef(workflowRef);
  // Mandatory: empty used to skip the dead job.workflow_file_path check.
  if (parsed.filePath !== TRUSTED_CALLER_FILE_PATH) {
    throw new Error(
      `refusing workflow file path '${parsed.filePath}'; expected ${TRUSTED_CALLER_FILE_PATH} (github.workflow_ref names the caller, not ${TRUSTED_CALLEE_PATH})`
    );
  }
  return parsed;
}

/**
 * @param {{
 *   eventName?: string,
 *   workflowRef?: string,
 *   repository?: string,
 *   jobId?: string,
 * }} ctx
 */
export function assertTrustedCaller(ctx) {
  const eventName = String(ctx.eventName ?? "");
  const workflowRef = String(ctx.workflowRef ?? "");
  const repository = String(ctx.repository ?? "");
  const jobId = String(ctx.jobId ?? "");

  if (eventName !== TRUSTED_EVENT_NAME) {
    throw new Error(
      `refusing caller event '${eventName}'; only ${TRUSTED_EVENT_NAME} is the trusted control-plane (not pull_request / push / workflow_dispatch)`
    );
  }
  if (!isTrustedRepository(repository)) {
    throw new Error(
      `refusing repository '${repository}'; expected ${TRUSTED_REPOSITORY}`
    );
  }

  const parsed = assertTrustedWorkflowPath(workflowRef);
  const callerRepository = parsed.path.slice(
    0,
    parsed.path.length - parsed.filePath.length - 1
  );
  if (
    !isTrustedRepository(callerRepository) ||
    parsed.filePath !== TRUSTED_CALLER_FILE_PATH
  ) {
    throw new Error(
      `refusing caller workflow '${parsed.path}'; trusted control-plane is ${TRUSTED_CALLER_PATH}`
    );
  }
  if (!TRUSTED_CALLER_REFS.includes(parsed.ref)) {
    throw new Error(
      `refusing caller ref '${parsed.ref}'; expected one of ${TRUSTED_CALLER_REFS.join(", ")} (never a pull merge ref or feature branch)`
    );
  }

  if (!jobId) {
    throw new Error(
      `refusing empty github.job; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`
    );
  }
  if (!TRUSTED_CALLEE_JOB_ID.includes(jobId)) {
    throw new Error(
      `refusing github.job '${jobId}'; expected one of ${TRUSTED_CALLEE_JOB_ID.join(", ")}`
    );
  }
}

/**
 * @param {{ prNumber?: string | number, runId?: string | number, runAttempt?: string | number }} ids
 */
export function expectedRehearsalBranchName(ids) {
  const prNumber = String(ids.prNumber ?? "");
  const runId = String(ids.runId ?? "");
  if (!/^[0-9]+$/.test(prNumber)) {
    throw new Error(`pr_number must be digits, got '${prNumber}'`);
  }
  if (!/^[0-9]+$/.test(runId)) {
    throw new Error(`run_id must be digits, got '${runId}'`);
  }
  return `cow/pr-${prNumber}-${runId}`;
}

/**
 * Delete is namespaced to this run's rehearsal branch. A supplied Neon
 * branch id is never trusted; the caller must resolve id → name and pass
 * the name (or we look the name up ourselves).
 *
 * @param {{
 *   branchName?: string,
 *   prNumber?: string | number,
 *   runId?: string | number,
 *   runAttempt?: string | number,
 * }} ctx
 */
export function assertDeleteTarget(ctx) {
  const branchName = String(ctx.branchName ?? "");
  if (!REHEARSAL_BRANCH_RE.test(branchName)) {
    throw new Error(
      `refusing delete of '${branchName}'; not in the cow/pr-<n>-<run> namespace`
    );
  }
  const expected = expectedRehearsalBranchName(ctx);
  if (branchName !== expected) {
    throw new Error(
      `refusing delete of '${branchName}'; expected '${expected}' for this pull_request_target run`
    );
  }
}

/**
 * @param {string} uses
 * @param {string} [label]
 */
export function assertShaPinnedCowUses(uses, label = "uses") {
  const value = String(uses ?? "");
  if (/@(main|master|HEAD)(?:$|[^0-9a-f])/.test(value) || /@refs\//.test(value)) {
    throw new Error(
      `${label} must not use a mutable ref (@main / @master / @HEAD / @refs/...); got ${value}`
    );
  }
  if (!TRUSTED_COW_USES_RE.test(value)) {
    throw new Error(
      `${label} must be ${TRUSTED_COW_USES_RE} (40-hex SHA pin); got ${value}`
    );
  }
}

/**
 * Neon list-project-branches pagination, as documented at
 * https://neon.com/docs/reference/api/branches/list-project-branches
 *
 * `GET /projects/{project_id}/branches` returns `branches` and `pagination`.
 * The next page is requested by passing `response.pagination.next` as the
 * `cursor` query parameter. Stop when `pagination` is missing or
 * `pagination.next` is absent or `""`. The documented envelope has no
 * total or count field — do not invent one, and do not stop because some
 * other field looks like a count.
 *
 * Limitation: end-of-list is "no next cursor". A server that truncates a
 * page and omits `pagination.next` is not detectable from this envelope.
 * A unit test that feeds a fake page is not proof of a live Neon response.
 * The workflow that performs the authenticated calls (follow-up wiring)
 * must validate the live envelope against this contract.
 */
export const NEON_BRANCH_LIST_PAGINATION = Object.freeze({
  documentedAt:
    "https://neon.com/docs/reference/api/branches/list-project-branches",
  responseCursorPath: "pagination.next",
  requestQuery: "cursor",
  totalField: null,
});

/** Page cap so a cursor that never repeats and never ends cannot loop. */
export const MAX_BRANCH_LIST_PAGES = 50;

export const REHEARSAL_PARENT_BRANCH_NAME = "schema-rehearsal-baseline";

export const REHEARSAL_DATABASE_NAME = "neondb";

export const REHEARSAL_ROLE_NAME = "neondb_owner";

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "" && value === value.trim();
}

/**
 * Neon OpenAPI v2 `Branch.id`, `Branch.project_id`, `Branch.parent_id`,
 * and `Endpoint.id` use `^[a-z0-9-]{1,60}$`. The Branch.id description
 * requires a `br` prefix (example `br-small-term-683261`). Endpoint.id
 * requires an `ep` prefix (example `ep-little-smoke-851426`). Endpoint
 * host examples are `{id}.{region}.aws.neon.tech`, including an optional
 * `-pooler` label. These are shapes, not an allowlist of live ids.
 */
const NEON_OPENAPI_ID_RE = /^[a-z0-9-]{1,60}$/;
const NEON_BRANCH_ID_RE = /^br-[a-z0-9-]{1,57}$/;
const NEON_ENDPOINT_ID_RE = /^ep-[a-z0-9-]{1,57}$/;
const NEON_ENDPOINT_HOST_RE = /^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/;

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNeonProjectId(value) {
  return typeof value === "string" && NEON_OPENAPI_ID_RE.test(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNeonBranchId(value) {
  return typeof value === "string" && NEON_BRANCH_ID_RE.test(value) && NEON_OPENAPI_ID_RE.test(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNeonEndpointId(value) {
  return typeof value === "string" && NEON_ENDPOINT_ID_RE.test(value) && NEON_OPENAPI_ID_RE.test(value);
}

/**
 * @param {unknown} host
 * @param {unknown} endpointId
 */
function isNeonEndpointHost(host, endpointId) {
  if (typeof host !== "string" || host.length > 253 || !isNeonEndpointId(endpointId)) return false;
  if (!NEON_ENDPOINT_HOST_RE.test(host)) return false;
  return host.startsWith(`${endpointId}.`) || host.startsWith(`${endpointId}-pooler.`);
}

/**
 * Drop URI, password, and key material from a message that included an
 * untrusted API field. Static guard text has none of these tokens.
 * @param {unknown} value
 */
function sanitizeUntrustedText(value) {
  return String(value ?? "")
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[REDACTED]")
    .replace(/[^\s]*password[^\s]*/gi, "[REDACTED]")
    .replace(/[^\s]*api[_-]?key[^\s]*/gi, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/**
 * @param {unknown} err
 * @param {string} fallback
 */
function rethrowSanitized(err, fallback) {
  const message = sanitizeUntrustedText(err instanceof Error ? err.message : String(err));
  throw new Error(message || fallback);
}

/**
 * @param {unknown} status
 */
function statusToken(status) {
  if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
    return String(status);
  }
  return "malformed";
}

/**
 * @param {unknown} body
 * @param {string} label
 */
function assertBranchListPage(body, label) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(`${label} is malformed`);
  }
  const page = /** @type {Record<string, unknown>} */ (body);
  if (!Array.isArray(page.branches)) {
    throw new Error(`${label} is malformed`);
  }
  if (Object.hasOwn(page, "pagination") && page.pagination != null) {
    if (typeof page.pagination !== "object" || Array.isArray(page.pagination)) {
      throw new Error(`${label} pagination is malformed`);
    }
    const next = /** @type {{ next?: unknown }} */ (page.pagination).next;
    // Opaque query value. Content is not an identity check. B encodes it
    // under the fixed Neon origin. Only a non-string is malformed.
    if (next != null && typeof next !== "string") {
      throw new Error(`${label} pagination.next is malformed`);
    }
  }
  for (const branch of page.branches) {
    assertInventoryBranch(branch);
  }
}

/**
 * @param {unknown} branch
 */
function assertInventoryBranch(branch) {
  if (!branch || typeof branch !== "object" || Array.isArray(branch)) {
    throw new Error("branch list page is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (branch);
  if (!isNeonBranchId(row.id) || !isNeonProjectId(row.project_id) || !isNonEmptyString(row.name)) {
    throw new Error("branch list page is malformed");
  }
  if (Object.hasOwn(row, "default") && typeof row.default !== "boolean") {
    throw new Error("branch list page is malformed");
  }
  if (Object.hasOwn(row, "protected") && typeof row.protected !== "boolean") {
    throw new Error("branch list page is malformed");
  }
}

/**
 * Exhaust list-project-branches. `listBranches(cursor)` is called with
 * `undefined` for the first page and then with the exact `pagination.next`
 * string. This function does not read a total field.
 *
 * @param {(cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>} listBranches
 */
export async function exhaustProjectBranchList(listBranches) {
  try {
    return await exhaustProjectBranchPages(listBranches);
  } catch (err) {
    rethrowSanitized(err, "branch list page is malformed");
  }
}

/**
 * @param {(cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>} listBranches
 */
async function exhaustProjectBranchPages(listBranches) {
  /** @type {Array<Record<string, unknown>>} */
  const branches = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  /** @type {string | undefined} */
  let cursor;
  let pages = 0;

  for (;;) {
    if (pages >= MAX_BRANCH_LIST_PAGES) {
      throw new Error("branch list pagination exhausted the page cap");
    }
    /** @type {{ status?: number, body?: unknown }} */
    let response;
    try {
      response = await listBranches(cursor);
    } catch {
      throw new Error("branch list page failed");
    }
    const status = response?.status ?? 200;
    if (status !== 200) {
      throw new Error(`branch list page status ${statusToken(status)}`);
    }
    assertBranchListPage(response?.body, "branch list page");
    const page = /** @type {{ branches: Array<Record<string, unknown>>, pagination?: { next?: string } }} */ (
      response.body
    );
    for (const branch of page.branches) {
      if (!isNeonBranchId(branch.id)) {
        throw new Error("branch id is malformed");
      }
      if (seenIds.has(branch.id)) {
        throw new Error(`duplicate branch id ${branch.id}`);
      }
      seenIds.add(String(branch.id));
      branches.push(branch);
    }
    pages += 1;
    const next = page.pagination?.next;
    if (next == null || next === "") {
      return branches;
    }
    if (seenCursors.has(next)) {
      throw new Error("pagination cursor repeated");
    }
    seenCursors.add(next);
    cursor = next;
  }
}

/**
 * Canonical preview project id from the trusted install map.
 * Slug `canonical` is the conference-os-vercel install. This is not a
 * second allowlist — the map file is the source.
 *
 * @param {unknown} installMap
 * @returns {string}
 */
export function canonicalPreviewProjectId(installMap) {
  const installs = /** @type {{ installs?: Record<string, { slug?: string, neon?: { preview?: { projectId?: string }, production?: { projectId?: string } } }> }} */ (
    installMap
  )?.installs;
  if (!installs || typeof installs !== "object") {
    throw new Error("install map is missing installs");
  }
  const canonical = Object.values(installs).find((entry) => entry?.slug === "canonical");
  const projectId = String(canonical?.neon?.preview?.projectId ?? "").trim();
  if (!canonical || !projectId) {
    throw new Error("install map is missing the canonical preview project");
  }
  return projectId;
}

/**
 * Every install production project id, including pinBranch null.
 * @param {unknown} installMap
 * @returns {string[]}
 */
export function productionProjectIds(installMap) {
  const installs = /** @type {{ installs?: Record<string, { neon?: { production?: { projectId?: string } } }> }} */ (
    installMap
  )?.installs;
  if (!installs || typeof installs !== "object") {
    throw new Error("install map is missing installs");
  }
  /** @type {string[]} */
  const ids = [];
  const seen = new Set();
  for (const [key, entry] of Object.entries(installs)) {
    const projectId = String(entry?.neon?.production?.projectId ?? "").trim();
    if (!projectId) {
      throw new Error(`install map is missing ${key} production project id`);
    }
    if (seen.has(projectId)) continue;
    seen.add(projectId);
    ids.push(projectId);
  }
  if (ids.length === 0) {
    throw new Error("install map production project set is empty");
  }
  return ids;
}

/**
 * Selected project must equal the canonical preview project AND differ
 * from every production project. A map whose preview id was edited to a
 * production project id fails closed. Name equality is not identity.
 *
 * @param {unknown} projectId
 * @param {unknown} installMap
 * @returns {string}
 */
export function assertSelectedRehearsalProject(projectId, installMap) {
  const selected = String(projectId ?? "").trim();
  if (!selected) {
    throw new Error("selected project is empty");
  }
  const preview = canonicalPreviewProjectId(installMap);
  const production = productionProjectIds(installMap);
  if (production.includes(preview)) {
    throw new Error("canonical preview project id is a production project");
  }
  if (selected !== preview) {
    throw new Error("selected project is not the canonical preview project");
  }
  if (production.includes(selected)) {
    throw new Error("selected project is a production project");
  }
  return selected;
}

/**
 * @param {unknown} context
 * @param {{ prNumber: string, runId: string }} ids
 */
function assertAttestationContext(context, ids) {
  if (!context || typeof context !== "object") {
    throw new Error("workflow context is missing");
  }
  const ctx = /** @type {Record<string, unknown>} */ (context);
  const workflowSha = String(ctx.workflowSha ?? "");
  if (!/^[0-9a-f]{40}$/.test(workflowSha)) {
    throw new Error("workflow SHA must be 40 hex");
  }
  if (String(ctx.prNumber ?? "") !== ids.prNumber) {
    throw new Error("workflow context pr number does not match");
  }
  if (String(ctx.runId ?? "") !== ids.runId) {
    throw new Error("workflow context run id does not match");
  }
  assertTrustedCaller({
    eventName: String(ctx.eventName ?? ""),
    workflowRef: String(ctx.workflowRef ?? ""),
    repository: String(ctx.repository ?? ""),
    jobId: String(ctx.jobId ?? ""),
  });
  return {
    eventName: String(ctx.eventName),
    repository: String(ctx.repository),
    workflowRef: String(ctx.workflowRef),
    workflowSha,
    prNumber: ids.prNumber,
    runId: ids.runId,
    jobId: String(ctx.jobId),
  };
}

/**
 * @param {Array<Record<string, unknown>>} branches
 * @param {string} projectId
 * @param {string} expectedChildName
 */
function resolveFreshParent(branches, projectId, expectedChildName) {
  const parents = branches.filter((branch) => branch.name === REHEARSAL_PARENT_BRANCH_NAME);
  if (parents.length === 0) {
    throw new Error(`parent branch ${REHEARSAL_PARENT_BRANCH_NAME} is missing`);
  }
  if (parents.length > 1) {
    throw new Error(`parent branch ${REHEARSAL_PARENT_BRANCH_NAME} is ambiguous`);
  }
  const parent = parents[0];
  if (parent.project_id !== projectId) {
    throw new Error("parent project does not match the selected project");
  }
  if (!isNonEmptyString(parent.id)) {
    throw new Error("parent branch id is malformed");
  }
  for (const branch of branches) {
    if (branch.project_id !== projectId) {
      throw new Error("inventory branch project does not match the selected project");
    }
    if (branch.name === expectedChildName) {
      throw new Error("expected child name is already in the inventory");
    }
  }
  return parent;
}

/**
 * @param {unknown} branch
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function readBranchObject(branch, label) {
  if (!branch || typeof branch !== "object" || Array.isArray(branch)) {
    throw new Error(`${label} branch is malformed`);
  }
  const row = /** @type {Record<string, unknown>} */ (branch);
  if (!isNeonBranchId(row.id) || !isNeonProjectId(row.project_id) || !isNonEmptyString(row.name)) {
    throw new Error(`${label} branch is malformed`);
  }
  if (!isNeonBranchId(row.parent_id)) {
    throw new Error(`${label} branch is malformed`);
  }
  if (typeof row.default !== "boolean" || typeof row.protected !== "boolean") {
    throw new Error(`${label} branch is malformed`);
  }
  return row;
}

/**
 * @param {unknown} body
 * @param {string} label
 */
function readBranchEnvelope(body, label) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(`${label} response is malformed`);
  }
  return readBranchObject(/** @type {{ branch?: unknown }} */ (body).branch, label);
}

const CHILD_BINDINGS = ["id", "project_id", "name", "parent_id", "default", "protected"];

/**
 * @param {Record<string, unknown>} created
 * @param {Record<string, unknown>} fetched
 * @param {{ projectId: string, name: string, parentId: string, preInventoryIds: Set<string> }} expected
 */
function assertCreateAndGetAgree(created, fetched, expected) {
  for (const field of CHILD_BINDINGS) {
    if (created[field] !== fetched[field]) {
      throw new Error(`create and fresh GET disagree on ${field}`);
    }
  }
  if (created.id === expected.parentId) {
    throw new Error("child id equals the parent id");
  }
  if (expected.preInventoryIds.has(String(created.id))) {
    throw new Error("child id was already in the pre-create inventory");
  }
  if (created.project_id !== expected.projectId) {
    throw new Error("child project_id does not match the selected project");
  }
  if (created.name !== expected.name) {
    throw new Error("child name does not match the expected rehearsal branch");
  }
  if (created.parent_id !== expected.parentId) {
    throw new Error("child parent_id does not match the resolved parent");
  }
  if (created.default !== false) {
    throw new Error("child default must be false");
  }
  if (created.protected !== false) {
    throw new Error("child protected must be false");
  }
}

/**
 * @param {unknown} body
 * @param {{ projectId: string, branchId: string }} expected
 * @returns {{ id: string, host: string }}
 */
function assertFreshReadWriteEndpoint(body, expected) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("endpoint list is malformed");
  }
  const envelope = /** @type {{ endpoints?: unknown, pagination?: { next?: unknown } }} */ (body);
  if (envelope.pagination && typeof envelope.pagination === "object") {
    const next = envelope.pagination.next;
    if (typeof next === "string" && next !== "") {
      throw new Error("endpoint list pagination.next is present; refusing a partial endpoint list");
    }
  }
  if (!Array.isArray(envelope.endpoints)) {
    throw new Error("endpoint list is malformed");
  }
  const readWrite = [];
  for (const endpoint of envelope.endpoints) {
    if (!endpoint || typeof endpoint !== "object") {
      throw new Error("endpoint list is malformed");
    }
    const row = /** @type {Record<string, unknown>} */ (endpoint);
    if (row.type !== "read_write") continue;
    readWrite.push(row);
  }
  if (readWrite.length !== 1) {
    throw new Error("read_write endpoint is missing");
  }
  const endpoint = readWrite[0];
  if (!isNeonEndpointId(endpoint.id) || !isNeonEndpointHost(endpoint.host, endpoint.id)) {
    throw new Error("endpoint list is malformed");
  }
  if (!isNeonProjectId(endpoint.project_id) || !isNeonBranchId(endpoint.branch_id)) {
    throw new Error("endpoint list is malformed");
  }
  if (endpoint.project_id !== expected.projectId) {
    throw new Error("endpoint project id does not match the child");
  }
  if (endpoint.branch_id !== expected.branchId) {
    throw new Error("endpoint branch id does not match the child");
  }
  return { id: String(endpoint.id), host: String(endpoint.host) };
}

/**
 * The fresh endpoint host is not proof by itself. It must not carry any
 * install-map production endpoint fingerprint. Project id is checked
 * separately; this is the host binding.
 *
 * @param {{ id: string, host: string }} endpoint
 * @param {unknown} installMap
 */
function assertEndpointIsNotProduction(endpoint, installMap) {
  const installs = /** @type {{ installs?: Record<string, { neon?: { production?: { endpointFingerprint?: string } } }> }} */ (
    installMap
  )?.installs;
  if (!installs) throw new Error("install map is missing installs");
  for (const [key, entry] of Object.entries(installs)) {
    const fingerprint = String(entry?.neon?.production?.endpointFingerprint ?? "").trim();
    if (!fingerprint) {
      throw new Error(`install map is missing ${key} production endpoint fingerprint`);
    }
    const needle = fingerprint.toLowerCase();
    if (endpoint.host.toLowerCase().includes(needle) || endpoint.id.toLowerCase().includes(needle)) {
      throw new Error("endpoint host matches a production fingerprint");
    }
  }
}

const SECRET_MARKERS = [
  /postgres(?:ql)?:\/\//i,
  /:\/\/\S+/,
  /password/i,
  /NEON_API_KEY/i,
  /Bearer\s+\S+/i,
  /api[_-]?key/i,
];

/**
 * @param {unknown} value
 * @param {string} path
 */
function assertNoSecretStrings(value, path) {
  if (typeof value === "string") {
    for (const marker of SECRET_MARKERS) {
      if (marker.test(value)) {
        throw new Error(`manifest field ${path} contains a secret-shaped value`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoSecretStrings(entry, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (/uri|url|password|secret|token|key/i.test(key)) {
        throw new Error(`manifest field ${path}.${key} is not allowed`);
      }
      assertNoSecretStrings(child, path ? `${path}.${key}` : key);
    }
  }
}

/**
 * @param {{ status?: number, body?: unknown }} response
 * @param {string} label
 * @param {number[]} allowed
 */
function assertHttpOk(response, label, allowed) {
  const status = response?.status;
  if (!allowed.includes(Number(status))) {
    throw new Error(`${label} status ${statusToken(status)}`);
  }
}

/**
 * Attest a fresh rehearsal child BEFORE any role-password rotation.
 *
 * Call order: project + context, exhaustive pre-create inventory, create,
 * fresh GET, fresh endpoint list, manifest. `client.rotateRole`,
 * `client.resetPassword`, and `input.onMutation` are never called — role
 * rotation stays in the workflow, after this returns.
 *
 * The client is injected. This function does not open a socket. A fake
 * client that returns 200 is not a live Neon proof.
 *
 * @param {{
 *   projectId: string,
 *   installMap: unknown,
 *   prNumber: string | number,
 *   runId: string | number,
 *   context: Record<string, unknown>,
 *   client: {
 *     listBranches: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *     createBranch: (spec: { projectId: string, name: string, parentId: string }) => Promise<{ status?: number, body?: unknown }>,
 *     getBranch: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     listEndpoints: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     rotateRole?: (...args: unknown[]) => unknown,
 *     resetPassword?: (...args: unknown[]) => unknown,
 *   },
 *   onMutation?: (...args: unknown[]) => unknown,
 * }} input
 */
export async function attestRehearsalChildBeforeRoleRotation(input) {
  try {
    return await attestRehearsalChild(input);
  } catch (err) {
    rethrowSanitized(err, "rehearsal response was malformed");
  }
}

/**
 * @param {Parameters<typeof attestRehearsalChildBeforeRoleRotation>[0]} input
 */
async function attestRehearsalChild(input) {
  const prNumber = String(input?.prNumber ?? "");
  const runId = String(input?.runId ?? "");
  const expectedName = expectedRehearsalBranchName({ prNumber, runId });
  const projectId = assertSelectedRehearsalProject(input?.projectId, input?.installMap);
  const context = assertAttestationContext(input?.context, { prNumber, runId });
  const client = input?.client;
  if (!client || typeof client.listBranches !== "function" || typeof client.createBranch !== "function") {
    throw new Error("rehearsal client is missing listBranches or createBranch");
  }
  if (typeof client.getBranch !== "function" || typeof client.listEndpoints !== "function") {
    throw new Error("rehearsal client is missing getBranch or listEndpoints");
  }

  const branches = await exhaustProjectBranchList((cursor) => client.listBranches(cursor));
  const parent = resolveFreshParent(branches, projectId, expectedName);
  const preInventoryIds = new Set(branches.map((branch) => String(branch.id)));

  /** @type {{ status?: number, body?: unknown }} */
  let createdResponse;
  try {
    createdResponse = await client.createBranch({
      projectId,
      name: expectedName,
      parentId: String(parent.id),
    });
  } catch {
    throw new Error("create branch failed");
  }
  assertHttpOk(createdResponse, "create branch", [200, 201]);
  const created = readBranchEnvelope(createdResponse.body, "create");

  /** @type {{ status?: number, body?: unknown }} */
  let fetchedResponse;
  try {
    fetchedResponse = await client.getBranch(String(created.id));
  } catch {
    throw new Error("get branch failed");
  }
  assertHttpOk(fetchedResponse, "get branch", [200]);
  const fetched = readBranchEnvelope(fetchedResponse.body, "get");
  assertCreateAndGetAgree(created, fetched, {
    projectId,
    name: expectedName,
    parentId: String(parent.id),
    preInventoryIds,
  });

  /** @type {{ status?: number, body?: unknown }} */
  let endpointResponse;
  try {
    endpointResponse = await client.listEndpoints(String(created.id));
  } catch {
    throw new Error("list endpoints failed");
  }
  assertHttpOk(endpointResponse, "list endpoints", [200]);
  const endpoint = assertFreshReadWriteEndpoint(endpointResponse.body, {
    projectId,
    branchId: String(created.id),
  });
  assertEndpointIsNotProduction(endpoint, input.installMap);

  const manifest = {
    projectId,
    parent: { id: String(parent.id), name: REHEARSAL_PARENT_BRANCH_NAME },
    child: { id: String(created.id), name: expectedName },
    endpoint: { id: endpoint.id, host: endpoint.host },
    workflowSha: context.workflowSha,
    context,
  };
  assertNoSecretStrings(manifest, "manifest");
  return manifest;
}

function cliAuthenticateCaller() {
  assertTrustedCaller({
    eventName: process.env.EVENT_NAME,
    workflowRef: process.env.WORKFLOW_REF,
    repository: process.env.REPOSITORY,
    jobId: process.env.JOB_ID,
  });
  console.log("caller authenticated");
}

function cliAuthenticateDeleteTarget() {
  assertDeleteTarget({
    branchName: process.env.BRANCH_NAME,
    prNumber: process.env.PR_NUMBER,
    runId: process.env.RUN_ID,
    runAttempt: process.env.RUN_ATTEMPT,
  });
  console.log(`delete target authenticated: ${process.env.BRANCH_NAME}`);
}

function cliExpectedBranchName() {
  process.stdout.write(
    expectedRehearsalBranchName({
      prNumber: process.env.PR_NUMBER,
      runId: process.env.RUN_ID,
      runAttempt: process.env.RUN_ATTEMPT,
    })
  );
}

function main(argv) {
  const cmd = argv[2];
  if (cmd === "authenticate-caller") {
    cliAuthenticateCaller();
    return;
  }
  if (cmd === "authenticate-delete-target") {
    cliAuthenticateDeleteTarget();
    return;
  }
  if (cmd === "expected-branch-name") {
    cliExpectedBranchName();
    return;
  }
  throw new Error(
    `usage: neon-rehearsal-cow-guard.mjs authenticate-caller | authenticate-delete-target | expected-branch-name (got ${cmd ?? ""})`
  );
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  try {
    main(process.argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`::error::${message}`);
    process.exit(1);
  }
}
