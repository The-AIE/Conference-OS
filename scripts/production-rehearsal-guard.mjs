#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Production ephemeral rehearsal guard.
 * Install identity is the named entry of the trusted install map.
 *
 * Prepare, attested create, canonical URI binding, inner lifecycle, and
 * outer cleanup are dependency-injected. A mocked client is not a live
 * Neon proof: every receipt sets liveProof false. Importing this module
 * does not open a socket and does not read a provider.
 *
 * The Stage 1a pending-capability list is gone on purpose. Those four
 * names are real exports. CLI remains prepare and cleanup only.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import { isMainModule } from "./lib/is-main.mjs";

/**
 * Structural policy for the production ephemeral rehearsal.
 * Project id, Neon parent branch, and production endpoint come from the
 * named install in the trusted map (git HEAD). This file does not keep a
 * second copy of those ids.
 * @type {Readonly<{
 *   repository: string,
 *   eventName: string,
 *   workflowFile: string,
 *   ref: string,
 *   gitBranch: string,
 *   producerJob: string,
 *   cleanupJob: string,
 *   database: string,
 *   role: string,
 *   expiryHours: number,
 * }>}
 */
export const POLICY = Object.freeze({
  repository: "The-AIE/conference-os",
  eventName: "workflow_dispatch",
  workflowFile: ".github/workflows/production-migrate.yml",
  ref: "refs/heads/main",
  gitBranch: "main",
  producerJob: "apply-production-migrations",
  cleanupJob: "cleanup-ephemeral-rehearsal",
  database: "neondb",
  role: "neondb_owner",
  expiryHours: 24,
});

const INSTALL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

/**
 * @returns {string}
 */
export function workflowRefFor() {
  return `${POLICY.repository}/${POLICY.workflowFile}@${POLICY.ref}`;
}

/**
 * @type {Readonly<{
 *   install: string,
 *   projectId: string,
 *   parentBranchName: string,
 *   productionEndpointFingerprint: string,
 *   database: string,
 *   role: string,
 *   fingerprints: readonly string[],
 *   gitBranch: string,
 * }> | null}
 */
let sealedInstall = null;

/**
 * Fail closed when no install has been bound for this process.
 */
export function requireSealedInstall() {
  if (sealedInstall == null) {
    throw new Error("sealed install target is unbound");
  }
  return sealedInstall;
}

/**
 * @returns {NonNullable<typeof sealedInstall>}
 */
function T() {
  return requireSealedInstall();
}

/**
 * Bind the named install. assertSealedInstallMap itself does not bind.
 *
 * @param {unknown} map
 * @param {unknown} installName
 */
export function bindSealedInstall(map, installName) {
  sealedInstall = assertSealedInstallMap(map, installName);
  return sealedInstall;
}

/** Safety-net lifetime recorded on the admission. Not cleanup proof. */
export const CHILD_EXPIRY_MS = POLICY.expiryHours * 60 * 60 * 1000;
/**
 * Same page cap as the proven branch-list walker. A cursor that never
 * ends cannot loop past this. Not a loosened timeout.
 */
export const MAX_BRANCH_LIST_PAGES = 50;

/** Frozen phase names. A mocked run never reports a live pass. */
export const PHASES = Object.freeze([
  "START",
  "PREPARE_READ",
  "ADMISSION_UPLOADED",
  "CREATE",
  "CHILD_ATTESTED",
  "URI_BOUND",
  "NORMAL_APPLY",
  "INNER_ABSENCE",
  "OUTER_ABSENCE",
]);

export const USAGE = "usage: production-rehearsal-guard.mjs <prepare|cleanup>";

const SHA_RE = /^[0-9a-f]{40}$/;
const RUN_ID_RE = /^[1-9][0-9]{0,18}$/;
const ATTEMPT_RE = /^[1-9][0-9]{0,8}$/;
const ARTIFACT_ID_RE = /^[1-9][0-9]{0,18}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const BRANCH_ID_RE = /^br-[a-z0-9-]{1,57}$/;
const ENDPOINT_ID_RE = /^ep-[a-z0-9-]{1,57}$/;
const PROJECT_ID_RE = /^[a-z0-9-]{1,60}$/;
const BRANCH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/;
const ENDPOINT_HOST_RE = /^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/;
const CONTROL_RE = /[\u0000-\u001F\u007F\u2028\u2029]/;
const SECRET_RE = [
  /postgres(?:ql)?:\/\//i,
  /:\/\/\S+/,
  /password/i,
  /NEON_API_KEY/i,
  /Bearer\s+\S+/i,
  /api[_-]?key/i,
];

/**
 * Static client messages that carry no body, key, or URL.
 * @type {ReadonlySet<string>}
 */
const SAFE_CLIENT_MESSAGES = new Set([
  "API redirect was refused",
  "API path is malformed",
  "API origin is not the fixed Neon origin",
  "API response is malformed",
  "API response JSON is malformed",
  "API status is malformed",
  "API request failed",
  "pagination cursor is malformed",
  "API key is missing",
]);

/**
 * @param {unknown} err
 * @param {string} fallback
 */
function rethrowSafeClient(err, fallback) {
  const message = err instanceof Error ? err.message : "";
  if (SAFE_CLIENT_MESSAGES.has(message)) {
    throw new Error(message);
  }
  throw new Error(fallback);
}

/**
 * @param {unknown} value
 */
function hasSecretShape(value) {
  return typeof value === "string" && SECRET_RE.some((pattern) => pattern.test(value));
}

/**
 * @param {string} runId
 * @param {string} runAttempt
 */
export function ownedChildName(runId, runAttempt) {
  if (!RUN_ID_RE.test(runId) || !ATTEMPT_RE.test(runAttempt)) {
    throw new Error("strict context refused: run id");
  }
  return `prod-rehearsal/${POLICY.repository.toLowerCase()}/${runId}/${runAttempt}`;
}

/**
 * @param {string} runId
 */
function ownedRunPrefix(runId) {
  return `prod-rehearsal/${POLICY.repository.toLowerCase()}/${runId}/`;
}

/**
 * Read the checkout HEAD with git. There is no verified flag.
 *
 * @param {unknown} checkoutDir
 * @returns {string}
 */
export function readCheckoutHead(checkoutDir) {
  if (typeof checkoutDir !== "string" || checkoutDir === "" || !isAbsolute(checkoutDir)) {
    throw new Error("strict context refused: checkout head");
  }
  if (CONTROL_RE.test(checkoutDir) || checkoutDir.split("/").includes("..")) {
    throw new Error("strict context refused: checkout head");
  }
  let output = "";
  try {
    output = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: checkoutDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    });
  } catch {
    throw new Error("strict context refused: checkout head");
  }
  const head = String(output).trim();
  if (!SHA_RE.test(head)) {
    throw new Error("strict context refused: checkout head");
  }
  return head;
}

/**
 * Seal the named install from a parsed map. The map argument is the bytes
 * from git, not a caller-selected project. This does not bind the process.
 *
 * @param {unknown} map
 * @param {unknown} installName
 */
export function assertSealedInstallMap(map, installName) {
  if (typeof installName !== "string" || !INSTALL_NAME_RE.test(installName)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (map == null || typeof map !== "object" || Array.isArray(map)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  const record = /** @type {Record<string, unknown>} */ (map);
  if (record.defaultDatabaseName !== POLICY.database) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (POLICY.role !== "neondb_owner") {
    throw new Error("trusted install map does not match the sealed target");
  }
  const installs = record.installs;
  if (installs == null || typeof installs !== "object" || Array.isArray(installs)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  const install = /** @type {Record<string, unknown>} */ (installs)[installName];
  if (install == null || typeof install !== "object" || Array.isArray(install)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  const neon = /** @type {Record<string, unknown>} */ (install).neon;
  if (neon == null || typeof neon !== "object" || Array.isArray(neon)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  const production = /** @type {Record<string, unknown>} */ (neon).production;
  if (production == null || typeof production !== "object" || Array.isArray(production)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  const prod = /** @type {Record<string, unknown>} */ (production);
  if (typeof prod.projectId !== "string" || !PROJECT_ID_RE.test(prod.projectId)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (typeof prod.branch !== "string" || !BRANCH_NAME_RE.test(prod.branch)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (typeof prod.endpointFingerprint !== "string" || !ENDPOINT_ID_RE.test(prod.endpointFingerprint)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (Object.hasOwn(prod, "role") && prod.role !== POLICY.role) {
    throw new Error("trusted install map does not match the sealed target");
  }
  if (Object.hasOwn(prod, "database") && prod.database !== POLICY.database) {
    throw new Error("trusted install map does not match the sealed target");
  }
  /** @type {string[]} */
  const fingerprints = [];
  for (const entry of Object.values(/** @type {Record<string, unknown>} */ (installs))) {
    if (entry == null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("trusted install map does not match the sealed target");
    }
    const endpoint = /** @type {{ neon?: { production?: { endpointFingerprint?: unknown } } }} */ (entry).neon
      ?.production?.endpointFingerprint;
    if (typeof endpoint !== "string" || !ENDPOINT_ID_RE.test(endpoint)) {
      throw new Error("trusted install map does not match the sealed target");
    }
    fingerprints.push(endpoint);
  }
  if (!fingerprints.includes(prod.endpointFingerprint)) {
    throw new Error("trusted install map does not match the sealed target");
  }
  return Object.freeze({
    install: installName,
    projectId: prod.projectId,
    parentBranchName: prod.branch,
    productionEndpointFingerprint: prod.endpointFingerprint,
    database: POLICY.database,
    role: POLICY.role,
    fingerprints: Object.freeze(fingerprints),
    gitBranch: POLICY.gitBranch,
  });
}

/**
 * Read the install map from the immutable commit, not the worktree file,
 * and bind that named install for this process.
 *
 * @param {unknown} checkoutDir
 * @param {unknown} installName
 */
export function readTrustedInstallMap(checkoutDir, installName) {
  if (typeof checkoutDir !== "string" || checkoutDir === "" || !isAbsolute(checkoutDir)) {
    throw new Error("trusted install map is unreadable");
  }
  if (CONTROL_RE.test(checkoutDir) || checkoutDir.split("/").includes("..")) {
    throw new Error("trusted install map is unreadable");
  }
  let output = "";
  try {
    output = execFileSync("git", ["show", "HEAD:config/install-database-map.json"], {
      cwd: checkoutDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
  } catch {
    throw new Error("trusted install map is unreadable");
  }
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("trusted install map is unreadable");
  }
  const resolved = resolveOperatorIdentifiers(parsed);
  try {
    return bindSealedInstall(resolved, installName);
  } catch (err) {
    if (err instanceof Error && err.message === "trusted install map does not match the sealed target") {
      throw err;
    }
    throw new Error("trusted install map is unreadable");
  }
}

/**
 * @param {unknown} runnerTemp
 * @returns {string}
 */
export function resolveRunnerRoot(runnerTemp) {
  if (typeof runnerTemp !== "string" || runnerTemp === "" || !isAbsolute(runnerTemp)) {
    throw new Error("admission path is missing");
  }
  if (CONTROL_RE.test(runnerTemp) || runnerTemp.split("/").includes("..")) {
    throw new Error("admission path is missing");
  }
  const root = runnerTemp.endsWith("/") ? runnerTemp.slice(0, -1) : runnerTemp;
  if (root === "" || basename(root) === "production-rehearsal") {
    throw new Error("admission path is missing");
  }
  return root;
}

/**
 * @param {unknown} runnerTemp
 * @param {string} runAttempt
 */
export function resolveAdmissionPath(runnerTemp, runAttempt) {
  if (typeof runAttempt !== "string" || !ATTEMPT_RE.test(runAttempt)) {
    throw new Error("admission path is missing");
  }
  return join(resolveRunnerRoot(runnerTemp), "production-rehearsal", `admission-${runAttempt}.json`);
}

/**
 * @param {unknown} runnerTemp
 */
export function resolveReceiptDir(runnerTemp) {
  return join(resolveRunnerRoot(runnerTemp), "production-rehearsal", "receipts");
}

/**
 * @param {unknown} runnerTemp
 */
export function resolveDownloadDir(runnerTemp) {
  return join(resolveRunnerRoot(runnerTemp), "production-rehearsal", "downloads");
}

/**
 * @param {unknown} admissionPath
 * @param {string} runAttempt
 */
function assertAdmissionFileAbi(admissionPath, runAttempt) {
  if (typeof admissionPath !== "string" || admissionPath === "" || !isAbsolute(admissionPath)) {
    throw new Error("admission path is missing");
  }
  if (CONTROL_RE.test(admissionPath) || admissionPath.split("/").includes("..")) {
    throw new Error("admission path is missing");
  }
  if (basename(admissionPath) !== `admission-${runAttempt}.json`) {
    throw new Error("admission path is missing");
  }
  const parent = dirname(admissionPath);
  if (basename(parent) !== "production-rehearsal") {
    throw new Error("admission path is missing");
  }
  resolveRunnerRoot(dirname(parent));
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function requiredString(value) {
  return typeof value === "string" ? value : "";
}

/**
 * Missing, empty, and the literal string false are the default-off flag.
 * Only the literal string true opts in. Every other value refuses.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function parseEphemeralRehearsalFlag(value) {
  if (value == null || value === "" || value === "false") return false;
  if (value === "true") return true;
  throw new Error("strict context refused: ephemeral mode");
}

/**
 * @param {Record<string, unknown> | null | undefined} context
 * @param {string} expectedJob
 */
function assertStrictContext(context, expectedJob) {
  if (context == null || typeof context !== "object" || Array.isArray(context)) {
    throw new Error("strict context refused: ephemeral mode");
  }
  const row = /** @type {Record<string, unknown>} */ (context);
  if (parseEphemeralRehearsalFlag(row.ephemeralMode) !== true) {
    throw new Error("strict context refused: ephemeral mode");
  }
  if (requiredString(row.eventName) !== POLICY.eventName) {
    throw new Error("strict context refused: event");
  }
  const repository = requiredString(row.repository);
  if (repository.toLowerCase() !== POLICY.repository.toLowerCase()) {
    throw new Error("strict context refused: repository");
  }
  const workflowRef = requiredString(row.workflowRef);
  if (workflowRef.toLowerCase() !== workflowRefFor().toLowerCase()) {
    throw new Error("strict context refused: workflow ref");
  }
  if (requiredString(row.ref) !== POLICY.ref) {
    throw new Error("strict context refused: ref");
  }
  const sha = requiredString(row.sha);
  if (!SHA_RE.test(sha)) {
    throw new Error("strict context refused: sha");
  }
  if (requiredString(row.job) !== expectedJob) {
    throw new Error("strict context refused: job");
  }
  const runId = requiredString(row.runId);
  if (!RUN_ID_RE.test(runId)) {
    throw new Error("strict context refused: run id");
  }
  const runAttempt = requiredString(row.runAttempt);
  if (!ATTEMPT_RE.test(runAttempt)) {
    throw new Error("strict context refused: run attempt");
  }
  const install = requiredString(row.install);
  if (!INSTALL_NAME_RE.test(install)) {
    throw new Error("strict context refused: install");
  }
  if (row.rehearsalTarget !== "") {
    throw new Error("strict context refused: rehearsal target");
  }
  if (row.databaseUrl != null && row.databaseUrl !== "") {
    throw new Error("strict context refused: database url");
  }
  if (row.role != null && row.role !== "" && row.role !== POLICY.role) {
    throw new Error("strict context refused: role");
  }
  const checkoutHead = readCheckoutHead(row.checkoutDir);
  if (checkoutHead !== sha) {
    throw new Error("strict context refused: checkout head");
  }
  return Object.freeze({
    eventName: POLICY.eventName,
    repository: POLICY.repository,
    workflowRef: workflowRefFor(),
    ref: POLICY.ref,
    sha,
    job: expectedJob,
    runId,
    runAttempt,
    install,
    role: POLICY.role,
    checkoutHead,
    checkoutDir: /** @type {string} */ (row.checkoutDir),
    childName: ownedChildName(runId, runAttempt),
  });
}

/**
 * Producer-job context. Fails closed before any provider call. Ignores
 * any caller-supplied verified/attested/skip flag.
 *
 * @param {Record<string, unknown> | null | undefined} context
 */
/**
 * Child creation and the child URI both name a project from this file.
 * HEAD is the sealed copy. A dirty worktree must fail before create,
 * not after a child exists in the other project.
 *
 * @param {string} checkoutDir
 */
function assertWorktreeInstallMapMatchesHead(checkoutDir) {
  let head = "";
  try {
    head = execFileSync("git", ["show", "HEAD:config/install-database-map.json"], {
      cwd: checkoutDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
  } catch {
    throw new Error("trusted install map is unreadable");
  }
  let worktree = "";
  try {
    worktree = readFileSync(join(checkoutDir, "config", "install-database-map.json"), "utf8");
  } catch {
    throw new Error("strict context refused: install map");
  }
  if (worktree !== head) {
    throw new Error("strict context refused: install map");
  }
}

export function assertStrictProducerContext(context) {
  const identity = assertStrictContext(context, POLICY.producerJob);
  assertWorktreeInstallMapMatchesHead(identity.checkoutDir);
  return identity;
}

/**
 * Outer cleanup job. Same immutable git and repository gates as prepare.
 * Admissions themselves still record the producer job.
 *
 * @param {Record<string, unknown> | null | undefined} context
 */
export function assertStrictCleanupContext(context) {
  return assertStrictContext(context, POLICY.cleanupJob);
}

/**
 * @param {unknown} branch
 */
function readInventoryBranch(branch) {
  if (branch == null || typeof branch !== "object" || Array.isArray(branch)) {
    throw new Error("inventory branch is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (branch);
  if (typeof row.id !== "string" || !BRANCH_ID_RE.test(row.id)) {
    throw new Error("inventory branch is malformed");
  }
  if (row.project_id !== T().projectId || !PROJECT_ID_RE.test(T().projectId)) {
    throw new Error("inventory branch project does not match the selected project");
  }
  if (typeof row.name !== "string" || !BRANCH_NAME_RE.test(row.name)) {
    throw new Error("inventory branch is malformed");
  }
  if (
    row.name.includes("..") ||
    row.name.includes("//") ||
    row.name.includes("\\") ||
    row.name.includes("@") ||
    CONTROL_RE.test(row.name) ||
    hasSecretShape(row.name)
  ) {
    throw new Error("inventory branch is malformed");
  }
  if (Object.hasOwn(row, "default") && typeof row.default !== "boolean") {
    throw new Error("inventory branch is malformed");
  }
  if (Object.hasOwn(row, "protected") && typeof row.protected !== "boolean") {
    throw new Error("inventory branch is malformed");
  }
  return Object.freeze({
    id: row.id,
    projectId: T().projectId,
    name: row.name,
    defaultFlag: Object.hasOwn(row, "default") ? /** @type {boolean} */ (row.default) : null,
    protectedFlag: Object.hasOwn(row, "protected") ? /** @type {boolean} */ (row.protected) : null,
  });
}

/**
 * @param {unknown} body
 * @returns {{ branches: ReadonlyArray<ReturnType<typeof readInventoryBranch>>, next: string | null }}
 */
function readBranchPage(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("branch list page is malformed");
  }
  const page = /** @type {Record<string, unknown>} */ (body);
  if (!Array.isArray(page.branches)) {
    throw new Error("branch list page is malformed");
  }
  /** @type {string | null} */
  let next = null;
  if (Object.hasOwn(page, "pagination") && page.pagination != null) {
    if (typeof page.pagination !== "object" || Array.isArray(page.pagination)) {
      throw new Error("branch list page is malformed");
    }
    const cursor = /** @type {{ next?: unknown }} */ (page.pagination).next;
    if (cursor == null || cursor === "") {
      next = null;
    } else if (typeof cursor !== "string" || CONTROL_RE.test(cursor)) {
      throw new Error("branch list page is malformed");
    } else {
      next = cursor;
    }
  }
  return {
    branches: page.branches.map((branch) => readInventoryBranch(branch)),
    next,
  };
}

/**
 * @param {unknown} host
 * @param {string} endpointId
 */
function isEndpointHost(host, endpointId) {
  if (typeof host !== "string" || host.length > 253 || CONTROL_RE.test(host)) return false;
  if (!ENDPOINT_HOST_RE.test(host) || host.includes("..")) return false;
  return host.startsWith(`${endpointId}.`) || host.startsWith(`${endpointId}-pooler.`);
}

/**
 * @param {unknown} endpoint
 * @param {string} branchId
 */
function readInventoryEndpoint(endpoint, branchId) {
  if (endpoint == null || typeof endpoint !== "object" || Array.isArray(endpoint)) {
    throw new Error("endpoint list is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (endpoint);
  if (typeof row.id !== "string" || !ENDPOINT_ID_RE.test(row.id)) {
    throw new Error("endpoint list is malformed");
  }
  if (row.project_id !== T().projectId) {
    throw new Error("endpoint project binding refused");
  }
  if (row.branch_id !== branchId) {
    throw new Error("endpoint branch binding refused");
  }
  if (row.type !== "read_write" && row.type !== "read_only") {
    throw new Error("endpoint list is malformed");
  }
  if (!isEndpointHost(row.host, row.id) || hasSecretShape(String(row.host))) {
    throw new Error("endpoint list is malformed");
  }
  return Object.freeze({
    id: row.id,
    host: String(row.host),
    projectId: T().projectId,
    branchId,
    type: row.type,
  });
}

/**
 * `listEndpoints` has no cursor argument. A non-empty `pagination.next`
 * means this page is not the full list, so the inventory refuses it.
 *
 * @param {unknown} body
 * @param {string} branchId
 */
function readEndpointPage(body, branchId) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("endpoint list is malformed");
  }
  const page = /** @type {Record<string, unknown>} */ (body);
  if (Object.hasOwn(page, "pagination") && page.pagination != null) {
    if (typeof page.pagination !== "object" || Array.isArray(page.pagination)) {
      throw new Error("endpoint list is malformed");
    }
    const next = /** @type {{ next?: unknown }} */ (page.pagination).next;
    if (next != null && typeof next !== "string") {
      throw new Error("endpoint list is malformed");
    }
    if (typeof next === "string" && next !== "") {
      throw new Error("endpoint list pagination is partial");
    }
  }
  if (!Array.isArray(page.endpoints)) {
    throw new Error("endpoint list is malformed");
  }
  return page.endpoints.map((endpoint) => readInventoryEndpoint(endpoint, branchId));
}

/**
 * Read every active branch page, then every branch's endpoints.
 * The client object passed onward exposes only the two read methods.
 *
 * @param {{
 *   listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *   listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 * }} client
 * @param {readonly string[]} [extraEndpointBranchIds]
 */
export async function inventorySelectedProject(client, extraEndpointBranchIds = []) {
  if (client == null || typeof client.listBranches !== "function" || typeof client.listEndpoints !== "function") {
    throw new Error("inventory client is missing read methods");
  }
  const listBranches = client.listBranches.bind(client);
  const listEndpoints = client.listEndpoints.bind(client);

  /** @type {Array<ReturnType<typeof readInventoryBranch>>} */
  const branches = [];
  const seenBranchIds = new Set();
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
    } catch (err) {
      rethrowSafeClient(err, "branch list page failed");
    }
    if (response == null || response.status !== 200) {
      throw new Error("branch list page status refused");
    }
    const page = readBranchPage(response.body);
    for (const branch of page.branches) {
      if (seenBranchIds.has(branch.id)) {
        throw new Error("duplicate branch id");
      }
      seenBranchIds.add(branch.id);
      branches.push(branch);
    }
    pages += 1;
    if (page.next == null) {
      break;
    }
    if (seenCursors.has(page.next)) {
      throw new Error("pagination cursor repeated");
    }
    seenCursors.add(page.next);
    cursor = page.next;
  }

  /** @type {Array<ReturnType<typeof readInventoryEndpoint>>} */
  const endpoints = [];
  const seenEndpointIds = new Set();
  for (const branch of branches) {
    /** @type {{ status?: number, body?: unknown }} */
    let response;
    try {
      response = await listEndpoints(branch.id);
    } catch (err) {
      rethrowSafeClient(err, "endpoint list failed");
    }
    if (response == null || response.status !== 200) {
      throw new Error("endpoint list status refused");
    }
    const rows = readEndpointPage(response.body, branch.id);
    for (const endpoint of rows) {
      if (seenEndpointIds.has(endpoint.id)) {
        throw new Error("duplicate endpoint id");
      }
      seenEndpointIds.add(endpoint.id);
      endpoints.push(endpoint);
    }
  }

  // A deleted branch is absent from the branch list, so the loop above
  // never asks for its endpoints. Absence proof still has to see an
  // endpoint that outlived that branch. 404 means the branch has none.
  const extras = Array.isArray(extraEndpointBranchIds) ? extraEndpointBranchIds : [];
  for (const branchId of extras) {
    if (typeof branchId !== "string" || !BRANCH_ID_RE.test(branchId) || seenBranchIds.has(branchId)) {
      continue;
    }
    /** @type {{ status?: number, body?: unknown }} */
    let response;
    try {
      response = await listEndpoints(branchId);
    } catch (err) {
      rethrowSafeClient(err, "endpoint list failed");
    }
    if (response == null || (response.status !== 200 && response.status !== 404)) {
      throw new Error("endpoint list status refused");
    }
    if (response.status === 404) continue;
    const rows = readEndpointPage(response.body, branchId);
    for (const endpoint of rows) {
      if (seenEndpointIds.has(endpoint.id)) {
        throw new Error("duplicate endpoint id");
      }
      seenEndpointIds.add(endpoint.id);
      endpoints.push(endpoint);
    }
  }

  return Object.freeze({
    branches: Object.freeze(branches),
    endpoints: Object.freeze(endpoints),
  });
}

/**
 * @param {ReadonlyArray<{ id: string, name: string, defaultFlag: boolean | null, protectedFlag: boolean | null }>} branches
 */
function selectParent(branches) {
  const parents = branches.filter((branch) => branch.name === T().parentBranchName);
  if (parents.length === 0) {
    throw new Error("parent branch is missing");
  }
  if (parents.length > 1) {
    throw new Error("parent branch is ambiguous");
  }
  const parent = parents[0];
  if (typeof parent.defaultFlag !== "boolean" || typeof parent.protectedFlag !== "boolean") {
    throw new Error("parent branch flags are missing");
  }
  return parent;
}

/**
 * @param {ReadonlyArray<{ id: string, host: string, branchId: string, projectId: string, type: string }>} endpoints
 * @param {string} parentId
 */
function selectProductionEndpoint(endpoints, parentId) {
  const matches = endpoints.filter((endpoint) => endpoint.id === T().productionEndpointFingerprint);
  if (matches.length === 0) {
    throw new Error("production endpoint is missing");
  }
  if (matches.length > 1) {
    throw new Error("production endpoint is ambiguous");
  }
  const endpoint = matches[0];
  if (
    endpoint.branchId !== parentId ||
    endpoint.projectId !== T().projectId ||
    endpoint.type !== "read_write" ||
    !endpoint.host.startsWith(`${T().productionEndpointFingerprint}.`)
  ) {
    throw new Error("production endpoint binding refused");
  }
  return endpoint;
}

/**
 * @param {ReturnType<typeof assertStrictProducerContext>} identity
 * @param {Awaited<ReturnType<typeof inventorySelectedProject>>} inventory
 */
function buildAdmission(identity, inventory) {
  const prefix = ownedRunPrefix(identity.runId);
  if (inventory.branches.some((branch) => branch.name.startsWith(prefix))) {
    throw new Error("owned child is already present");
  }
  const parent = selectParent(inventory.branches);
  const productionEndpoint = selectProductionEndpoint(inventory.endpoints, parent.id);
  const admission = {
    kind: "production-rehearsal-admission",
    phase: "PREPARE_READ",
    install: T().install,
    projectId: T().projectId,
    parent: {
      id: parent.id,
      name: T().parentBranchName,
      default: parent.defaultFlag,
      protected: parent.protectedFlag,
    },
    productionEndpoint: {
      id: productionEndpoint.id,
      host: productionEndpoint.host,
      branchId: productionEndpoint.branchId,
      projectId: productionEndpoint.projectId,
      type: productionEndpoint.type,
    },
    database: POLICY.database,
    role: POLICY.role,
    childName: identity.childName,
    expiryHours: POLICY.expiryHours,
    identity: {
      repository: identity.repository,
      eventName: identity.eventName,
      workflowRef: identity.workflowRef,
      ref: identity.ref,
      sha: identity.sha,
      job: identity.job,
      runId: identity.runId,
      runAttempt: identity.runAttempt,
      checkoutHead: identity.checkoutHead,
    },
    artifact: {
      name: `production-rehearsal-admission-${identity.runId}-${identity.runAttempt}`,
      fileName: `admission-${identity.runAttempt}.json`,
    },
    prior: {
      branchIds: inventory.branches.map((branch) => branch.id).sort(),
      endpointIds: inventory.endpoints.map((endpoint) => endpoint.id).sort(),
    },
  };
  return admission;
}

/**
 * @param {string} json
 */
function assertAdmissionBytes(json) {
  if (hasSecretShape(json)) {
    throw new Error("admission contains a secret-shaped value");
  }
}

/**
 * @param {unknown} admissionPath
 * @param {string} json
 */
function writeAdmissionFile(admissionPath, json) {
  if (typeof admissionPath !== "string" || admissionPath === "" || !isAbsolute(admissionPath)) {
    throw new Error("admission path is missing");
  }
  if (CONTROL_RE.test(admissionPath) || admissionPath.split("/").includes("..")) {
    throw new Error("admission path is missing");
  }
  mkdirSync(dirname(admissionPath), { recursive: true });
  writeFileSync(admissionPath, json, { encoding: "utf8", flag: "wx" });
}

/**
 * Strict context, read-only inventory, parent and production-endpoint
 * binding, own-name absence, and a hashed admission. No POST or DELETE.
 *
 * @param {{
 *   context?: Record<string, unknown>,
 *   client?: {
 *     listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *     listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   },
 *   admissionPath?: string,
 * }} input
 */
export async function prepareAdmission(input) {
  const identity = assertStrictProducerContext(input?.context);
  readTrustedInstallMap(identity.checkoutDir, identity.install);
  if (input?.admissionPath != null) {
    assertAdmissionFileAbi(input.admissionPath, identity.runAttempt);
  }
  const inventory = await inventorySelectedProject(input?.client ?? {});
  const admission = buildAdmission(identity, inventory);
  const json = `${JSON.stringify(admission)}\n`;
  assertAdmissionBytes(json);
  const sha256 = createHash("sha256").update(json).digest("hex");
  if (input?.admissionPath != null) {
    writeAdmissionFile(input.admissionPath, json);
  }
  return Object.freeze({
    phase: "PREPARE_READ",
    admission,
    sha256,
    artifactName: admission.artifact.name,
    fileName: admission.artifact.fileName,
  });
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {string} checkoutDir
 */
export function contextFromProcessEnv(env, checkoutDir) {
  const role = env.PRODUCTION_MIGRATE_ROLE;
  return {
    ephemeralMode: env.PRODUCTION_MIGRATE_EPHEMERAL_REHEARSAL,
    eventName: env.GITHUB_EVENT_NAME,
    repository: env.GITHUB_REPOSITORY,
    workflowRef: env.GITHUB_WORKFLOW_REF,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
    job: env.GITHUB_JOB,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    install: env.PRODUCTION_MIGRATE_INSTALL,
    rehearsalTarget: env.PRODUCTION_MIGRATE_REHEARSAL_TARGET ?? "",
    databaseUrl: env.DATABASE_URL ?? "",
    role: role == null || role === "" ? undefined : role,
    checkoutDir,
  };
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {string} sha256
 */
function publishAdmissionSha(env, sha256) {
  const dest = env.GITHUB_OUTPUT;
  if (dest == null || dest === "") return;
  if (typeof dest !== "string" || !isAbsolute(dest) || CONTROL_RE.test(dest) || dest.split("/").includes("..")) {
    throw new Error("admission path is missing");
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("admission contains a secret-shaped value");
  }
  appendFileSync(dest, `admission_sha256=${sha256}\n`, { encoding: "utf8" });
}

/**
 * @param {unknown} now
 */
function readNow(now) {
  const value = typeof now === "function" ? now() : now == null ? Date.now() : now;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("clock is malformed");
  }
  return value;
}

/**
 * @param {number} nowMs
 */
export function childExpiryTimestamp(nowMs) {
  return new Date(readNow(nowMs) + CHILD_EXPIRY_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * @param {unknown} artifactId
 */
function assertArtifactId(artifactId) {
  if (typeof artifactId !== "string" || !ARTIFACT_ID_RE.test(artifactId)) {
    throw new Error("admission artifact id is missing");
  }
  return artifactId;
}

/**
 * @param {unknown} bytes
 * @returns {string}
 */
function admissionText(bytes) {
  if (typeof bytes === "string") return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes).toString("utf8");
  throw new Error("admission bytes are missing");
}

/**
 * @param {unknown} body
 * @param {string} label
 */
function readBranchEnvelope(body, label) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(`${label} response is malformed`);
  }
  const branch = /** @type {{ branch?: unknown }} */ (body).branch;
  if (branch == null || typeof branch !== "object" || Array.isArray(branch)) {
    throw new Error(`${label} response is malformed`);
  }
  const row = /** @type {Record<string, unknown>} */ (branch);
  if (typeof row.id !== "string" || !BRANCH_ID_RE.test(row.id)) {
    throw new Error(`${label} response is malformed`);
  }
  if (row.project_id !== T().projectId) {
    throw new Error(`${label} project binding refused`);
  }
  if (typeof row.name !== "string" || !BRANCH_NAME_RE.test(row.name) || row.name.includes("..")) {
    throw new Error(`${label} response is malformed`);
  }
  if (typeof row.parent_id !== "string" || !BRANCH_ID_RE.test(row.parent_id)) {
    throw new Error(`${label} response is malformed`);
  }
  if (typeof row.default !== "boolean" || typeof row.protected !== "boolean") {
    throw new Error(`${label} response is malformed`);
  }
  return Object.freeze({
    id: row.id,
    projectId: T().projectId,
    name: row.name,
    parentId: row.parent_id,
    defaultFlag: row.default,
    protectedFlag: row.protected,
  });
}

/**
 * @param {string} text
 * @param {string} sha256
 * @param {ReturnType<typeof assertStrictProducerContext>} identity
 * @param {{ allowEarlierAttempt: boolean }} mode
 */
function parseAdmissionBytes(text, sha256, identity, mode) {
  if (!text.endsWith("\n") || hasSecretShape(text)) {
    throw new Error("admission bytes are missing");
  }
  if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
    throw new Error("admission hash mismatch");
  }
  const actual = createHash("sha256").update(text).digest("hex");
  if (actual !== sha256) {
    throw new Error("admission hash mismatch");
  }
  /** @type {Record<string, unknown>} */
  let admission;
  try {
    admission = JSON.parse(text);
  } catch {
    throw new Error("admission bytes are missing");
  }
  if (`${JSON.stringify(admission)}\n` !== text) {
    throw new Error("admission bytes are missing");
  }
  if (admission.kind !== "production-rehearsal-admission" || admission.phase !== "PREPARE_READ") {
    throw new Error("admission bytes are missing");
  }
  if (
    admission.install !== T().install ||
    admission.projectId !== T().projectId ||
    admission.database !== POLICY.database ||
    admission.role !== POLICY.role ||
    admission.expiryHours !== POLICY.expiryHours
  ) {
    throw new Error("admission bytes are missing");
  }
  const row = /** @type {{ repository?: unknown, eventName?: unknown, workflowRef?: unknown, ref?: unknown, sha?: unknown, job?: unknown, runId?: unknown, runAttempt?: unknown, checkoutHead?: unknown }} */ (
    admission.identity
  );
  if (
    row == null ||
    row.repository !== identity.repository ||
    row.eventName !== identity.eventName ||
    row.workflowRef !== identity.workflowRef ||
    row.ref !== identity.ref ||
    row.sha !== identity.sha ||
    row.job !== POLICY.producerJob ||
    row.checkoutHead !== identity.checkoutHead ||
    row.runId !== identity.runId
  ) {
    throw new Error("admission provenance refused");
  }
  if (typeof row.runAttempt !== "string" || !ATTEMPT_RE.test(row.runAttempt)) {
    throw new Error("admission provenance refused");
  }
  const attempt = Number(row.runAttempt);
  const current = Number(identity.runAttempt);
  if (mode.allowEarlierAttempt) {
    if (attempt > current) throw new Error("admission provenance refused");
  } else if (row.runAttempt !== identity.runAttempt) {
    throw new Error("admission provenance refused");
  }
  if (admission.childName !== ownedChildName(identity.runId, row.runAttempt)) {
    throw new Error("admission provenance refused");
  }
  const artifact = /** @type {{ name?: unknown, fileName?: unknown }} */ (admission.artifact);
  if (
    artifact?.name !== `production-rehearsal-admission-${identity.runId}-${row.runAttempt}` ||
    artifact?.fileName !== `admission-${row.runAttempt}.json`
  ) {
    throw new Error("admission provenance refused");
  }
  const parent = /** @type {{ id?: unknown, name?: unknown, default?: unknown, protected?: unknown }} */ (
    admission.parent
  );
  if (
    parent == null ||
    typeof parent.id !== "string" ||
    !BRANCH_ID_RE.test(parent.id) ||
    parent.name !== T().parentBranchName ||
    typeof parent.default !== "boolean" ||
    typeof parent.protected !== "boolean"
  ) {
    throw new Error("admission bytes are missing");
  }
  const endpoint = /** @type {{ id?: unknown, host?: unknown, branchId?: unknown, projectId?: unknown, type?: unknown }} */ (
    admission.productionEndpoint
  );
  if (
    endpoint?.id !== T().productionEndpointFingerprint ||
    endpoint.branchId !== parent.id ||
    endpoint.projectId !== T().projectId ||
    endpoint.type !== "read_write" ||
    typeof endpoint.host !== "string" ||
    !endpoint.host.startsWith(`${T().productionEndpointFingerprint}.`)
  ) {
    throw new Error("admission bytes are missing");
  }
  const prior = /** @type {{ branchIds?: unknown, endpointIds?: unknown }} */ (admission.prior);
  if (!Array.isArray(prior?.branchIds) || !Array.isArray(prior?.endpointIds)) {
    throw new Error("admission bytes are missing");
  }
  const branchIds = prior.branchIds.map((id) => {
    if (typeof id !== "string" || !BRANCH_ID_RE.test(id)) throw new Error("admission bytes are missing");
    return id;
  });
  const endpointIds = prior.endpointIds.map((id) => {
    if (typeof id !== "string" || !ENDPOINT_ID_RE.test(id)) throw new Error("admission bytes are missing");
    return id;
  });
  if (branchIds.join(",") !== [...branchIds].sort().join(",") || new Set(branchIds).size !== branchIds.length) {
    throw new Error("admission bytes are missing");
  }
  if (endpointIds.join(",") !== [...endpointIds].sort().join(",") || new Set(endpointIds).size !== endpointIds.length) {
    throw new Error("admission bytes are missing");
  }
  return Object.freeze({
    attempt: row.runAttempt,
    childName: /** @type {string} */ (admission.childName),
    parent: Object.freeze({
      id: parent.id,
      name: parent.name,
      defaultFlag: parent.default,
      protectedFlag: parent.protected,
    }),
    productionEndpoint: Object.freeze({
      id: endpoint.id,
      host: endpoint.host,
      branchId: endpoint.branchId,
      projectId: endpoint.projectId,
      type: endpoint.type,
    }),
    priorBranchIds: Object.freeze(branchIds),
    priorEndpointIds: Object.freeze(endpointIds),
  });
}

/**
 * @param {Awaited<ReturnType<typeof inventorySelectedProject>>} inventory
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 */
function assertInventorySealed(inventory, admission) {
  const branchIds = inventory.branches.map((branch) => branch.id).sort();
  const endpointIds = inventory.endpoints.map((endpoint) => endpoint.id).sort();
  if (branchIds.join(",") !== admission.priorBranchIds.join(",")) {
    throw new Error("prior branch inventory seal refused");
  }
  if (endpointIds.join(",") !== admission.priorEndpointIds.join(",")) {
    throw new Error("prior endpoint inventory seal refused");
  }
  const ownedPrefix = `${admission.childName.slice(0, admission.childName.lastIndexOf("/"))}/`;
  if (inventory.branches.some((branch) => branch.name.startsWith(ownedPrefix))) {
    throw new Error("owned child is already present");
  }
  const parent = selectParent(inventory.branches);
  if (
    parent.id !== admission.parent.id ||
    parent.defaultFlag !== admission.parent.defaultFlag ||
    parent.protectedFlag !== admission.parent.protectedFlag
  ) {
    throw new Error("fresh parent attestation refused");
  }
  const production = selectProductionEndpoint(inventory.endpoints, parent.id);
  if (
    production.id !== admission.productionEndpoint.id ||
    production.host !== admission.productionEndpoint.host ||
    production.branchId !== admission.productionEndpoint.branchId
  ) {
    throw new Error("fresh parent attestation refused");
  }
  return parent;
}

/**
 * @param {{ status?: number, body?: unknown }} response
 * @param {string} branchId
 */
function readFreshChildEndpoint(response, branchId) {
  if (response == null || response.status !== 200) {
    throw new Error("child endpoint status refused");
  }
  const rows = readEndpointPage(response.body, branchId);
  const readWrite = rows.filter((endpoint) => endpoint.type === "read_write");
  if (readWrite.length !== 1) {
    throw new Error("child read_write endpoint is missing");
  }
  const endpoint = readWrite[0];
  if (
    endpoint.branchId !== branchId ||
    endpoint.projectId !== T().projectId ||
    !endpoint.host.startsWith(`${endpoint.id}.`) ||
    endpoint.host.includes("-pooler.") ||
    endpoint.id === T().productionEndpointFingerprint ||
    endpoint.host.includes(T().productionEndpointFingerprint)
  ) {
    throw new Error("child endpoint binding refused");
  }
  return endpoint;
}

/**
 * @param {{
 *   id: string,
 *   projectId: string,
 *   name: string,
 *   parentId: string,
 *   defaultFlag: boolean,
 *   protectedFlag: boolean,
 * }} created
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 * @param {ReadonlyArray<string>} priorBranchIds
 */
function assertFreshChild(created, admission, priorBranchIds) {
  if (created.id === admission.parent.id || priorBranchIds.includes(created.id)) {
    throw new Error("child id was already in the pre-create inventory");
  }
  if (created.name !== admission.childName || created.parentId !== admission.parent.id) {
    throw new Error("child binding refused");
  }
  if (created.projectId !== T().projectId) {
    throw new Error("child binding refused");
  }
  if (created.defaultFlag !== false) {
    throw new Error("child default must be false");
  }
  if (created.protectedFlag !== false) {
    throw new Error("child protected must be false");
  }
}

/**
 * @param {{
 *   context?: Record<string, unknown>,
 *   client?: {
 *     listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *     listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     createBranch?: (spec: { projectId: string, name: string, parentId: string, expiresAt: string }) => Promise<{ status?: number, body?: unknown }>,
 *     getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   },
 *   admissionBytes?: unknown,
 *   admissionSha256?: string,
 *   artifactId?: unknown,
 *   now?: number | (() => number),
 * }} input
 */
/**
 * Extra inventories after a lost create, or after an unknown-id name is
 * missing. A bounded recheck cannot prove a create will never commit
 * after the last read. It only narrows that window. No sleep: the reads
 * are back to back.
 */
const ABSENCE_INVENTORY_RECHECKS = 2;

/**
 * @param {string} message
 * @param {string | null} childId
 */
function attestationRefusal(message, childId) {
  const error = new Error(message);
  if (typeof childId === "string" && BRANCH_ID_RE.test(childId)) {
    /** @type {Error & { childId?: string }} */ (error).childId = childId;
  }
  return error;
}

/**
 * @param {unknown} err
 */
function childIdFromRefusal(err) {
  if (err == null || typeof err !== "object") return null;
  const childId = /** @type {{ childId?: unknown }} */ (err).childId;
  return typeof childId === "string" && BRANCH_ID_RE.test(childId) ? childId : null;
}

/**
 * Readback state only. The create envelope stays free of this field:
 * Neon reports init there, and that response is not an attestation.
 *
 * @param {unknown} body
 */
function branchCurrentState(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) return null;
  const branch = /** @type {{ branch?: unknown }} */ (body).branch;
  if (branch == null || typeof branch !== "object" || Array.isArray(branch)) return null;
  const state = /** @type {{ current_state?: unknown }} */ (branch).current_state;
  return typeof state === "string" ? state : null;
}

/**
 * The receipt stores the provider timestamp. The requested value is only
 * the create input. Missing or different provider expiry is a refusal,
 * and the child id stays on the error for cleanup.
 *
 * @param {unknown} body
 * @param {string} requested
 * @param {string} childId
 * @param {string} label
 */
function providerExpiry(body, requested, childId, label) {
  const branch = body != null && typeof body === "object" && !Array.isArray(body)
    ? /** @type {{ branch?: unknown }} */ (body).branch
    : null;
  const reported = branch != null && typeof branch === "object" && !Array.isArray(branch)
    ? /** @type {{ expires_at?: unknown }} */ (branch).expires_at
    : undefined;
  if (typeof reported !== "string" || reported !== requested) {
    throw attestationRefusal(`${label} expiry does not match the request`, childId);
  }
  return reported;
}

/**
 * Both child readbacks. Prefer the client's ready poll when it has one.
 * A 200 that is still init is not attested.
 *
 * @param {{
 *   getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   getBranchReady?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 * }} client
 * @param {string} branchId
 */
async function readReadyBranch(client, branchId) {
  const read = typeof client.getBranchReady === "function" ? client.getBranchReady : client.getBranch;
  if (typeof read !== "function") {
    throw new Error("create client is missing child methods");
  }
  const response = await read.call(client, branchId);
  if (response == null || response.status !== 200) {
    throw new Error("child readback status refused");
  }
  if (branchCurrentState(response.body) !== "ready") {
    throw attestationRefusal("child readback is not ready", branchId);
  }
  return response;
}

export async function createAttestedChild(input) {
  const identity = assertStrictProducerContext(input?.context);
  const sealed = readTrustedInstallMap(identity.checkoutDir, identity.install);
  const artifactId = assertArtifactId(input?.artifactId);
  const text = admissionText(input?.admissionBytes);
  const admission = parseAdmissionBytes(text, input?.admissionSha256 ?? "", identity, {
    allowEarlierAttempt: false,
  });
  const client = input?.client ?? {};
  if (typeof client.createBranch !== "function" || typeof client.getBranch !== "function") {
    throw new Error("create client is missing child methods");
  }
  const pre = await inventorySelectedProject(client);
  const parent = assertInventorySealed(pre, admission);
  const expiresAt = childExpiryTimestamp(input?.now ?? Date.now());
  const spec = {
    projectId: sealed.projectId,
    name: admission.childName,
    parentId: parent.id,
    expiresAt,
  };
  /** @type {{ status?: number, body?: unknown } | null} */
  let createdResponse = null;
  /** @type {string | null} */
  let reconciledId = null;
  try {
    createdResponse = await client.createBranch(spec);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (SAFE_CLIENT_MESSAGES.has(message) && message !== "API request failed") {
      throw new Error(message);
    }
    let reconciled = await inventorySelectedProject(client);
    let found = reconciled.branches.filter((branch) => branch.name === admission.childName);
    for (let extra = 0; extra < ABSENCE_INVENTORY_RECHECKS && found.length === 0; extra += 1) {
      reconciled = await inventorySelectedProject(client);
      found = reconciled.branches.filter((branch) => branch.name === admission.childName);
    }
    if (found.length === 0) {
      throw new Error("create response lost and child is absent");
    }
    if (found.length !== 1) {
      throw new Error("create response lost and child is ambiguous");
    }
    reconciledId = found[0].id;
  }
  /** @type {string | null} */
  let providerExpiresAt = null;
  if (reconciledId == null) {
    if (createdResponse == null || (createdResponse.status !== 201 && createdResponse.status !== 200)) {
      throw new Error("create response status refused");
    }
    const created = readBranchEnvelope(createdResponse.body, "create");
    assertFreshChild(created, admission, admission.priorBranchIds);
    const createdExpiry = providerExpiry(createdResponse.body, expiresAt, created.id, "create");
    const fetchedResponse = await readReadyBranch(client, created.id);
    const fetched = readBranchEnvelope(fetchedResponse.body, "readback");
    for (const field of ["id", "projectId", "name", "parentId", "defaultFlag", "protectedFlag"]) {
      if (created[field] !== fetched[field]) {
        throw new Error(`create and fresh GET disagree on ${field}`);
      }
    }
    providerExpiresAt = providerExpiry(fetchedResponse.body, expiresAt, created.id, "readback");
    if (createdExpiry !== providerExpiresAt) {
      throw attestationRefusal("create and fresh GET disagree on expiresAt", created.id);
    }
    reconciledId = created.id;
  } else {
    const fetchedResponse = await readReadyBranch(client, reconciledId);
    const fetched = readBranchEnvelope(fetchedResponse.body, "readback");
    assertFreshChild(fetched, admission, admission.priorBranchIds);
    providerExpiresAt = providerExpiry(fetchedResponse.body, expiresAt, reconciledId, "readback");
  }
  if (typeof client.listEndpoints !== "function") {
    throw new Error("create client is missing child methods");
  }
  let endpointResponse;
  try {
    endpointResponse = await client.listEndpoints(reconciledId);
  } catch (err) {
    rethrowSafeClient(err, "child endpoint list failed");
  }
  const endpoint = readFreshChildEndpoint(endpointResponse, reconciledId);
  if (admission.priorEndpointIds.includes(endpoint.id) || sealed.fingerprints.some((fingerprint) => endpoint.id === fingerprint || endpoint.host.includes(fingerprint))) {
    throw new Error("child endpoint binding refused");
  }
  return Object.freeze({
    phase: "CHILD_ATTESTED",
    liveProof: false,
    artifactId,
    admissionSha256: input?.admissionSha256,
    expiresAt: providerExpiresAt,
    checkoutDir: identity.checkoutDir,
    sha: identity.sha,
    child: Object.freeze({
      id: reconciledId,
      name: admission.childName,
      projectId: T().projectId,
      parentId: admission.parent.id,
      default: false,
      protected: false,
    }),
    endpoint: Object.freeze({
      id: endpoint.id,
      host: endpoint.host,
      type: "read_write",
      projectId: T().projectId,
      branchId: reconciledId,
    }),
  });
}

/**
 * @param {string} value
 */
function hostKey(value) {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * Split Neon `options=` selectors by kind. The canonical target list
 * flattens endpoint= and project= into one value array, which cannot
 * tell a child endpoint id from the sealed project id.
 *
 * @param {unknown} options
 * @returns {Array<{ kind: "endpoint" | "project", value: string }>}
 */
function readNeonSelectorKinds(options) {
  const text = options == null ? "" : String(options);
  /** @type {Array<{ kind: "endpoint" | "project", value: string }>} */
  const selectors = [];
  for (const match of text.matchAll(/(endpoint|project)=([^\s,]+)/gi)) {
    const kind = match[1].toLowerCase();
    const value = match[2].trim();
    if ((kind !== "endpoint" && kind !== "project") || value === "") {
      throw new Error("child uri binding refused");
    }
    selectors.push({ kind, value });
  }
  return selectors;
}

/**
 * @param {{
 *   context?: Record<string, unknown>,
 *   attestation?: {
 *     phase?: string,
 *     liveProof?: boolean,
 *     child?: { id?: string, name?: string, projectId?: string, parentId?: string, default?: boolean, protected?: boolean },
 *     endpoint?: { id?: string, host?: string, type?: string, projectId?: string, branchId?: string },
 *     checkoutDir?: string,
 *     sha?: string,
 *   },
 *   resolveChildUri?: () => Promise<unknown> | unknown,
 * }} input
 */
export async function bindChildUri(input) {
  const identity = assertStrictProducerContext(input?.context);
  const sealed = readTrustedInstallMap(identity.checkoutDir, identity.install);
  const attestation = input?.attestation;
  const child = attestation?.child;
  const endpoint = attestation?.endpoint;
  if (
    attestation?.phase !== "CHILD_ATTESTED" ||
    child?.projectId !== T().projectId ||
    child.parentId == null ||
    child.default !== false ||
    child.protected !== false ||
    typeof child.id !== "string" ||
    typeof child.name !== "string" ||
    endpoint?.type !== "read_write" ||
    endpoint.projectId !== T().projectId ||
    endpoint.branchId !== child.id ||
    typeof endpoint.id !== "string" ||
    typeof endpoint.host !== "string" ||
    !endpoint.host.startsWith(`${endpoint.id}.`) ||
    endpoint.host.includes("-pooler.")
  ) {
    throw new Error("child uri binding refused");
  }
  if (sealed.fingerprints.some((fingerprint) => endpoint.id === fingerprint || endpoint.host.includes(fingerprint))) {
    throw new Error("child uri binding refused");
  }
  if (typeof input?.resolveChildUri !== "function") {
    throw new Error("child uri resolver is missing");
  }
  let uri = "";
  try {
    const resolved = await input.resolveChildUri();
    if (typeof resolved !== "string" || resolved === "") {
      throw new Error("child uri binding refused");
    }
    uri = resolved;
  } catch (err) {
    if (err instanceof Error && err.message === "child uri binding refused") throw err;
    throw new Error("child uri binding refused");
  }
  const { extractDatabaseConnectionTargets, isProductionDatabaseHost } = await import("./database-env-guard.mjs");
  const { parse: parsePgConnectionString } = await import("pg-connection-string");
  const targets = extractDatabaseConnectionTargets(uri);
  if (targets == null || targets.parseError) {
    throw new Error("child uri binding refused");
  }
  const childHost = hostKey(endpoint.host);
  const authority = hostKey(targets.authorityHost ?? "");
  const driver = hostKey(targets.driverHost ?? "");
  if (authority === "" || driver === "" || authority !== childHost || driver !== childHost) {
    throw new Error("child uri binding refused");
  }
  if (String(targets.hostaddr ?? "").trim() !== "") {
    throw new Error("child uri binding refused");
  }
  if (
    isProductionDatabaseHost(uri, {
      productionHostMarker: T().productionEndpointFingerprint,
      requireProvenSafe: false,
    })
  ) {
    throw new Error("child uri binding refused");
  }
  if (!/^postgres(?:ql)?:/i.test(uri.trim())) {
    throw new Error("child uri binding refused");
  }
  let driverConfig;
  try {
    driverConfig = parsePgConnectionString(uri);
  } catch {
    throw new Error("child uri binding refused");
  }
  // pg ConnectionParameters re-parses a connectionString query after the
  // first parse and lets that nested URI replace host, user, and database.
  // The first host can still be the child. Refuse the recursion before apply.
  if (driverConfig.connectionString) {
    throw new Error("child uri binding refused");
  }
  const selectors = readNeonSelectorKinds(driverConfig.options);
  const classifiedValues = selectors.map((selector) => selector.value);
  for (const raw of targets.neonEndpoints) {
    const value = String(raw).trim();
    if (!classifiedValues.includes(value)) {
      throw new Error("child uri binding refused");
    }
  }
  for (const selector of selectors) {
    const expected = selector.kind === "endpoint" ? endpoint.id : T().projectId;
    if (selector.value !== expected) {
      throw new Error("child uri binding refused");
    }
  }
  // Effective user and database follow pg-connection-string, the parser
  // the driver and the existing initializer use. Query user= wins.
  // Query database= does not: the URL path overwrites it.
  const role = driverConfig.user == null ? "" : String(driverConfig.user);
  const database = driverConfig.database == null ? "" : String(driverConfig.database);
  if (role !== POLICY.role || database !== POLICY.database) {
    throw new Error("child uri binding refused");
  }
  return Object.freeze({
    phase: "URI_BOUND",
    liveProof: false,
    databaseUrl: uri,
    database: POLICY.database,
    role: POLICY.role,
    authorityHost: targets.authorityHost,
    driverHost: targets.driverHost,
    hostaddr: "",
    endpointId: endpoint.id,
    projectId: T().projectId,
    childId: child.id,
  });
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} value
 */
function writeJsonExclusive(path, value, owned) {
  const json = `${JSON.stringify(value)}\n`;
  if (hasSecretShape(json)) {
    throw new Error("receipt contains a secret-shaped value");
  }
  if (typeof path !== "string" || !isAbsolute(path) || path.split("/").includes("..") || CONTROL_RE.test(path)) {
    throw new Error("receipt path is missing");
  }
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "wx");
  // The exclusive open created this file. Record it before the write so a
  // full disk still rolls the partial back. Callers omit `owned` for
  // receipts, which are not staging inputs.
  if (Array.isArray(owned)) owned.push(path);
  /** @type {unknown} */
  let writeError = null;
  try {
    const bytes = Buffer.from(json, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      const wrote = writeSync(fd, bytes, offset, bytes.length - offset, null);
      if (wrote <= 0) {
        const stalled = new Error("artifact staging failed");
        stalled.code = "EIO";
        throw stalled;
      }
      offset += wrote;
    }
  } catch (err) {
    writeError = err;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // The write error is the one the caller handles.
    }
  }
  if (writeError) throw writeError;
  return path;
}

/**
 * @param {unknown} err
 */
function failureState(err) {
  const state = err instanceof Error ? /** @type {{ cleanupState?: unknown }} */ (err).cleanupState : "";
  if (state === "cancelled") return "cancelled";
  return "failure";
}

/**
 * @param {{
 *   getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   deleteBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   awaitBranchAbsence?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *   listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 * }} client
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 * @param {{ childId?: string } | null} createdReceipt
 */
/**
 * Fresh GET of the owned child immediately before a DELETE.
 *
 * @param {{ getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }> }} client
 * @param {string} id
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 */
async function attestCleanupTarget(client, id, admission) {
  if (typeof client.getBranch !== "function") {
    throw new Error("cleanup client is missing delete methods");
  }
  const fetched = await client.getBranch(id);
  if (fetched == null || fetched.status !== 200) {
    throw new Error("cleanup target readback is unresolved");
  }
  const body = readBranchEnvelope(fetched.body, "cleanup");
  if (
    body.id !== id ||
    body.name !== admission.childName ||
    body.parentId !== admission.parent.id ||
    body.defaultFlag !== false ||
    body.protectedFlag !== false
  ) {
    throw new Error("cleanup target attestation refused");
  }
  return body;
}

/**
 * Successful absence is a fresh GET 404 plus id and name inventory
 * absence. A DELETE status is not that proof. `wait` is only the
 * existing bounded absence read after an accepted 200, never a second
 * DELETE.
 *
 * @param {{
 *   getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   awaitBranchAbsence?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *   listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 * }} client
 * @param {string} id
 * @param {string} name
 * @param {boolean} wait
 */
async function requireProvenAbsence(client, id, name, wait) {
  if (typeof client.getBranch !== "function") {
    throw new Error("cleanup client is missing delete methods");
  }
  let readback = await client.getBranch(id);
  if (wait && readback != null && readback.status === 200 && typeof client.awaitBranchAbsence === "function") {
    readback = await client.awaitBranchAbsence(id);
  }
  if (readback == null || readback.status !== 404) {
    throw new Error("cleanup target readback is unresolved");
  }
  const after = await inventorySelectedProject(client, [id]);
  if (after.branches.some((branch) => branch.id === id || branch.name === name)) {
    throw new Error("cleanup inventory still contains the child");
  }
  if (after.endpoints.some((endpoint) => endpoint.branchId === id)) {
    throw new Error("cleanup inventory still contains the child");
  }
  return 404;
}

/**
 * Lost transport is not a permanent client error. Safe permanent
 * messages still surface. The raw error text is not returned.
 *
 * @param {unknown} err
 */
function rethrowPermanentCleanup(err) {
  const message = err instanceof Error ? err.message : "";
  if (SAFE_CLIENT_MESSAGES.has(message) && message !== "API request failed") {
    throw new Error(message);
  }
}

/**
 * Deletes one admitted child, or reports absence when a known child id
 * is proven gone. An unknown id is not absence: a lost create can still
 * commit after the last inventory read. That return is `unresolved` and
 * still carries `deferredBranchIds` and `deferredEndpointIds` for
 * same-run fresh resources this call did not delete. This return never
 * invents a child id or a GET 404.
 *
 * @param {{
 *   getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   deleteBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   awaitBranchAbsence?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *   listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 * }} client
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 * @param {{ childId?: string } | null} createdReceipt
 * @returns {Promise<{
 *   outcome: string,
 *   childId: string | null,
 *   childName?: string,
 *   recordedAt?: string,
 *   deleteStatus: number | null,
 *   readbackStatus: number | null,
 *   deferredBranchIds?: string[],
 *   deferredEndpointIds?: string[],
 * }>}
 */
/**
 * A branch or endpoint that this admission did not already record, and
 * that is not another same-run name under the owned prefix.
 *
 * @param {Awaited<ReturnType<typeof inventorySelectedProject>>} inventory
 * @param {ReturnType<typeof parseAdmissionBytes>} admission
 */
function unownedFreshVisible(inventory, admission) {
  const ownedPrefix = `${admission.childName.slice(0, admission.childName.lastIndexOf("/"))}/`;
  const sameRunFreshIds = new Set(
    inventory.branches
      .filter((branch) => !admission.priorBranchIds.includes(branch.id) && branch.name.startsWith(ownedPrefix))
      .map((branch) => branch.id),
  );
  const freshBranch = inventory.branches.some(
    (branch) => !admission.priorBranchIds.includes(branch.id) && !sameRunFreshIds.has(branch.id),
  );
  const freshEndpoint = inventory.endpoints.some(
    (endpoint) => !admission.priorEndpointIds.includes(endpoint.id) && !sameRunFreshIds.has(endpoint.branchId),
  );
  return freshBranch || freshEndpoint;
}

async function deleteProvenChild(client, admission, createdReceipt) {
  if (typeof client.deleteBranch !== "function" || typeof client.getBranch !== "function") {
    throw new Error("cleanup client is missing delete methods");
  }
  let inventory = await inventorySelectedProject(client);
  let matches = inventory.branches.filter((branch) => branch.name === admission.childName);
  if (matches.length > 1) {
    throw new Error("owned child is ambiguous");
  }
  // Unknown id only. A known id keeps the single 404 readback below.
  // If an unowned fresh branch is already visible, fail before the
  // rechecks. A name that appears on a recheck falls through to delete.
  if (matches.length === 0 && !createdReceipt?.childId) {
    if (unownedFreshVisible(inventory, admission)) {
      throw new Error("owned child remains unresolved");
    }
    for (let extra = 0; extra < ABSENCE_INVENTORY_RECHECKS && matches.length === 0; extra += 1) {
      inventory = await inventorySelectedProject(client);
      matches = inventory.branches.filter((branch) => branch.name === admission.childName);
      if (matches.length > 1) {
        throw new Error("owned child is ambiguous");
      }
      if (matches.length === 0 && unownedFreshVisible(inventory, admission)) {
        throw new Error("owned child remains unresolved");
      }
    }
  }
  if (matches.length === 0) {
    if (createdReceipt?.childId) {
      if (inventory.branches.some((branch) => branch.id === createdReceipt.childId)) {
        throw new Error("cleanup target is not the admitted child");
      }
      if (inventory.endpoints.some((endpoint) => endpoint.branchId === createdReceipt.childId)) {
        throw new Error("cleanup inventory still contains the child");
      }
      const readbackStatus = await requireProvenAbsence(client, createdReceipt.childId, admission.childName, false);
      return Object.freeze({
        outcome: "already-absent",
        childId: createdReceipt.childId,
        deleteStatus: null,
        readbackStatus,
      });
    }
    if (inventory.branches.some((branch) => branch.name === admission.childName)) {
      throw new Error("cleanup target is not the admitted child");
    }
    // The created id is unknown and the admitted name is gone. A fresh id
    // outside this run's own prefix is unresolved: it may be the child
    // renamed off the prefix. Do not DELETE it, GET it, or claim absence.
    // A bounded recheck cannot prove a lost create will never commit, so
    // the receipt outcome is unresolved rather than already-absent. The
    // admitted name and the observation time travel with that outcome.
    // Same-run fresh ids are deferred, not dropped. A later exact-name
    // admission may delete them, and the final inventory must still see
    // every deferred id.
    const ownedPrefix = `${admission.childName.slice(0, admission.childName.lastIndexOf("/"))}/`;
    const sameRunFreshIds = new Set(
      inventory.branches
        .filter((branch) => !admission.priorBranchIds.includes(branch.id) && branch.name.startsWith(ownedPrefix))
        .map((branch) => branch.id),
    );
    const freshBranch = inventory.branches.some(
      (branch) => !admission.priorBranchIds.includes(branch.id) && !sameRunFreshIds.has(branch.id),
    );
    const freshEndpoint = inventory.endpoints.some(
      (endpoint) => !admission.priorEndpointIds.includes(endpoint.id) && !sameRunFreshIds.has(endpoint.branchId),
    );
    if (freshBranch || freshEndpoint) {
      throw new Error("owned child remains unresolved");
    }
    return Object.freeze({
      outcome: "unresolved",
      childId: null,
      childName: admission.childName,
      recordedAt: new Date().toISOString(),
      deleteStatus: null,
      readbackStatus: null,
      deferredBranchIds: [...sameRunFreshIds],
      deferredEndpointIds: inventory.endpoints
        .filter((endpoint) => sameRunFreshIds.has(endpoint.branchId))
        .map((endpoint) => endpoint.id),
    });
  }
  const row = matches[0];
  if (row.id === admission.parent.id || row.name === T().parentBranchName) {
    throw new Error("cleanup refused the parent branch");
  }
  if (admission.priorBranchIds.includes(row.id)) {
    throw new Error("cleanup refused a preexisting branch");
  }
  if (row.defaultFlag !== false) {
    throw new Error("cleanup refused a default branch");
  }
  if (row.protectedFlag !== false) {
    throw new Error("cleanup refused a protected branch");
  }
  if (createdReceipt?.childId && createdReceipt.childId !== row.id) {
    throw new Error("cleanup target does not match the created receipt");
  }
  // One lost-response retry, only after another fresh attestation.
  // A response we actually received, including Neon 204, is not deleted again.
  // 204 is not absence. The GET 404 and full id/name/endpoint inventory
  // below are the proof, and 204 does not start the bounded 200 wait.
  const maxDeleteAttempts = 2;
  /** @type {number | null} */
  let deleteStatus = null;
  for (let attempt = 1; attempt <= maxDeleteAttempts; attempt += 1) {
    await attestCleanupTarget(client, row.id, admission);
    /** @type {{ status?: number, body?: unknown } | null} */
    let response = null;
    let lost = false;
    try {
      response = await client.deleteBranch(row.id);
    } catch (err) {
      rethrowPermanentCleanup(err);
      lost = true;
    }
    if (lost) {
      const afterLoss = await inventorySelectedProject(client);
      const still = afterLoss.branches.some((branch) => branch.id === row.id || branch.name === admission.childName);
      const endpointLeft = afterLoss.endpoints.some((endpoint) => endpoint.branchId === row.id);
      if (!still && !endpointLeft) {
        const readbackStatus = await requireProvenAbsence(client, row.id, admission.childName, false);
        return Object.freeze({
          outcome: "lost-delete-reconciled-absent",
          childId: row.id,
          deleteStatus: null,
          readbackStatus,
        });
      }
      if (attempt >= maxDeleteAttempts) {
        throw new Error("cleanup delete is unresolved");
      }
      continue;
    }
    if (response == null || (response.status !== 200 && response.status !== 204 && response.status !== 404)) {
      throw new Error("cleanup delete is unresolved");
    }
    deleteStatus = response.status;
    break;
  }
  if (deleteStatus !== 200 && deleteStatus !== 204 && deleteStatus !== 404) {
    throw new Error("cleanup delete is unresolved");
  }
  const readbackStatus = await requireProvenAbsence(client, row.id, admission.childName, deleteStatus === 200);
  if (deleteStatus === 404) {
    return Object.freeze({
      outcome: "delete-not-found",
      childId: row.id,
      deleteStatus: 404,
      readbackStatus,
    });
  }
  return Object.freeze({
    outcome: "deleted",
    childId: row.id,
    deleteStatus,
    readbackStatus,
  });
}

/**
 * Admitted and unadmitted owned remnants both fail the cleanup.
 * Ignoring an admitted name here was a false absence. A branch or
 * endpoint id that is still present and was not in the trusted
 * pre-create snapshots stays unresolved after a rename. Deferred ids
 * observed earlier in this cleanup stay tracked even when a later
 * admission snapshot includes them. Each snapshot is one admission's
 * own precreate inventory. A final id must fit every snapshot, so a
 * later prepare cannot mark an earlier unknown id as preexisting.
 *
 * @param {Awaited<ReturnType<typeof inventorySelectedProject>>} inventory
 * @param {string} runId
 * @param {ReadonlyArray<{ childName: string, childId: string | null, endpointId?: string | null }>} tracked
 * @param {{ branchIds: readonly string[], endpointIds: readonly string[] } | ReadonlyArray<{ branchIds: readonly string[], endpointIds: readonly string[] }>} priors
 */
function assertNoOwnedRemnant(inventory, runId, tracked, priors) {
  const prefix = ownedRunPrefix(runId);
  if (inventory.branches.some((branch) => branch.name.startsWith(prefix))) {
    throw new Error("owned child remains unresolved");
  }
  for (const row of tracked) {
    if (inventory.branches.some((branch) => branch.name === row.childName || (row.childId != null && branch.id === row.childId))) {
      throw new Error("owned child remains unresolved");
    }
    if (row.childId != null && inventory.endpoints.some((endpoint) => endpoint.branchId === row.childId)) {
      throw new Error("owned child remains unresolved");
    }
    if (row.endpointId != null && inventory.endpoints.some((endpoint) => endpoint.id === row.endpointId)) {
      throw new Error("owned child remains unresolved");
    }
  }
  const snapshots = Array.isArray(priors) ? priors : [priors];
  if (snapshots.length === 0) {
    throw new Error("owned child remains unresolved");
  }
  for (const snapshot of snapshots) {
    if (snapshot == null || !Array.isArray(snapshot.branchIds) || !Array.isArray(snapshot.endpointIds)) {
      throw new Error("owned child remains unresolved");
    }
    if (inventory.branches.some((branch) => !snapshot.branchIds.includes(branch.id))) {
      throw new Error("owned child remains unresolved");
    }
    if (inventory.endpoints.some((endpoint) => !snapshot.endpointIds.includes(endpoint.id))) {
      throw new Error("owned child remains unresolved");
    }
  }
}

/**
 * @param {{
 *   context?: Record<string, unknown>,
 *   client?: {
 *     listBranches?: (cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>,
 *     listEndpoints?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     getBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     deleteBranch?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *     awaitBranchAbsence?: (branchId: string) => Promise<{ status?: number, body?: unknown }>,
 *   },
 *   admissions?: Array<{ bytes?: unknown, sha256?: string, artifactId?: unknown, createdReceipt?: { childId?: string } | null }>,
 *   runnerTemp?: string,
 * }} input
 */
export async function cleanupAdmissions(input) {
  const identity = assertStrictCleanupContext(input?.context);
  readTrustedInstallMap(identity.checkoutDir, identity.install);
  const receiptDir = resolveReceiptDir(input?.runnerTemp);
  const rows = Array.isArray(input?.admissions) ? input.admissions : null;
  if (rows == null) throw new Error("cleanup admission is unresolved");
  /** @type {Array<{ admission: ReturnType<typeof parseAdmissionBytes>, artifactId: string, createdReceipt: { childId?: string } | null }>} */
  const parsed = [];
  const seenAttempts = new Set();
  for (const row of rows) {
    const artifactId = assertArtifactId(row?.artifactId);
    const text = admissionText(row?.bytes);
    const admission = parseAdmissionBytes(text, row?.sha256 ?? "", identity, { allowEarlierAttempt: true });
    if (seenAttempts.has(admission.attempt)) throw new Error("admission provenance refused");
    seenAttempts.add(admission.attempt);
    parsed.push({ admission, artifactId, createdReceipt: row?.createdReceipt ?? null });
  }
  parsed.sort((left, right) => Number(left.admission.attempt) - Number(right.admission.attempt));
  if (parsed.length === 0) {
    throw new Error("cleanup admission is unresolved");
  }
  /** @type {Array<Record<string, unknown>>} */
  const results = [];
  /** @type {Array<{ childName: string, childId: string | null, endpointId?: string | null }>} */
  const tracked = [];
  /** @type {Array<{ branchIds: readonly string[], endpointIds: readonly string[] }>} */
  const priors = [];
  for (const row of parsed) {
    priors.push({
      branchIds: row.admission.priorBranchIds,
      endpointIds: row.admission.priorEndpointIds,
    });
    const result = await deleteProvenChild(input?.client ?? {}, row.admission, row.createdReceipt);
    const receipt = {
      kind: "production-rehearsal-receipt",
      phase: "OUTER_ABSENCE",
      outcome: result.outcome,
      liveProof: false,
      repository: identity.repository,
      workflowRef: identity.workflowRef,
      sha: identity.sha,
      runId: identity.runId,
      runAttempt: row.admission.attempt,
      childName: result.outcome === "unresolved" && typeof result.childName === "string"
        ? result.childName
        : row.admission.childName,
      childId: result.childId,
      deleteStatus: result.deleteStatus,
      readbackStatus: result.readbackStatus,
      ...(result.outcome === "unresolved" ? { recordedAt: result.recordedAt } : {}),
      artifactId: row.artifactId,
    };
    results.push(receipt);
    const createdId = row.createdReceipt?.childId ?? null;
    const resultId = typeof result.childId === "string" ? result.childId : null;
    tracked.push({ childName: row.admission.childName, childId: createdId });
    if (resultId != null && resultId !== createdId) {
      tracked.push({ childName: row.admission.childName, childId: resultId });
    }
    const deferredBranchIds = Array.isArray(result.deferredBranchIds) ? result.deferredBranchIds : [];
    for (const id of deferredBranchIds) {
      if (id !== createdId && id !== resultId) {
        tracked.push({ childName: row.admission.childName, childId: id });
      }
    }
    const deferredEndpointIds = Array.isArray(result.deferredEndpointIds) ? result.deferredEndpointIds : [];
    for (const id of deferredEndpointIds) {
      tracked.push({ childName: row.admission.childName, childId: null, endpointId: id });
    }
  }
  const trackedBranchIds = [];
  const seenTrackedIds = new Set();
  for (const row of tracked) {
    if (typeof row.childId !== "string" || !BRANCH_ID_RE.test(row.childId) || seenTrackedIds.has(row.childId)) {
      continue;
    }
    seenTrackedIds.add(row.childId);
    trackedBranchIds.push(row.childId);
  }
  const after = await inventorySelectedProject(input?.client ?? {}, trackedBranchIds);
  // Each attempt file and the returned OUTER_ABSENCE aggregate wait
  // until every final id, name, endpoint, and inventory check passes.
  // Priors stay per admission. The union of later snapshots is not proof
  // that an earlier unknown child is absent.
  assertNoOwnedRemnant(after, identity.runId, tracked, priors);
  for (let index = 0; index < parsed.length; index += 1) {
    writeJsonExclusive(join(receiptDir, `outer-absence-${parsed[index].admission.attempt}.json`), results[index]);
  }
  return Object.freeze({
    phase: "OUTER_ABSENCE",
    liveProof: false,
    rehearsalPassed: false,
    results,
  });
}

/**
 * Evidence the later workflow wiring will pass through. A boolean noop is
 * not accepted. Never-admitted is an upload failure, or a prepare failure
 * whose upload stayed skipped. A skipped upload is not relabeled as failed.
 * Create must have been skipped before it started.
 *
 * @param {{ uploadConclusion?: unknown, applyConclusion?: unknown, applyStarted?: unknown } | null} row
 */
function narrowAttemptDidNotCreate(row) {
  return (
    row != null &&
    row.applyConclusion === "skipped" &&
    row.applyStarted === false &&
    (row.uploadConclusion === "failure" || row.uploadConclusion === "skipped")
  );
}

/**
 * @param {Array<{ uploadConclusion: string, applyConclusion: string, applyStarted: boolean }>} attemptEvidence
 */
function missingAdmissionEvidence(attemptEvidence) {
  const createStep = { conclusion: "skipped", started: false };
  const uploads = new Set(attemptEvidence.map((row) => row.uploadConclusion));
  if (uploads.size === 1 && attemptEvidence[0]?.uploadConclusion === "failure") {
    return {
      admissionUpload: { conclusion: "failure", artifactId: null },
      createStep,
      attempts: attemptEvidence,
    };
  }
  if (uploads.size === 1 && attemptEvidence[0]?.uploadConclusion === "skipped") {
    return {
      prepare: { conclusion: "failure" },
      admissionUpload: { conclusion: "skipped", artifactId: null },
      createStep,
      attempts: attemptEvidence,
    };
  }
  return {
    admissionUpload: { conclusion: null, artifactId: null },
    createStep,
    attempts: attemptEvidence,
  };
}

/**
 * @param {unknown} evidence
 * @returns {"provably-never-admitted" | "possible-creation"}
 */
export function classifyMissingAdmission(evidence) {
  if (evidence == null || typeof evidence !== "object" || Array.isArray(evidence)) {
    return "possible-creation";
  }
  const row = /** @type {Record<string, unknown>} */ (evidence);
  if (Object.hasOwn(row, "noop") || Object.hasOwn(row, "uploaded") || Object.hasOwn(row, "attested")) {
    return "possible-creation";
  }
  const upload = /** @type {{ conclusion?: unknown, artifactId?: unknown }} */ (row.admissionUpload);
  const createStep = /** @type {{ conclusion?: unknown, started?: unknown }} */ (row.createStep);
  const createSkipped = createStep?.conclusion === "skipped" && createStep.started === false;
  if (
    upload?.conclusion === "failure" &&
    upload.artifactId == null &&
    createSkipped
  ) {
    return "provably-never-admitted";
  }
  const prepare = /** @type {{ conclusion?: unknown }} */ (row.prepare);
  if (
    prepare?.conclusion === "failure" &&
    upload?.conclusion === "skipped" &&
    upload.artifactId == null &&
    createSkipped
  ) {
    return "provably-never-admitted";
  }
  const attempts = row.attempts;
  if (
    upload != null &&
    typeof upload === "object" &&
    upload.conclusion == null &&
    upload.artifactId == null &&
    createSkipped &&
    Array.isArray(attempts) &&
    attempts.length > 0 &&
    attempts.every((attempt) => narrowAttemptDidNotCreate(/** @type {{ uploadConclusion?: unknown, applyConclusion?: unknown, applyStarted?: unknown }} */ (attempt)))
  ) {
    return "provably-never-admitted";
  }
  return "possible-creation";
}

/**
 * @param {{
 *   context?: Record<string, unknown>,
 *   client?: Record<string, unknown>,
 *   admissionBytes?: unknown,
 *   admissionSha256?: string,
 *   artifactId?: unknown,
 *   now?: number | (() => number),
 *   resolveChildUri?: () => Promise<unknown> | unknown,
 *   apply?: (spec: { databaseUrl: string, allowNonProductionHost: boolean, install: string, expectedHost: string }) => Promise<unknown> | unknown,
 *   runnerTemp?: string,
 * }} input
 */
export async function runEphemeralLifecycle(input) {
  const identity = assertStrictProducerContext(input?.context);
  readTrustedInstallMap(identity.checkoutDir, identity.install);
  const artifactId = assertArtifactId(input?.artifactId);
  const text = admissionText(input?.admissionBytes);
  const admission = parseAdmissionBytes(text, input?.admissionSha256 ?? "", identity, { allowEarlierAttempt: false });
  const receiptDir = resolveReceiptDir(input?.runnerTemp);
  let attestation = null;
  /** @type {string | null} */
  let refusedChildId = null;
  /** @type {unknown} */
  let applyError = null;
  // Separate from applyError: a rejection reason of undefined is falsy
  // and must still fail the lifecycle after cleanup.
  let applyRejected = false;
  let applyStarted = false;
  try {
    attestation = await createAttestedChild(input);
    const bound = await bindChildUri({
      context: input?.context,
      attestation,
      resolveChildUri: input?.resolveChildUri,
    });
    if (typeof input?.apply !== "function") {
      throw new Error("apply callback is missing");
    }
    applyStarted = true;
    await input.apply({
      databaseUrl: bound.databaseUrl,
      allowNonProductionHost: true,
      install: T().install,
      expectedHost: attestation.endpoint.host,
    });
  } catch (err) {
    applyRejected = true;
    applyError = err;
    refusedChildId = childIdFromRefusal(err);
    const state = failureState(err);
    writeJsonExclusive(join(receiptDir, `inner-${state}-${identity.runAttempt}.json`), {
      kind: "production-rehearsal-receipt",
      phase: "NORMAL_APPLY",
      outcome: state,
      liveProof: false,
      repository: identity.repository,
      sha: identity.sha,
      runId: identity.runId,
      runAttempt: identity.runAttempt,
      artifactId,
    });
  } finally {
    if (attestation != null || applyRejected) {
      // Inner deletion stays on the real producer context. It does not
      // rewrite the job, call the outer cleanup, or write an outer receipt.
      // The cleanup job is a separate caller and is not waited on here.
      const cleanupClient = /** @type {Parameters<typeof deleteProvenChild>[0]} */ (input?.client ?? {});
      try {
        const knownChildId = attestation?.child.id ?? refusedChildId;
        const cleaned = await deleteProvenChild(
          cleanupClient,
          admission,
          knownChildId ? { childId: knownChildId } : null,
        );
        const after = await inventorySelectedProject(cleanupClient);
        /** @type {Array<{ childName: string, childId: string | null, endpointId?: string | null }>} */
        const tracked = [{ childName: admission.childName, childId: cleaned.childId }];
        if (attestation?.child.id && attestation.child.id !== cleaned.childId) {
          tracked.push({ childName: admission.childName, childId: attestation.child.id });
        }
        const deferredBranchIds = Array.isArray(cleaned.deferredBranchIds) ? cleaned.deferredBranchIds : [];
        for (const id of deferredBranchIds) {
          if (!tracked.some((row) => row.childId === id)) {
            tracked.push({ childName: admission.childName, childId: id });
          }
        }
        const deferredEndpointIds = Array.isArray(cleaned.deferredEndpointIds) ? cleaned.deferredEndpointIds : [];
        for (const id of deferredEndpointIds) {
          tracked.push({ childName: admission.childName, childId: null, endpointId: id });
        }
        assertNoOwnedRemnant(after, identity.runId, tracked, {
          branchIds: admission.priorBranchIds,
          endpointIds: admission.priorEndpointIds,
        });
        /** @type {Record<string, unknown>} */
        const innerReceipt = {
          kind: "production-rehearsal-receipt",
          phase: "INNER_ABSENCE",
          outcome: cleaned.outcome,
          liveProof: false,
          repository: identity.repository,
          sha: identity.sha,
          runId: identity.runId,
          runAttempt: identity.runAttempt,
          childId: cleaned.childId,
          deleteStatus: cleaned.deleteStatus,
          readbackStatus: cleaned.readbackStatus,
        };
        if (cleaned.outcome === "unresolved") {
          innerReceipt.childName = typeof cleaned.childName === "string" ? cleaned.childName : admission.childName;
          innerReceipt.recordedAt = typeof cleaned.recordedAt === "string" ? cleaned.recordedAt : new Date().toISOString();
        }
        writeJsonExclusive(join(receiptDir, `inner-absence-${identity.runAttempt}.json`), innerReceipt);
      } catch {
        writeJsonExclusive(join(receiptDir, `inner-absence-${identity.runAttempt}.json`), {
          kind: "production-rehearsal-receipt",
          phase: "INNER_ABSENCE",
          outcome: "unresolved",
          liveProof: false,
          repository: identity.repository,
          sha: identity.sha,
          runId: identity.runId,
          runAttempt: identity.runAttempt,
          childName: admission.childName,
          recordedAt: new Date().toISOString(),
          childId: attestation?.child.id ?? refusedChildId,
        });
        applyRejected = true;
        applyError = applyError ?? new Error("ephemeral lifecycle cleanup unresolved");
      }
    }
  }
  if (applyRejected) {
    if (applyError instanceof Error && applyError.message === "ephemeral lifecycle cleanup unresolved") {
      throw applyError;
    }
    if (!applyStarted && applyError instanceof Error && !hasSecretShape(applyError.message)) {
      throw new Error(applyError.message);
    }
    const state = failureState(applyError);
    throw new Error(state === "cancelled" ? "ephemeral lifecycle apply cancelled" : "ephemeral lifecycle apply failed");
  }
  return Object.freeze({
    phase: "INNER_ABSENCE",
    liveProof: false,
    rehearsalPassed: false,
    child: attestation?.child ?? null,
    endpoint: attestation?.endpoint ?? null,
  });
}

/**
 * @param {string} downloadDir
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 */
function loadCleanupDownloads(downloadDir, identity) {
  if (!existsSync(downloadDir)) {
    return { kind: "missing", files: [], evidence: null };
  }
  const names = readdirSync(downloadDir);
  /** @type {Array<{ name: string, bytes: string }>} */
  const files = [];
  let evidence = null;
  for (const name of names) {
    if (name === "producer-evidence.json") {
      evidence = JSON.parse(readFileSync(join(downloadDir, name), "utf8"));
      continue;
    }
    if (!/^admission-[1-9][0-9]{0,8}\.json$/.test(name) && !/^admission-[1-9][0-9]{0,8}\.artifact\.json$/.test(name)) {
      throw new Error("cleanup download is malformed");
    }
    files.push({ name, bytes: readFileSync(join(downloadDir, name), "utf8") });
  }
  /** @type {Array<{ bytes: string, sha256: string, artifactId: string }>} */
  const admissions = [];
  const artifacts = new Map();
  for (const file of files) {
    if (file.name.endsWith(".artifact.json")) {
      const parsed = JSON.parse(file.bytes);
      const attempt = file.name.slice("admission-".length, -".artifact.json".length);
      artifacts.set(attempt, parsed);
    }
  }
  for (const file of files) {
    if (!file.name.endsWith(".json") || file.name.endsWith(".artifact.json")) continue;
    const attempt = file.name.slice("admission-".length, -".json".length);
    const sidecar = artifacts.get(attempt);
    if (sidecar == null || typeof sidecar.sha256 !== "string" || typeof sidecar.artifactId !== "string") {
      throw new Error("cleanup download is malformed");
    }
    const actual = createHash("sha256").update(file.bytes).digest("hex");
    if (actual !== sidecar.sha256) throw new Error("admission hash mismatch");
    /** @type {{ childId: string } | null} */
    let createdReceipt = null;
    if (Object.hasOwn(sidecar, "childId")) {
      if (typeof sidecar.childId !== "string" || !BRANCH_ID_RE.test(sidecar.childId)) {
        throw new Error("cleanup download is malformed");
      }
      createdReceipt = { childId: sidecar.childId };
    }
    admissions.push({
      bytes: file.bytes,
      sha256: sidecar.sha256,
      artifactId: sidecar.artifactId,
      createdReceipt,
    });
  }
  if (admissions.length === 0) {
    return { kind: "missing", files, evidence, identity };
  }
  return { kind: "present", admissions, identity };
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch, checkoutDir?: string }} [deps]
 */
export async function runPrepareCli(argv, env, deps = {}) {
  if (!Array.isArray(argv) || argv.length !== 1 || argv[0] !== "prepare") {
    throw new Error(USAGE);
  }
  const checkoutDir = deps.checkoutDir ?? process.cwd();
  const context = contextFromProcessEnv(env, checkoutDir);
  assertStrictProducerContext(context);
  const apiKey = env.NEON_API_KEY;
  if (typeof apiKey !== "string" || apiKey === "" || CONTROL_RE.test(apiKey)) {
    throw new Error("API key is missing");
  }
  const admissionPath = env.PRODUCTION_REHEARSAL_ADMISSION_FILE;
  const expectedPath = resolveAdmissionPath(env.RUNNER_TEMP, context.runAttempt);
  if (admissionPath !== expectedPath) {
    throw new Error("admission path is missing");
  }
  readTrustedInstallMap(checkoutDir, context.install);
  const { createFixedOriginClient } = await import("./neon-rehearsal-resources.mjs");
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const client = createFixedOriginClient({
    apiKey,
    projectId: T().projectId,
    fetchImpl,
  });
  const prepared = await prepareAdmission({
    context,
    client,
    admissionPath,
  });
  publishAdmissionSha(env, prepared.sha256);
  return prepared;
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch, checkoutDir?: string }} [deps]
 */
export async function runCleanupCli(env, deps = {}) {
  const checkoutDir = deps.checkoutDir ?? process.cwd();
  const context = contextFromProcessEnv(env, checkoutDir);
  const identity = assertStrictCleanupContext(context);
  readTrustedInstallMap(checkoutDir, identity.install);
  const receiptDir = resolveReceiptDir(env.RUNNER_TEMP);
  if (
    env.PRODUCTION_REHEARSAL_RECEIPT_DIR != null &&
    env.PRODUCTION_REHEARSAL_RECEIPT_DIR !== "" &&
    env.PRODUCTION_REHEARSAL_RECEIPT_DIR !== receiptDir
  ) {
    throw new Error("receipt path is missing");
  }
  const downloadDir = resolveDownloadDir(env.RUNNER_TEMP);
  const loaded = loadCleanupDownloads(downloadDir, identity);
  if (loaded.kind === "missing") {
    const outcome = classifyMissingAdmission(loaded.evidence);
    if (outcome === "provably-never-admitted") {
      writeJsonExclusive(join(receiptDir, "outer-never-admitted.json"), {
        kind: "production-rehearsal-receipt",
        phase: "OUTER_ABSENCE",
        outcome: "provably-never-admitted",
        liveProof: false,
        repository: identity.repository,
        sha: identity.sha,
        runId: identity.runId,
        runAttempt: identity.runAttempt,
      });
      return Object.freeze({
        phase: "OUTER_ABSENCE",
        outcome: "provably-never-admitted",
        liveProof: false,
        rehearsalPassed: false,
      });
    }
    writeJsonExclusive(join(receiptDir, "outer-unresolved.json"), {
      kind: "production-rehearsal-receipt",
      phase: "OUTER_ABSENCE",
      outcome: "possible-creation",
      liveProof: false,
      repository: identity.repository,
      sha: identity.sha,
      runId: identity.runId,
      runAttempt: identity.runAttempt,
    });
    throw new Error("cleanup admission is unresolved");
  }
  const apiKey = env.NEON_API_KEY;
  if (typeof apiKey !== "string" || apiKey === "" || CONTROL_RE.test(apiKey)) {
    throw new Error("API key is missing");
  }
  const { createFixedOriginClient } = await import("./neon-rehearsal-resources.mjs");
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const client = createFixedOriginClient({
    apiKey,
    projectId: T().projectId,
    fetchImpl,
  });
  const result = await cleanupAdmissions({
    context,
    client,
    admissions: loaded.admissions,
    runnerTemp: env.RUNNER_TEMP,
  });
  if (cleanupHasUnresolved(result)) {
    throw new Error("cleanup admission is unresolved");
  }
  return result;
}

/**
 * An unresolved admission means a lost create may still commit. The
 * receipt is already on disk. Callers must fail the process.
 *
 * @param {{ results?: Array<{ outcome?: unknown }> } | null | undefined} result
 */
function cleanupHasUnresolved(result) {
  const rows = result != null && Array.isArray(result.results) ? result.results : null;
  return rows != null && rows.some((row) => row != null && row.outcome === "unresolved");
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch, checkoutDir?: string }} [deps]
 */
export async function runCli(argv, env, deps = {}) {
  if (!Array.isArray(argv) || argv.length !== 1) {
    throw new Error(USAGE);
  }
  if (argv[0] === "prepare") return runPrepareCli(argv, env, deps);
  if (argv[0] === "cleanup") return runCleanupCli(env, deps);
  throw new Error(USAGE);
}

/**
 * @param {unknown} err
 */
function publicMessage(err) {
  const message = err instanceof Error ? err.message : "prepare failed";
  if (hasSecretShape(message) || message.length > 240) {
    return "prepare failed";
  }
  return message;
}

/**
 * Keyless GitHub artifact preflight for the outer cleanup job.
 * It stages admission JSON only after the authenticated ZIP digest matches.
 * It does not take a Neon key, and it is not a live-proof signal.
 */
const GITHUB_REPO_ROUTE = `repos/${POLICY.repository}`;
const GITHUB_PAGE_LIMIT = 50;
const GITHUB_PER_PAGE = 100;
const GITHUB_ARCHIVE_LIMIT = 1_000_000;
const PRODUCER_JOB_NAME = "Apply production migrations";
const CLEANUP_JOB_NAME = "Cleanup ephemeral production rehearsal";
const PREPARE_STEP_NAME = "Prepare ephemeral production rehearsal";
const UPLOAD_STEP_NAME = "Upload ephemeral production rehearsal admission";
const APPLY_STEP_NAME = "Apply production migrations";
const WORKFLOW_FILE = POLICY.workflowFile;
const WORKFLOW_NAME = "production-migrate";
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const KNOWN_STEP_CONCLUSIONS = new Set(["success", "failure", "skipped", "cancelled"]);
const ZIP_ENTRY_READER = `
import sys, zipfile
path, expected = sys.argv[1], sys.argv[2]
limit = 1000000
code = 3
archive = None
try:
    if expected == "" or "/" in expected or "\\\\" in expected or ".." in expected:
        code = 2
    else:
        archive = zipfile.ZipFile(path)
        infos = archive.infolist()
        if len(infos) != 1:
            code = 4
        else:
            info = infos[0]
            name = info.filename
            mode = (info.external_attr >> 16) & 0o170000
            if name != expected or "\\\\" in name or name.startswith("/") or ".." in name.split("/"):
                code = 5
            elif name.endswith("/") or info.is_dir():
                code = 6
            elif mode == 0o120000:
                code = 7
            elif info.flag_bits & 0x1:
                code = 8
            elif info.file_size > limit or info.compress_size > limit:
                code = 9
            else:
                data = archive.read(info)
                if len(data) != info.file_size or len(data) > limit:
                    code = 9
                else:
                    sys.stdout.buffer.write(data)
                    code = 0
except Exception:
    code = 3
finally:
    if archive is not None:
        archive.close()
sys.exit(code)
`;

const RECEIPT_ZIP_READER = `
import sys, zipfile
path, attempt = sys.argv[1], sys.argv[2]
limit = 1000000
code = 3
archive = None
try:
    if attempt == "" or "/" in attempt or "\\\\" in attempt or ".." in attempt:
        code = 2
    else:
        archive = zipfile.ZipFile(path)
        infos = archive.infolist()
        allowed = {
            "inner-absence-" + attempt + ".json",
            "inner-failure-" + attempt + ".json",
            "inner-cancelled-" + attempt + ".json",
        }
        required = "inner-absence-" + attempt + ".json"
        if len(infos) < 1 or len(infos) > 3:
            code = 4
        else:
            names = []
            target = None
            bad = False
            for info in infos:
                name = info.filename
                mode = (info.external_attr >> 16) & 0o170000
                if name not in allowed or name in names or "\\\\" in name or name.startswith("/") or ".." in name.split("/"):
                    code = 5
                    bad = True
                    break
                if name.endswith("/") or info.is_dir():
                    code = 6
                    bad = True
                    break
                if mode == 0o120000:
                    code = 7
                    bad = True
                    break
                if info.flag_bits & 0x1:
                    code = 8
                    bad = True
                    break
                if info.file_size > limit or info.compress_size > limit:
                    code = 9
                    bad = True
                    break
                names.append(name)
                if name == required:
                    target = info
            if not bad:
                if target is None:
                    # A failure or cancellation file can be uploaded alone
                    # when cleanup is interrupted. That is not a child id.
                    code = 10
                else:
                    data = archive.read(target)
                    if len(data) != target.file_size or len(data) > limit:
                        code = 9
                    else:
                        sys.stdout.buffer.write(data)
                        code = 0
except Exception:
    code = 3
finally:
    if archive is not None:
        archive.close()
sys.exit(code)
`;

/**
 * @param {string} name
 */
function defaultCommandLookup(name) {
  if (name !== "gh" && name !== "python3") return false;
  try {
    execFileSync("/bin/sh", ["-c", 'command -v -- "$1"', "lookup", name], {
      stdio: "ignore",
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function readApiId(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && ARTIFACT_ID_RE.test(value)) return value;
  return null;
}

/**
 * @param {string} route
 * @param {string} runId
 */
function assertFixedGithubRoute(route, runId) {
  if (route === GITHUB_REPO_ROUTE) return;
  if (route === `${GITHUB_REPO_ROUTE}/actions/runs/${runId}`) return;
  const page = route.match(
    new RegExp(
      `^${GITHUB_REPO_ROUTE}/actions/runs/([1-9][0-9]{0,18})/(artifacts|jobs)\\?(?:filter=all&)?per_page=100&page=([1-9][0-9]{0,2})$`,
    ),
  );
  if (page != null && page[1] === runId) {
    const number = Number(page[3]);
    if (number >= 1 && number <= GITHUB_PAGE_LIMIT) {
      if (page[2] === "jobs" && route.includes("filter=all&")) return;
      if (page[2] === "artifacts" && !route.includes("filter=")) return;
    }
  }
  if (new RegExp(`^${GITHUB_REPO_ROUTE}/actions/artifacts/[1-9][0-9]{0,18}/zip$`).test(route)) return;
  throw new Error("github metadata request failed");
}

/**
 * @param {string} token
 * @param {string} runId
 * @param {string} configDir
 * @param {typeof execFileSync} spawnFile
 */
function createDefaultGithubRequest(token, runId, configDir, spawnFile) {
  mkdirSync(configDir, { recursive: true });
  return async ({ route, accept }) => {
    assertFixedGithubRoute(route, runId);
    try {
      const stdout = spawnFile(
        "gh",
        ["api", "--method", "GET", "-H", "Accept: application/vnd.github+json", route],
        {
          env: {
            PATH: process.env.PATH ?? "",
            GH_TOKEN: token,
            GH_CONFIG_DIR: configDir,
            HOME: configDir,
            GH_PROMPT_DISABLED: "1",
          },
          encoding: "buffer",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 20000,
          maxBuffer: GITHUB_ARCHIVE_LIMIT + 1,
        },
      );
      if (Buffer.isBuffer(stdout)) return stdout;
      if (typeof stdout === "string") return Buffer.from(stdout);
      throw new Error("github metadata request failed");
    } catch (err) {
      if (
        accept === "binary" &&
        err != null &&
        typeof err === "object" &&
        "code" in err &&
        err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ) {
        throw new Error("artifact archive is too large");
      }
      if (err instanceof Error && err.message === "artifact archive is too large") throw err;
      if (err instanceof Error && err.message === "github metadata request failed") throw err;
      throw new Error("github metadata request failed");
    }
  };
}

/**
 * @param {(request: { route: string, accept: "json" | "binary" }) => Promise<Uint8Array>} request
 * @param {string} route
 */
async function readGithubJson(request, route) {
  /** @type {Uint8Array} */
  let body;
  try {
    body = await request({ route, accept: "json" });
  } catch (err) {
    if (err instanceof Error && (err.message === "github metadata request failed" || err.message === "artifact archive is too large")) {
      throw err;
    }
    throw new Error("github metadata request failed");
  }
  const bytes = Buffer.from(body);
  if (bytes.length < 2 || bytes.length > GITHUB_ARCHIVE_LIMIT) throw new Error("github metadata is malformed");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("github metadata is malformed");
  }
}

/**
 * @param {(request: { route: string, accept: "json" | "binary" }) => Promise<Uint8Array>} request
 * @param {(page: number) => string} routeForPage
 * @param {string} listKey
 */
async function readGithubPages(request, routeForPage, listKey) {
  /** @type {Array<Record<string, unknown>>} */
  const items = [];
  /** @type {number | null} */
  let total = null;
  const seenIds = new Set();
  const seenSignatures = new Set();
  for (let page = 1; page <= GITHUB_PAGE_LIMIT; page += 1) {
    const payload = await readGithubJson(request, routeForPage(page));
    if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("github metadata is malformed");
    }
    const totalCount = /** @type {{ total_count?: unknown }} */ (payload).total_count;
    if (!Number.isSafeInteger(totalCount) || /** @type {number} */ (totalCount) < 0) {
      throw new Error("github metadata is malformed");
    }
    if (total == null) total = /** @type {number} */ (totalCount);
    else if (totalCount !== total) throw new Error("github metadata is malformed");
    const list = /** @type {Record<string, unknown>} */ (payload)[listKey];
    if (!Array.isArray(list) || list.length > GITHUB_PER_PAGE) throw new Error("github metadata is malformed");
    /** @type {string[]} */
    const pageIds = [];
    for (const item of list) {
      if (item == null || typeof item !== "object" || Array.isArray(item)) {
        throw new Error("github metadata is malformed");
      }
      const id = readApiId(/** @type {Record<string, unknown>} */ (item).id);
      if (id == null) throw new Error("github metadata is malformed");
      if (seenIds.has(id)) throw new Error("github metadata is repeated");
      seenIds.add(id);
      pageIds.push(id);
      items.push(/** @type {Record<string, unknown>} */ (item));
      if (items.length > total) throw new Error("github metadata is partial");
    }
    const signature = pageIds.join(",");
    if (signature !== "" && seenSignatures.has(signature)) throw new Error("github metadata is repeated");
    if (signature !== "") seenSignatures.add(signature);
    if (items.length === total) return items;
    if (list.length < GITHUB_PER_PAGE) throw new Error("github metadata is partial");
  }
  throw new Error("github metadata is partial");
}

/**
 * The fixed repository resource is the source of truth for id and full_name.
 *
 * @param {unknown} value
 * @returns {{ id: string, fullName: string }}
 */
function readFixedRepository(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("github metadata is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (value);
  const id = readApiId(row.id);
  if (id == null || typeof row.full_name !== "string") throw new Error("github metadata is malformed");
  if (row.full_name.toLowerCase() !== POLICY.repository.toLowerCase()) throw new Error("artifact provenance refused");
  return { id, fullName: row.full_name };
}

/**
 * Bind one run repository object to the fixed repository resource.
 * full_name is required on run.repository. head_repository in the reproduced
 * narrow proof carries id and, when GitHub includes it, the same full_name.
 *
 * @param {unknown} value
 * @param {{ id: string, fullName: string }} bound
 * @param {boolean} requireFullName
 */
function assertRunRepositoryMember(value, bound, requireFullName) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("github metadata is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (value);
  const id = readApiId(row.id);
  if (id == null) throw new Error("github metadata is malformed");
  if (id !== bound.id) throw new Error("artifact provenance refused");
  if (requireFullName && typeof row.full_name !== "string") throw new Error("github metadata is malformed");
  if (typeof row.full_name === "string" && row.full_name !== bound.fullName) {
    throw new Error("artifact provenance refused");
  }
  if (row.full_name != null && typeof row.full_name !== "string") {
    throw new Error("github metadata is malformed");
  }
}

/**
 * @param {Record<string, unknown>} run
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 * @param {{ id: string, fullName: string }} boundRepository
 */
function assertAuthenticatedRun(run, identity, boundRepository) {
  if (run == null || typeof run !== "object" || Array.isArray(run)) throw new Error("github metadata is malformed");
  if (!Number.isSafeInteger(run.workflow_id) || /** @type {number} */ (run.workflow_id) <= 0) {
    throw new Error("github metadata is malformed");
  }
  if (
    readApiId(run.id) !== identity.runId ||
    readApiId(run.run_attempt) !== identity.runAttempt ||
    run.event !== POLICY.eventName ||
    run.path !== WORKFLOW_FILE ||
    run.head_branch !== POLICY.gitBranch ||
    run.head_sha !== identity.sha
  ) {
    throw new Error("artifact provenance refused");
  }
  assertRunRepositoryMember(run.repository, boundRepository, true);
  assertRunRepositoryMember(run.head_repository, boundRepository, false);
}

/**
 * @param {Record<string, unknown>} artifact
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 * @param {string} repositoryId
 */
function readSelectedArtifact(artifact, identity, repositoryId) {
  if (typeof artifact.name !== "string" || artifact.name.length > 240 || CONTROL_RE.test(artifact.name)) {
    throw new Error("github metadata is malformed");
  }
  if (!artifact.name.startsWith("production-rehearsal-admission-")) return null;
  const match = /^production-rehearsal-admission-([1-9][0-9]{0,18})-([1-9][0-9]{0,8})$/.exec(artifact.name);
  if (match == null || match[1] !== identity.runId) throw new Error("artifact provenance refused");
  const attempt = match[2];
  if (Number(attempt) > Number(identity.runAttempt)) throw new Error("artifact provenance refused");
  if (artifact.expired !== false) throw new Error("artifact provenance refused");
  if (typeof artifact.digest !== "string" || !DIGEST_RE.test(artifact.digest)) {
    throw new Error("artifact provenance refused");
  }
  if (!Number.isSafeInteger(artifact.size_in_bytes) || /** @type {number} */ (artifact.size_in_bytes) < 1) {
    throw new Error("github metadata is malformed");
  }
  if (/** @type {number} */ (artifact.size_in_bytes) > GITHUB_ARCHIVE_LIMIT) {
    throw new Error("artifact archive is too large");
  }
  const workflowRun = artifact.workflow_run;
  if (workflowRun == null || typeof workflowRun !== "object" || Array.isArray(workflowRun)) {
    throw new Error("github metadata is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (workflowRun);
  if (
    readApiId(row.id) !== identity.runId ||
    readApiId(row.repository_id) !== repositoryId ||
    readApiId(row.head_repository_id) !== repositoryId ||
    row.head_branch !== POLICY.gitBranch ||
    row.head_sha !== identity.sha
  ) {
    throw new Error("artifact provenance refused");
  }
  const id = readApiId(artifact.id);
  if (id == null) throw new Error("github metadata is malformed");
  return Object.freeze({
    id,
    name: artifact.name,
    attempt,
    digest: artifact.digest,
    size: /** @type {number} */ (artifact.size_in_bytes),
  });
}

/**
 * Producer inner-absence archive for one attempt. Same run binding as an
 * admission. Other artifact names stay ignored.
 *
 * @param {Record<string, unknown>} artifact
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 * @param {string} repositoryId
 */
function readSelectedReceipt(artifact, identity, repositoryId) {
  if (typeof artifact.name !== "string" || artifact.name.length > 240 || CONTROL_RE.test(artifact.name)) {
    throw new Error("github metadata is malformed");
  }
  if (!artifact.name.startsWith("production-rehearsal-receipts-")) return null;
  const match = /^production-rehearsal-receipts-([1-9][0-9]{0,18})-([1-9][0-9]{0,8})$/.exec(artifact.name);
  if (match == null || match[1] !== identity.runId) throw new Error("artifact provenance refused");
  const attempt = match[2];
  if (Number(attempt) > Number(identity.runAttempt)) throw new Error("artifact provenance refused");
  if (artifact.expired !== false) throw new Error("artifact provenance refused");
  if (typeof artifact.digest !== "string" || !DIGEST_RE.test(artifact.digest)) {
    throw new Error("artifact provenance refused");
  }
  if (!Number.isSafeInteger(artifact.size_in_bytes) || /** @type {number} */ (artifact.size_in_bytes) < 1) {
    throw new Error("github metadata is malformed");
  }
  if (/** @type {number} */ (artifact.size_in_bytes) > GITHUB_ARCHIVE_LIMIT) {
    throw new Error("artifact archive is too large");
  }
  const workflowRun = artifact.workflow_run;
  if (workflowRun == null || typeof workflowRun !== "object" || Array.isArray(workflowRun)) {
    throw new Error("github metadata is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (workflowRun);
  if (
    readApiId(row.id) !== identity.runId ||
    readApiId(row.repository_id) !== repositoryId ||
    readApiId(row.head_repository_id) !== repositoryId ||
    row.head_branch !== POLICY.gitBranch ||
    row.head_sha !== identity.sha
  ) {
    throw new Error("artifact provenance refused");
  }
  const id = readApiId(artifact.id);
  if (id == null) throw new Error("github metadata is malformed");
  return Object.freeze({
    id,
    name: artifact.name,
    attempt,
    digest: artifact.digest,
    size: /** @type {number} */ (artifact.size_in_bytes),
  });
}

/**
 * @param {Record<string, unknown>} step
 */
function assertJobStepShape(step) {
  if (step == null || typeof step !== "object" || Array.isArray(step)) throw new Error("github metadata is malformed");
  const row = /** @type {Record<string, unknown>} */ (step);
  if (typeof row.name !== "string" || row.name.length > 240 || CONTROL_RE.test(row.name)) {
    throw new Error("github metadata is malformed");
  }
  if (typeof row.status !== "string" || typeof row.conclusion !== "string" || CONTROL_RE.test(row.conclusion)) {
    throw new Error("github metadata is malformed");
  }
  if (!Number.isSafeInteger(row.number) || /** @type {number} */ (row.number) <= 0) {
    throw new Error("github metadata is malformed");
  }
  if (row.started_at != null && typeof row.started_at !== "string") throw new Error("github metadata is malformed");
  if (row.completed_at != null && typeof row.completed_at !== "string") throw new Error("github metadata is malformed");
  return row;
}

/**
 * A cleanup step that is still running has a null conclusion. A completed
 * cleanup step must name a conclusion. Producer steps stay on the stricter
 * checker and cannot use a null conclusion.
 *
 * @param {Record<string, unknown>} step
 */
function assertCleanupStepShape(step) {
  if (step == null || typeof step !== "object" || Array.isArray(step)) throw new Error("github metadata is malformed");
  const row = /** @type {Record<string, unknown>} */ (step);
  if (typeof row.name !== "string" || row.name.length > 240 || CONTROL_RE.test(row.name)) {
    throw new Error("github metadata is malformed");
  }
  if (typeof row.status !== "string" || CONTROL_RE.test(row.status)) {
    throw new Error("github metadata is malformed");
  }
  if (row.conclusion === null) {
    if (row.status === "completed") throw new Error("github metadata is malformed");
  } else if (typeof row.conclusion !== "string" || CONTROL_RE.test(row.conclusion)) {
    throw new Error("github metadata is malformed");
  }
  if (!Number.isSafeInteger(row.number) || /** @type {number} */ (row.number) <= 0) {
    throw new Error("github metadata is malformed");
  }
  if (row.started_at != null && typeof row.started_at !== "string") throw new Error("github metadata is malformed");
  if (row.completed_at != null && typeof row.completed_at !== "string") throw new Error("github metadata is malformed");
  return row;
}

/**
 * @param {Record<string, unknown>} job
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 * @returns {{ id: string, attempt: string, name: string, role: "producer" | "cleanup", steps: Array<Record<string, unknown>> } | null}
 */
function readJobRow(job, identity) {
  const id = readApiId(job.id);
  const runId = readApiId(job.run_id);
  const attempt = readApiId(job.run_attempt);
  if (id == null || runId == null || attempt == null) throw new Error("github metadata is malformed");
  if (typeof job.name !== "string" || typeof job.workflow_name !== "string" || typeof job.head_branch !== "string") {
    throw new Error("github metadata is malformed");
  }
  if (typeof job.head_sha !== "string" || !Array.isArray(job.steps)) throw new Error("github metadata is malformed");
  if (
    runId !== identity.runId ||
    job.workflow_name !== WORKFLOW_NAME ||
    job.head_branch !== POLICY.gitBranch ||
    job.head_sha !== identity.sha ||
    Number(attempt) < 1 ||
    Number(attempt) > Number(identity.runAttempt)
  ) {
    throw new Error("artifact provenance refused");
  }
  /** @type {"producer" | "cleanup" | null} */
  let role = null;
  if (job.name === PRODUCER_JOB_NAME) role = "producer";
  else if (job.name === CLEANUP_JOB_NAME) role = "cleanup";
  if (role == null) return null;
  const steps = job.steps.map((step) => {
    const row = /** @type {Record<string, unknown>} */ (step);
    return role === "producer" ? assertJobStepShape(row) : assertCleanupStepShape(row);
  });
  return { id, attempt, name: job.name, role, steps };
}

/**
 * Started follows the explicit conclusion. A skipped step is not started,
 * including when GitHub supplies a non-null timestamp.
 *
 * @param {Array<Record<string, unknown>>} steps
 * @param {string} name
 */
function oneNamedStep(steps, name) {
  const found = steps.filter((step) => step.name === name);
  if (found.length !== 1) return null;
  return found[0];
}

/**
 * @param {{ steps: Array<Record<string, unknown>> }} job
 */
function classifyProducerAttempt(job) {
  const prepare = oneNamedStep(job.steps, PREPARE_STEP_NAME);
  const upload = oneNamedStep(job.steps, UPLOAD_STEP_NAME);
  const apply = oneNamedStep(job.steps, APPLY_STEP_NAME);
  if (prepare == null || upload == null || apply == null) return { kind: "unresolved" };
  const prepareConclusion = String(prepare.conclusion);
  const uploadConclusion = String(upload.conclusion);
  const applyConclusion = String(apply.conclusion);
  if (
    !KNOWN_STEP_CONCLUSIONS.has(prepareConclusion) ||
    !KNOWN_STEP_CONCLUSIONS.has(uploadConclusion) ||
    !KNOWN_STEP_CONCLUSIONS.has(applyConclusion)
  ) {
    return { kind: "unresolved" };
  }
  const applyStarted = applyConclusion !== "skipped";
  if (uploadConclusion === "failure" && applyConclusion === "skipped") {
    return { kind: "narrow", uploadConclusion, applyConclusion, applyStarted: false };
  }
  // Prepare failed, so GitHub skipped upload and apply. This attempt
  // could not create a child. A started apply is not this case.
  if (
    prepareConclusion === "failure" &&
    uploadConclusion === "skipped" &&
    applyConclusion === "skipped"
  ) {
    return { kind: "narrow", uploadConclusion, applyConclusion, applyStarted: false };
  }
  if (uploadConclusion === "success") {
    return { kind: "uploaded", uploadConclusion, applyConclusion, applyStarted };
  }
  return { kind: "unresolved" };
}

/**
 * @param {string} zipPath
 * @param {string} expectedName
 */
function readZipEntry(zipPath, expectedName) {
  try {
    const stdout = execFileSync("python3", ["-c", ZIP_ENTRY_READER, zipPath, expectedName], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: GITHUB_ARCHIVE_LIMIT + 1,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout));
  } catch (err) {
    const status = err != null && typeof err === "object" && "status" in err ? err.status : null;
    const code = err != null && typeof err === "object" && "code" in err ? err.code : "";
    if (status === 9 || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error("artifact archive is too large");
    }
    if (status === 4 || status === 5 || status === 6 || status === 7 || status === 8) {
      throw new Error("artifact archive entry is refused");
    }
    throw new Error("artifact archive is malformed");
  }
}

/**
 * Inner-absence may share the receipt archive with the failure and
 * cancelled siblings. Only the absence entry is returned. A well-formed
 * archive with no absence entry returns null so that attempt stays
 * unresolved instead of rejecting the whole cleanup.
 *
 * @param {string} zipPath
 * @param {string} attempt
 * @returns {Buffer | null}
 */
function readReceiptZipEntry(zipPath, attempt) {
  try {
    const stdout = execFileSync("python3", ["-c", RECEIPT_ZIP_READER, zipPath, attempt], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: GITHUB_ARCHIVE_LIMIT + 1,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout));
  } catch (err) {
    const status = err != null && typeof err === "object" && "status" in err ? err.status : null;
    const code = err != null && typeof err === "object" && "code" in err ? err.code : "";
    if (status === 10) return null;
    if (status === 9 || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error("artifact archive is too large");
    }
    if (status === 4 || status === 5 || status === 6 || status === 7 || status === 8) {
      throw new Error("artifact archive entry is refused");
    }
    throw new Error("artifact archive is malformed");
  }
}

/**
 * The receipt proves which child the producer created. It does not prove
 * deletion. A null child id stays unknown.
 *
 * @param {Buffer} bytes
 * @param {ReturnType<typeof assertStrictCleanupContext>} identity
 * @param {string} attempt
 * @returns {string | null}
 */
function readInnerAbsenceChildId(bytes, identity, attempt) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes.length > GITHUB_ARCHIVE_LIMIT) {
    throw new Error("artifact provenance refused");
  }
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("artifact provenance refused");
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("artifact provenance refused");
  }
  const row = /** @type {Record<string, unknown>} */ (parsed);
  if (
    row.kind !== "production-rehearsal-receipt" ||
    row.phase !== "INNER_ABSENCE" ||
    row.liveProof !== false ||
    row.repository !== identity.repository ||
    row.sha !== identity.sha ||
    row.runId !== identity.runId ||
    row.runAttempt !== attempt
  ) {
    throw new Error("artifact provenance refused");
  }
  if (row.childId == null) return null;
  if (typeof row.childId !== "string" || !BRANCH_ID_RE.test(row.childId)) {
    throw new Error("artifact provenance refused");
  }
  return row.childId;
}

/**
 * @param {string} path
 * @param {Uint8Array} bytes
 */
function writeExactExclusive(path, bytes) {
  try {
    writeFileSync(path, bytes, { flag: "wx" });
  } catch (err) {
    const code = err != null && typeof err === "object" && "code" in err ? err.code : "";
    if (code === "EEXIST") throw new Error("artifact filename is not unique");
    throw new Error("artifact staging failed");
  }
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} value
 */
function writeMetadataJson(path, value, owned) {
  try {
    writeJsonExclusive(path, value, owned);
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === "receipt contains a secret-shaped value" || err.message === "receipt path is missing")
    ) {
      throw err;
    }
    const code = err != null && typeof err === "object" && "code" in err ? err.code : "";
    if (code === "EEXIST") throw new Error("artifact filename is not unique");
    throw new Error("artifact staging failed");
  }
}

/**
 * Authenticate the current run's admission artifacts and stage cleanup inputs.
 * Caller repository, run, project, and archive URL arguments are ignored.
 * A true result means the metadata files are ready. It is not Neon cleanup,
 * migration, or rollout success.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{
 *   checkoutDir?: string,
 *   commandLookup?: (name: string) => boolean,
 *   githubRequest?: (request: { route: string, accept: "json" | "binary" }) => Promise<Uint8Array>,
 *   spawnFile?: typeof execFileSync,
 * }} [deps]
 */
export async function stageKeylessAdmissionProvenance(env, deps = {}) {
  const checkoutDir = deps.checkoutDir ?? process.cwd();
  const context = contextFromProcessEnv(env, checkoutDir);
  const identity = assertStrictCleanupContext(context);
  readTrustedInstallMap(identity.checkoutDir, identity.install);
  const downloadDir = resolveDownloadDir(env.RUNNER_TEMP);
  const runnerRoot = resolveRunnerRoot(env.RUNNER_TEMP);
  const token = env.GH_TOKEN;
  if (typeof token !== "string" || token === "" || token.length > 512 || CONTROL_RE.test(token) || hasSecretShape(token)) {
    throw new Error("github token is missing");
  }
  const lookup = deps.commandLookup ?? defaultCommandLookup;
  if (lookup("gh") !== true) throw new Error("github cli is missing");
  if (lookup("python3") !== true) throw new Error("python3 is missing");
  const configDir = join(runnerRoot, "production-rehearsal", "gh-config");
  const transportDir = join(runnerRoot, "production-rehearsal", "transport");
  const request =
    deps.githubRequest ??
    createDefaultGithubRequest(token, identity.runId, configDir, deps.spawnFile ?? execFileSync);
  /** @type {string[]} */
  const transportFiles = [];
  try {
    const repository = await readGithubJson(request, GITHUB_REPO_ROUTE);
    const boundRepository = readFixedRepository(repository);
    const repositoryId = boundRepository.id;
    const run = await readGithubJson(request, `${GITHUB_REPO_ROUTE}/actions/runs/${identity.runId}`);
    assertAuthenticatedRun(/** @type {Record<string, unknown>} */ (run), identity, boundRepository);
    const artifactRows = await readGithubPages(
      request,
      (page) => `${GITHUB_REPO_ROUTE}/actions/runs/${identity.runId}/artifacts?per_page=100&page=${page}`,
      "artifacts",
    );
    const jobRows = await readGithubPages(
      request,
      (page) => `${GITHUB_REPO_ROUTE}/actions/runs/${identity.runId}/jobs?filter=all&per_page=100&page=${page}`,
      "jobs",
    );
    /** @type {Array<NonNullable<ReturnType<typeof readSelectedArtifact>>>} */
    const selected = [];
    /** @type {Array<NonNullable<ReturnType<typeof readSelectedReceipt>>>} */
    const receiptArtifacts = [];
    const seenArtifactIds = new Set();
    const seenAttempts = new Set();
    const seenReceiptAttempts = new Set();
    const seenNames = new Set();
    for (const row of artifactRows) {
      const artifact = readSelectedArtifact(row, identity, repositoryId);
      if (artifact != null) {
        if (seenArtifactIds.has(artifact.id) || seenAttempts.has(artifact.attempt) || seenNames.has(artifact.name)) {
          throw new Error("artifact provenance refused");
        }
        seenArtifactIds.add(artifact.id);
        seenAttempts.add(artifact.attempt);
        seenNames.add(artifact.name);
        selected.push(artifact);
        continue;
      }
      const receipt = readSelectedReceipt(row, identity, repositoryId);
      if (receipt == null) continue;
      if (
        seenArtifactIds.has(receipt.id) ||
        seenReceiptAttempts.has(receipt.attempt) ||
        seenNames.has(receipt.name)
      ) {
        throw new Error("artifact provenance refused");
      }
      seenArtifactIds.add(receipt.id);
      seenReceiptAttempts.add(receipt.attempt);
      seenNames.add(receipt.name);
      receiptArtifacts.push(receipt);
    }
    /** @type {Map<string, NonNullable<ReturnType<typeof readJobRow>>>} */
    const producers = new Map();
    /** @type {Map<string, NonNullable<ReturnType<typeof readJobRow>>>} */
    const cleanups = new Map();
    for (const row of jobRows) {
      const job = readJobRow(row, identity);
      if (job == null) continue;
      const bucket = job.role === "producer" ? producers : cleanups;
      if (bucket.has(job.attempt)) throw new Error("artifact provenance is unresolved");
      bucket.set(job.attempt, job);
    }
    // No producer jobs at all is unknown, including when every attempt has a cleanup job.
    if (producers.size === 0) throw new Error("artifact provenance is unresolved");
    /** @type {Array<{ runAttempt: string, uploadConclusion: string, applyConclusion: string, applyStarted: boolean }>} */
    const attemptEvidence = [];
    for (let attemptNumber = 1; attemptNumber <= Number(identity.runAttempt); attemptNumber += 1) {
      const attempt = String(attemptNumber);
      const job = producers.get(attempt);
      const artifact = selected.find((item) => item.attempt === attempt) ?? null;
      if (job == null) {
        // Coverage is the exact cleanup job for this attempt. It is not producer evidence.
        if (!cleanups.has(attempt) || artifact != null) throw new Error("artifact provenance is unresolved");
        continue;
      }
      const classified = classifyProducerAttempt(job);
      if (classified.kind === "uploaded" && artifact != null) {
        attemptEvidence.push({
          runAttempt: attempt,
          uploadConclusion: classified.uploadConclusion,
          applyConclusion: classified.applyConclusion,
          applyStarted: classified.applyStarted,
        });
        continue;
      }
      if (classified.kind === "narrow" && artifact == null) {
        attemptEvidence.push({
          runAttempt: attempt,
          uploadConclusion: classified.uploadConclusion,
          applyConclusion: classified.applyConclusion,
          applyStarted: classified.applyStarted,
        });
        continue;
      }
      throw new Error("artifact provenance is unresolved");
    }
    if (selected.length === 0) {
      const producersNeverAdmitted =
        attemptEvidence.length === producers.size &&
        attemptEvidence.every((row) => narrowAttemptDidNotCreate(row));
      if (!producersNeverAdmitted) throw new Error("artifact provenance is unresolved");
      const evidence = missingAdmissionEvidence(attemptEvidence);
      if (classifyMissingAdmission(evidence) !== "provably-never-admitted") {
        throw new Error("artifact provenance is unresolved");
      }
      mkdirSync(downloadDir, { recursive: true });
      writeMetadataJson(join(downloadDir, "producer-evidence.json"), evidence);
      return Object.freeze({
        ready: true,
        liveProof: false,
        rehearsalPassed: false,
        neonCleanup: false,
        migrationApplied: false,
        rollout: false,
        outcome: "provably-never-admitted",
        repository: identity.repository,
        repositoryId,
        sha: identity.sha,
        runId: identity.runId,
        runAttempt: identity.runAttempt,
        artifacts: Object.freeze([]),
      });
    }
    /** @type {Array<{ artifact: (typeof selected)[number], bytes: Buffer, sha256: string }>} */
    const verified = [];
    for (const artifact of selected) {
      const zipRoute = `${GITHUB_REPO_ROUTE}/actions/artifacts/${artifact.id}/zip`;
      /** @type {Uint8Array} */
      let downloaded;
      try {
        downloaded = await request({ route: zipRoute, accept: "binary" });
      } catch (err) {
        if (err instanceof Error && err.message === "artifact archive is too large") throw err;
        throw new Error("github metadata request failed");
      }
      const zipBytes = Buffer.from(downloaded);
      if (zipBytes.length > GITHUB_ARCHIVE_LIMIT) throw new Error("artifact archive is too large");
      if (zipBytes.length !== artifact.size) throw new Error("artifact archive is malformed");
      const zipSha = createHash("sha256").update(zipBytes).digest("hex");
      if (`sha256:${zipSha}` !== artifact.digest) throw new Error("artifact digest mismatch");
      mkdirSync(transportDir, { recursive: true });
      const transportPath = join(transportDir, `${artifact.id}.zip`);
      writeExactExclusive(transportPath, zipBytes);
      transportFiles.push(transportPath);
      const entryName = `admission-${artifact.attempt}.json`;
      const entry = readZipEntry(transportPath, entryName);
      const text = entry.toString("utf8");
      const sha256 = createHash("sha256").update(entry).digest("hex");
      const parsed = parseAdmissionBytes(text, sha256, identity, { allowEarlierAttempt: true });
      const admittedFileName = `admission-${parsed.attempt}.json`;
      const admittedName = `production-rehearsal-admission-${identity.runId}-${parsed.attempt}`;
      if (parsed.attempt !== artifact.attempt || entryName !== admittedFileName || artifact.name !== admittedName) {
        throw new Error("artifact provenance refused");
      }
      verified.push({ artifact, bytes: entry, sha256, childId: /** @type {string | null} */ (null) });
    }
    const verifiedByAttempt = new Map(verified.map((row) => [row.artifact.attempt, row]));
    for (const receipt of receiptArtifacts) {
      const target = verifiedByAttempt.get(receipt.attempt);
      if (target == null) continue;
      const zipRoute = `${GITHUB_REPO_ROUTE}/actions/artifacts/${receipt.id}/zip`;
      /** @type {Uint8Array} */
      let downloaded;
      try {
        downloaded = await request({ route: zipRoute, accept: "binary" });
      } catch (err) {
        if (err instanceof Error && err.message === "artifact archive is too large") throw err;
        throw new Error("github metadata request failed");
      }
      const zipBytes = Buffer.from(downloaded);
      if (zipBytes.length > GITHUB_ARCHIVE_LIMIT) throw new Error("artifact archive is too large");
      if (zipBytes.length !== receipt.size) throw new Error("artifact archive is malformed");
      const zipSha = createHash("sha256").update(zipBytes).digest("hex");
      if (`sha256:${zipSha}` !== receipt.digest) throw new Error("artifact digest mismatch");
      mkdirSync(transportDir, { recursive: true });
      const transportPath = join(transportDir, `${receipt.id}.zip`);
      writeExactExclusive(transportPath, zipBytes);
      transportFiles.push(transportPath);
      const entry = readReceiptZipEntry(transportPath, receipt.attempt);
      target.childId = entry == null ? null : readInnerAbsenceChildId(entry, identity, receipt.attempt);
    }
    mkdirSync(downloadDir, { recursive: true });
    /** @type {string[]} */
    const staged = [];
    /** @type {Array<Record<string, string>>} */
    const receipts = [];
    try {
      for (const row of verified) {
        const admissionPath = join(downloadDir, `admission-${row.artifact.attempt}.json`);
        const sidecarPath = join(downloadDir, `admission-${row.artifact.attempt}.artifact.json`);
        writeExactExclusive(admissionPath, row.bytes);
        staged.push(admissionPath);
        /** @type {Record<string, string>} */
        const sidecar = {
          artifactId: row.artifact.id,
          sha256: row.sha256,
          name: row.artifact.name,
          attempt: row.artifact.attempt,
          digest: row.artifact.digest,
          repository: identity.repository,
          sha: identity.sha,
          runId: identity.runId,
        };
        if (row.childId != null) sidecar.childId = row.childId;
        writeMetadataJson(sidecarPath, sidecar, staged);
        receipts.push({
          id: row.artifact.id,
          name: row.artifact.name,
          attempt: row.artifact.attempt,
          digest: row.artifact.digest,
          sha256: row.sha256,
        });
      }
    } catch (err) {
      for (const path of staged) {
        try {
          unlinkSync(path);
        } catch {
          // A partial stage must not remain as cleanup input.
        }
      }
      throw err;
    }
    return Object.freeze({
      ready: true,
      liveProof: false,
      rehearsalPassed: false,
      neonCleanup: false,
      migrationApplied: false,
      rollout: false,
      outcome: "admissions-staged",
      repository: identity.repository,
      repositoryId,
      sha: identity.sha,
      runId: identity.runId,
      runAttempt: identity.runAttempt,
      artifacts: Object.freeze(receipts),
    });
  } finally {
    for (const path of transportFiles) {
      try {
        unlinkSync(path);
      } catch {
        // The transport archive is not a receipt. Leaving it unread is enough.
      }
    }
    rmSync(configDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) {
  runCli(process.argv.slice(2), process.env).then((result) => {
    if (cleanupHasUnresolved(result)) {
      console.error("cleanup admission is unresolved");
      process.exitCode = 1;
    }
  }).catch((err) => {
    console.error(publicMessage(err));
    process.exitCode = 1;
  });
}
