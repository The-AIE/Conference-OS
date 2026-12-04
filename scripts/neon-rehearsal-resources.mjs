/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Fixed-origin Neon API orchestration for the rehearsal callee.
 *
 * Builtin modules plus the cow-guard only. No npm import, so cleanup can
 * run this file before `npm ci`. The production CLI always calls
 * `globalThis.fetch`. Tests pass `fetchImpl` into the exported functions.
 * There is no env origin, test mode, or skip flag.
 *
 * Create calls `attestRehearsalChildBeforeRoleRotation` and only then
 * rotates the child role. The direct URI is fetched after every returned
 * reset operation has finished. Delete resolves
 * `cow/pr-<pr>-<run>` from GitHub context, never from a job-output id.
 * A passing fake-fetch test is not a live Neon proof.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { isMainModule } from "./lib/is-main.mjs";
import {
  REHEARSAL_DATABASE_NAME,
  REHEARSAL_PARENT_BRANCH_NAME,
  REHEARSAL_ROLE_NAME,
  assertDeleteTarget,
  assertSelectedRehearsalProject,
  attestRehearsalChildBeforeRoleRotation,
  expectedRehearsalBranchName,
} from "./neon-rehearsal-cow-guard.mjs";

export const NEON_API_ORIGIN = "https://console.neon.tech";
export const NEON_API_PREFIX = "/api/v2";
export const BRANCH_LIST_LIMIT = 100;
export const READY_ATTEMPTS = 45;
export const READY_DELAY_MS = 2000;
export const REQUEST_TIMEOUT_MS = 30000;
export const CHILD_EXPIRY_MS = 6 * 60 * 60 * 1000;
export const RESPONSE_BYTE_CAP = 1_000_000;

const DIRECT_URI_OVERRIDE_KEYS = new Set(["host", "hostaddr", "user", "dbname", "database"]);
const ID_RE = /^[a-z0-9-]{1,60}$/;
const BRANCH_ID_RE = /^br-[a-z0-9-]{1,57}$/;
const OPERATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESET_OPERATION_PENDING = new Set(["scheduling", "running", "cancelling"]);
const CONTROL_RE = /[\u0000-\u001F\u007F\u2028\u2029]/;
const FORBIDDEN_CLI_ENV = Object.freeze([
  "NEON_API",
  "NEON_API_ORIGIN",
  "NEON_API_BASE",
  "NEON_API_URL",
  "NEON_FETCH",
  "REHEARSAL_TEST_MODE",
  "REHEARSAL_SKIP_INIT",
  "SKIP_NEON",
]);

/**
 * @param {number} ms
 */
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * @param {unknown} value
 * @param {string} label
 */
export function assertNoRawControlCharacters(value, label) {
  if (typeof value !== "string" || value.length === 0 || CONTROL_RE.test(value)) {
    throw new Error(`${label} contains a control character`);
  }
}

/**
 * GitHub workflow-command encoding. Percent is escaped first so a later
 * `%0A` we insert is the protocol escape, and a literal `%0A` already in
 * the value cannot become a newline when GitHub decodes the command.
 *
 * @param {string} value
 */
export function escapeWorkflowCommandData(value) {
  return String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/**
 * @param {string} value
 * @param {string} label
 */
function encodeId(value, label) {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new Error(`${label} is malformed`);
  }
  return encodeURIComponent(value);
}

/**
 * @param {string} value
 */
function encodeBranchId(value) {
  if (!BRANCH_ID_RE.test(value) || !ID_RE.test(value)) {
    throw new Error("branch id is malformed");
  }
  return encodeURIComponent(value);
}

/**
 * @param {number} status
 */
function statusToken(status) {
  if (Number.isInteger(status) && status >= 100 && status <= 599) return String(status);
  return "malformed";
}

/**
 * @param {string} moduleUrl
 */
export function resolveInstallMapPath(moduleUrl) {
  const dir = dirname(fileURLToPath(moduleUrl));
  const candidates = [
    join(dir, "config/install-database-map.json"),
    join(dir, "../config/install-database-map.json"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("trusted install map is missing");
}

/**
 * @param {string} moduleUrl
 */
export function readTrustedInstallMap(moduleUrl) {
  const path = resolveInstallMapPath(moduleUrl);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("trusted install map is missing");
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("trusted install map is malformed");
  }
  return resolveOperatorIdentifiers(parsed);
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
export function assertProductionCliEnv(env) {
  for (const key of FORBIDDEN_CLI_ENV) {
    if (env[key] != null && String(env[key]) !== "") {
      throw new Error("production CLI does not accept an API origin override");
    }
  }
}

/**
 * @param {string} databaseUrl
 */
function rawPasswordSegment(databaseUrl) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*?:([^@/]*)@/i.exec(databaseUrl);
  return match ? match[1] : "";
}

/**
 * @param {string} databaseUrl
 */
function writeMasks(databaseUrl) {
  assertNoRawControlCharacters(databaseUrl, "database URL");
  process.stdout.write(`::add-mask::${escapeWorkflowCommandData(databaseUrl)}\n`);
  const password = rawPasswordSegment(databaseUrl);
  if (password) {
    process.stdout.write(`::add-mask::${escapeWorkflowCommandData(password)}\n`);
  }
}

/**
 * Single-line GITHUB_ENV assignment. Control characters are rejected
 * before this write so a provider URI cannot add another env binding.
 *
 * @param {string} databaseUrl
 * @param {string} githubEnvPath
 */
export function writeDatabaseUrlEnv(databaseUrl, githubEnvPath) {
  assertNoRawControlCharacters(databaseUrl, "database URL");
  if (typeof githubEnvPath !== "string" || githubEnvPath === "" || CONTROL_RE.test(githubEnvPath)) {
    throw new Error("GITHUB_ENV path is missing");
  }
  const line = `DATABASE_URL=${databaseUrl}\n`;
  if (line.split("\n").length !== 2) {
    throw new Error("database URL line is not single-line");
  }
  appendFileSync(githubEnvPath, line, { encoding: "utf8" });
}

/**
 * @param {string} databaseUrl
 */
export function encodePublishedDatabaseUrl(databaseUrl) {
  assertNoRawControlCharacters(databaseUrl, "database URL");
  if (databaseUrl.length > 4096) {
    throw new Error("database URL is malformed");
  }
  const encoded = gzipSync(Buffer.from(databaseUrl, "utf8")).toString("base64");
  if (!/^[A-Za-z0-9+/=]+$/.test(encoded)) {
    throw new Error("encoded database URL is malformed");
  }
  return encoded;
}

/**
 * @param {string} databaseUrl
 * @param {string} githubOutputPath
 * @param {string} receiptPath
 */
export function publishDatabaseUrl(databaseUrl, githubOutputPath, receiptPath) {
  const encoded = encodePublishedDatabaseUrl(databaseUrl);
  if (typeof githubOutputPath !== "string" || githubOutputPath === "" || CONTROL_RE.test(githubOutputPath)) {
    throw new Error("GITHUB_OUTPUT path is missing");
  }
  const line = `database_url=${encoded}\n`;
  if (line.split("\n").length !== 2) {
    throw new Error("database_url output is not single-line");
  }
  appendFileSync(githubOutputPath, line, { encoding: "utf8" });
  writeJsonReceipt(receiptPath, { phase: "publish", publicationPresent: true });
  return { publicationPresent: true };
}

/**
 * @param {string} path
 * @param {unknown} value
 */
function writeJsonReceipt(path, value) {
  if (typeof path !== "string" || path === "" || CONTROL_RE.test(path)) {
    throw new Error("receipt path is missing");
  }
  const json = `${JSON.stringify(value)}\n`;
  if (/postgres(?:ql)?:\/\//i.test(json) || /NEON_API_KEY/i.test(json) || /Bearer\s+\S+/i.test(json)) {
    throw new Error("receipt contains a secret-shaped value");
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, json, { encoding: "utf8" });
}

/**
 * Selected parent metadata only. Other rows may omit unused flags; A
 * treats those as permissive. A missing or non-boolean `protected` on
 * the parent is not a default of false.
 *
 * @param {unknown} body
 * @param {{ parentProtected: boolean | null, parentId: string | null, malformed: boolean }} state
 */
function noteParentProtected(body, state) {
  if (!body || typeof body !== "object" || !Array.isArray(/** @type {{ branches?: unknown }} */ (body).branches)) {
    return;
  }
  for (const branch of /** @type {{ branches: unknown[] }} */ (body).branches) {
    if (!branch || typeof branch !== "object") continue;
    const row = /** @type {Record<string, unknown>} */ (branch);
    if (row.name !== REHEARSAL_PARENT_BRANCH_NAME) continue;
    if (typeof row.protected !== "boolean" || typeof row.id !== "string") {
      state.malformed = true;
      return;
    }
    if (
      state.parentProtected != null &&
      (state.parentProtected !== row.protected || state.parentId !== row.id)
    ) {
      state.malformed = true;
      return;
    }
    state.parentProtected = row.protected;
    state.parentId = row.id;
  }
}

/**
 * @param {{ parentProtected: boolean | null, parentId: string | null, malformed: boolean }} state
 * @param {string} parentId
 */
function assertParentProtectedBeforeCreate(state, parentId) {
  if (
    state.malformed ||
    typeof state.parentProtected !== "boolean" ||
    state.parentId !== parentId
  ) {
    throw new Error("parent protected flag is missing");
  }
}

/**
 * `finished` is the only successful terminal state. Scheduling, running,
 * and cancelling stay pending. Every other status fails closed. The
 * operation error string is not part of the safe error.
 *
 * @param {unknown} operation
 * @param {{ projectId: string, branchId: string, endpointId: string }} binding
 * @returns {{ id: string, pending: boolean }}
 */
function readResetOperation(operation, binding) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
    throw new Error("reset operation response is malformed");
  }
  const row = /** @type {Record<string, unknown>} */ (operation);
  if (typeof row.id !== "string" || !OPERATION_ID_RE.test(row.id)) {
    throw new Error("reset operation id is malformed");
  }
  if (row.project_id !== binding.projectId) {
    throw new Error("reset operation project does not match the selected project");
  }
  if (Object.hasOwn(row, "branch_id") && row.branch_id !== binding.branchId) {
    throw new Error("reset operation branch does not match the attested child");
  }
  if (Object.hasOwn(row, "endpoint_id") && row.endpoint_id !== binding.endpointId) {
    throw new Error("reset operation endpoint does not match the attested endpoint");
  }
  if (row.status === "finished") return { id: row.id, pending: false };
  if (typeof row.status === "string" && RESET_OPERATION_PENDING.has(row.status)) {
    return { id: row.id, pending: true };
  }
  throw new Error("reset operation status is not finished");
}

/**
 * @param {{
 *   apiKey: string,
 *   projectId: string,
 *   fetchImpl: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   readyAttempts?: number,
 *   readyDelayMs?: number,
 * }} options
 */
export function createFixedOriginClient(options) {
  const apiKey = options?.apiKey;
  if (typeof apiKey !== "string" || apiKey === "" || CONTROL_RE.test(apiKey)) {
    throw new Error("API key is missing");
  }
  const projectId = encodeId(options.projectId, "project id");
  const fetchImpl = options.fetchImpl;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch implementation is required");
  }
  const sleep = options.sleep ?? delay;
  const readyAttempts = options.readyAttempts ?? READY_ATTEMPTS;
  const readyDelayMs = options.readyDelayMs ?? READY_DELAY_MS;

  /**
   * @param {string} method
   * @param {string} pathAndQuery
   * @param {unknown} [body]
   */
  async function request(method, pathAndQuery, body) {
    if (
      typeof pathAndQuery !== "string" ||
      !pathAndQuery.startsWith("/projects/") ||
      pathAndQuery.includes("://") ||
      pathAndQuery.includes("\\") ||
      CONTROL_RE.test(pathAndQuery)
    ) {
      throw new Error("API path is malformed");
    }
    const url = new URL(`${NEON_API_PREFIX}${pathAndQuery}`, NEON_API_ORIGIN);
    if (url.origin !== NEON_API_ORIGIN) {
      throw new Error("API origin is not the fixed Neon origin");
    }
    /** @type {Record<string, string>} */
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    /** @type {RequestInit} */
    const init = {
      method,
      redirect: "manual",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    /** @type {{ status?: number, text?: () => Promise<string> }} */
    let response;
    try {
      response = await fetchImpl(url, init);
    } catch {
      throw new Error("API request failed");
    }
    const status = Number(response?.status);
    if (status >= 300 && status < 400) {
      throw new Error("API redirect was refused");
    }
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new Error("API status is malformed");
    }
    if (status === 204) return { status, body: null };
    let text = "";
    try {
      text = await readCappedResponseText(response);
    } catch (err) {
      if (err instanceof Error && err.message === "API response is malformed") throw err;
      throw new Error("API response is malformed");
    }
    if (text === "") return { status, body: null };
    // 423 Locked is safe to retry even when the body is not JSON. Parse
    // JSON when it is JSON; do not require it. Every other status still
    // requires JSON so callers can use the body.
    if (status === 423) {
      try {
        return { status, body: JSON.parse(text) };
      } catch {
        return { status, body: null };
      }
    }
    try {
      return { status, body: JSON.parse(text) };
    } catch {
      throw new Error("API response JSON is malformed");
    }
  }

  /**
   * Retry only an explicit HTTP 423. That status means Neon rejected the
   * attempt. Accepted statuses, every other status, and thrown transport
   * errors are not replayed. At most `readyAttempts` requests. Sleep only
   * between attempts.
   *
   * @param {string} method
   * @param {string} pathAndQuery
   */
  async function requestWhileRejected423(method, pathAndQuery) {
    let response = await request(method, pathAndQuery);
    for (let attempt = 1; response.status === 423 && attempt < readyAttempts; attempt += 1) {
      await sleep(readyDelayMs);
      response = await request(method, pathAndQuery);
    }
    return response;
  }

  return {
    /**
     * @param {string | undefined} cursor
     */
    async listBranches(cursor) {
      const query = new URLSearchParams();
      query.set("include_deleted", "false");
      query.set("limit", String(BRANCH_LIST_LIMIT));
      if (cursor != null) {
        if (typeof cursor !== "string") throw new Error("pagination cursor is malformed");
        query.set("cursor", cursor);
      }
      return request("GET", `/projects/${projectId}/branches?${query}`);
    },
    /**
     * @param {{ projectId: string, name: string, parentId: string, expiresAt: string }} spec
     */
    async createBranch(spec) {
      if (spec.projectId !== options.projectId) {
        throw new Error("create project id does not match the selected project");
      }
      encodeBranchId(spec.parentId);
      assertNoRawControlCharacters(spec.name, "branch name");
      assertNoRawControlCharacters(spec.expiresAt, "branch expiry");
      return request("POST", `/projects/${projectId}/branches`, {
        branch: {
          name: spec.name,
          parent_id: spec.parentId,
          expires_at: spec.expiresAt,
        },
        endpoints: [{ type: "read_write" }],
      });
    },
    /**
     * @param {string} branchId
     */
    async getBranch(branchId) {
      const id = encodeBranchId(branchId);
      return request("GET", `/projects/${projectId}/branches/${id}`);
    },
    /**
     * @param {string} branchId
     */
    async getBranchReady(branchId) {
      let last = /** @type {{ status: number, body: unknown } | null} */ (null);
      for (let attempt = 1; attempt <= readyAttempts; attempt += 1) {
        const response = await request("GET", `/projects/${projectId}/branches/${encodeBranchId(branchId)}`);
        last = response;
        if (response.status !== 200) return response;
        const state = /** @type {{ branch?: { current_state?: unknown } }} */ (response.body)?.branch?.current_state;
        if (state === "ready") return response;
        if (attempt === readyAttempts) break;
        await sleep(readyDelayMs);
      }
      if (last && last.status === 200) {
        throw new Error("branch ready poll exhausted");
      }
      return last ?? { status: 0, body: null };
    },
    /**
     * @param {string} branchId
     */
    async listEndpoints(branchId) {
      const id = encodeBranchId(branchId);
      return request("GET", `/projects/${projectId}/branches/${id}/endpoints`);
    },
    /**
     * @param {string} branchId
     */
    async resetPassword(branchId) {
      const id = encodeBranchId(branchId);
      const role = encodeURIComponent(REHEARSAL_ROLE_NAME);
      return requestWhileRejected423(
        "POST",
        `/projects/${projectId}/branches/${id}/roles/${role}/reset_password`,
      );
    },
    /**
     * RoleOperations.operations has no minItems. An empty list has no
     * operation left to finish, so the reset can proceed. A missing list
     * is not an empty list. Pending ids are polled on the fixed origin
     * until `finished`, using the same attempt and delay bounds as branch
     * readiness. Exhausting those attempts is a failure.
     *
     * @param {unknown} body
     * @param {{ projectId: string, branchId: string, endpointId: string }} binding
     */
    async waitForResetOperations(body, binding) {
      if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "operations")) {
        throw new Error("reset operations are missing");
      }
      const operations = /** @type {{ operations?: unknown }} */ (body).operations;
      if (!Array.isArray(operations)) {
        throw new Error("reset operations are malformed");
      }
      /** @type {string[]} */
      const pendingIds = [];
      for (const operation of operations) {
        const read = readResetOperation(operation, binding);
        if (read.pending) pendingIds.push(read.id);
      }
      for (const operationId of pendingIds) {
        let finished = false;
        for (let attempt = 1; attempt <= readyAttempts; attempt += 1) {
          const response = await request(
            "GET",
            `/projects/${projectId}/operations/${encodeURIComponent(operationId)}`,
          );
          if (response.status !== 200) {
            throw new Error(`reset operation status ${statusToken(response.status)}`);
          }
          const payload = response.body;
          if (
            !payload ||
            typeof payload !== "object" ||
            Array.isArray(payload) ||
            !Object.hasOwn(payload, "operation")
          ) {
            throw new Error("reset operation response is malformed");
          }
          const read = readResetOperation(
            /** @type {{ operation?: unknown }} */ (payload).operation,
            binding,
          );
          if (read.id !== operationId) {
            throw new Error("reset operation id changed");
          }
          if (!read.pending) {
            finished = true;
            break;
          }
          if (attempt === readyAttempts) break;
          await sleep(readyDelayMs);
        }
        if (!finished) throw new Error("reset operation poll exhausted");
      }
    },
    /**
     * @param {{ branchId: string, endpointId: string }} spec
     */
    async connectionUri(spec) {
      const query = new URLSearchParams();
      query.set("branch_id", spec.branchId);
      query.set("endpoint_id", spec.endpointId);
      query.set("database_name", REHEARSAL_DATABASE_NAME);
      query.set("role_name", REHEARSAL_ROLE_NAME);
      query.set("pooled", "false");
      return request("GET", `/projects/${projectId}/connection_uri?${query}`);
    },
    /**
     * @param {string} branchId
     */
    async deleteBranch(branchId) {
      const id = encodeBranchId(branchId);
      return requestWhileRejected423("DELETE", `/projects/${projectId}/branches/${id}`);
    },
    /**
     * After an accepted delete, GET until the branch is actually gone.
     * Continue only while the read is HTTP 200. Any other read status
     * returns immediately. Transport errors propagate. This does not
     * issue another DELETE. Sleep only between 200 attempts, never after
     * the last attempt.
     *
     * @param {string} branchId
     */
    async awaitBranchAbsence(branchId) {
      const id = encodeBranchId(branchId);
      const path = `/projects/${projectId}/branches/${id}`;
      /** @type {{ status: number, body: unknown }} */
      let response;
      for (let attempt = 1; attempt <= readyAttempts; attempt += 1) {
        response = await request("GET", path);
        if (response.status !== 200) return response;
        if (attempt === readyAttempts) break;
        await sleep(readyDelayMs);
      }
      return response;
    },
  };
}

/**
 * Count response bytes while reading and cancel once the cap is crossed.
 * `String.length` counts UTF-16 code units, so a body of two-byte UTF-8
 * characters can pass a character cap while exceeding the byte cap.
 * Callers that only expose `text()` still get a byte-length check.
 *
 * @param {{ body?: { getReader?: () => { read: () => Promise<{ done?: boolean, value?: Uint8Array }>, cancel?: () => Promise<void> } }, text?: () => Promise<string> }} response
 * @returns {Promise<string>}
 */
async function readCappedResponseText(response) {
  const body = response?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    /** @type {Uint8Array[]} */
    const chunks = [];
    let total = 0;
    for (;;) {
      let next;
      try {
        next = await reader.read();
      } catch {
        throw new Error("API response is malformed");
      }
      if (next?.done) break;
      const value = next?.value ?? new Uint8Array();
      const size = value.byteLength ?? 0;
      if (!Number.isFinite(size) || size < 0 || total + size > RESPONSE_BYTE_CAP) {
        if (typeof reader.cancel === "function") {
          try {
            await reader.cancel();
          } catch {
            // The cap failure still stands when cancel itself fails.
          }
        }
        throw new Error("API response is malformed");
      }
      total += size;
      if (size > 0) chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(merged);
    } catch {
      throw new Error("API response is malformed");
    }
  }
  if (typeof response?.text !== "function") {
    throw new Error("API response is malformed");
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    throw new Error("API response is malformed");
  }
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > RESPONSE_BYTE_CAP) {
    throw new Error("API response is malformed");
  }
  return text;
}

/**
 * @param {string | number} nowMs
 */
export function rehearsalExpiryTimestamp(nowMs) {
  const when = Number(nowMs);
  if (!Number.isFinite(when)) throw new Error("clock is malformed");
  return new Date(when + CHILD_EXPIRY_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
export function contextFromEnv(env) {
  return {
    eventName: String(env.EVENT_NAME ?? ""),
    repository: String(env.REPOSITORY ?? ""),
    workflowRef: String(env.WORKFLOW_REF ?? ""),
    workflowSha: String(env.WORKFLOW_SHA ?? ""),
    prNumber: String(env.PR_NUMBER ?? ""),
    runId: String(env.RUN_ID ?? ""),
    jobId: String(env.JOB_ID ?? ""),
  };
}

/**
 * Host, database, and role come from the URI authority and path. Query
 * keys that can replace them, including an endpoint selector, are
 * rejected. The caller writes the original string, so a percent-encoded
 * password stays encoded.
 *
 * @param {string} databaseUrl
 * @param {string} endpointHost
 */
function assertAttestedDirectUri(databaseUrl, endpointHost) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("database URL does not match the attested endpoint");
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "postgresql:" && protocol !== "postgres:") {
    throw new Error("database URL does not match the attested endpoint");
  }
  let role = "";
  let database = "";
  try {
    role = decodeURIComponent(parsed.username);
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    throw new Error("database URL does not match the attested endpoint");
  }
  if (role !== REHEARSAL_ROLE_NAME || database !== REHEARSAL_DATABASE_NAME || parsed.pathname.slice(1).includes("/")) {
    throw new Error("database URL does not match the attested endpoint");
  }
  const attested = String(endpointHost ?? "").trim().toLowerCase();
  if (attested === "" || parsed.hostname.toLowerCase() !== attested) {
    throw new Error("database URL does not match the attested endpoint");
  }
  for (const [key, value] of parsed.searchParams) {
    const name = key.toLowerCase();
    if (DIRECT_URI_OVERRIDE_KEYS.has(name)) {
      throw new Error("database URL does not match the attested endpoint");
    }
    if (name === "options" && /(?:endpoint|project|host|hostaddr|user|dbname|database)\s*=/i.test(value)) {
      throw new Error("database URL does not match the attested endpoint");
    }
  }
}

/**
 * Inventory, create, fresh GET, and endpoint binding happen inside
 * `attestRehearsalChildBeforeRoleRotation`. Role reset runs next. The
 * direct URI, masks, env, manifest, and receipt run only after every
 * returned reset operation has finished. `input.branchId` is ignored.
 *
 * @param {{
 *   projectId: string,
 *   installMap: unknown,
 *   prNumber: string | number,
 *   runId: string | number,
 *   context: Record<string, unknown>,
 *   apiKey: string,
 *   fetchImpl: typeof fetch,
 *   githubEnvPath: string,
 *   manifestPath: string,
 *   receiptPath: string,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   readyAttempts?: number,
 *   readyDelayMs?: number,
 *   branchId?: string,
 * }} input
 */
export async function createRehearsalChild(input) {
  const projectId = assertSelectedRehearsalProject(input?.projectId, input?.installMap);
  const expectedName = expectedRehearsalBranchName({
    prNumber: input.prNumber,
    runId: input.runId,
  });
  const expiresAt = rehearsalExpiryTimestamp((input.now ?? Date.now)());
  const api = createFixedOriginClient({
    apiKey: input.apiKey,
    projectId,
    fetchImpl: input.fetchImpl,
    sleep: input.sleep,
    readyAttempts: input.readyAttempts,
    readyDelayMs: input.readyDelayMs,
  });
  const parentState = {
    parentProtected: /** @type {boolean | null} */ (null),
    parentId: /** @type {string | null} */ (null),
    malformed: false,
  };
  const manifest = await attestRehearsalChildBeforeRoleRotation({
    projectId,
    installMap: input.installMap,
    prNumber: input.prNumber,
    runId: input.runId,
    context: input.context,
    client: {
      listBranches: async (cursor) => {
        const response = await api.listBranches(cursor);
        noteParentProtected(response.body, parentState);
        return response;
      },
      createBranch: async (spec) => {
        assertParentProtectedBeforeCreate(parentState, spec.parentId);
        return api.createBranch({
          projectId: spec.projectId,
          name: spec.name,
          parentId: spec.parentId,
          expiresAt,
        });
      },
      getBranch: (branchId) => api.getBranchReady(branchId),
      listEndpoints: (branchId) => api.listEndpoints(branchId),
    },
  });
  if (parentState.malformed || typeof parentState.parentProtected !== "boolean") {
    throw new Error("parent protected flag is missing");
  }
  if (manifest.child.name !== expectedName) {
    throw new Error("manifest child name does not match the expected rehearsal branch");
  }
  console.log(
    `rehearsal-phase=create-attested project=${manifest.projectId} parent=${manifest.parent.id} child=${manifest.child.id} endpoint=${manifest.endpoint.id} host=${manifest.endpoint.host} parentProtected=${parentState.parentProtected}`,
  );
  console.log("expiry is a safety net, not success");
  const reset = await api.resetPassword(manifest.child.id);
  if (reset.status !== 200 && reset.status !== 201) {
    throw new Error(`reset_password status ${statusToken(reset.status)}`);
  }
  await api.waitForResetOperations(reset.body, {
    projectId,
    branchId: manifest.child.id,
    endpointId: manifest.endpoint.id,
  });
  console.log("rehearsal-phase=role-rotated");
  const uriResponse = await api.connectionUri({
    branchId: manifest.child.id,
    endpointId: manifest.endpoint.id,
  });
  if (uriResponse.status !== 200) {
    throw new Error(`connection URI status ${statusToken(uriResponse.status)}`);
  }
  const uri = /** @type {{ uri?: unknown }} */ (uriResponse.body)?.uri;
  if (typeof uri !== "string") {
    throw new Error("connection URI is missing");
  }
  assertNoRawControlCharacters(uri, "database URL");
  assertAttestedDirectUri(uri, String(manifest.endpoint?.host ?? ""));
  writeMasks(uri);
  writeDatabaseUrlEnv(uri, input.githubEnvPath);
  writeJsonReceipt(input.manifestPath, manifest);
  writeJsonReceipt(input.receiptPath, {
    phase: "create",
    projectId: manifest.projectId,
    parentId: manifest.parent.id,
    parentName: manifest.parent.name,
    parentProtected: parentState.parentProtected,
    childId: manifest.child.id,
    childName: manifest.child.name,
    endpointId: manifest.endpoint.id,
    endpointHost: manifest.endpoint.host,
    workflowSha: manifest.workflowSha,
    context: manifest.context,
    roleRotated: true,
    publicationPresent: false,
  });
  return { manifest, roleRotated: true, publicationPresent: false };
}

/**
 * Every inventory row, matched or not, must already be the selected
 * project. A foreign row is not evidence that this namespace is absent.
 *
 * @param {Array<Record<string, unknown>>} rows
 * @param {string} projectId
 */
function assertSelectedProjectInventory(rows, projectId) {
  for (const branch of rows) {
    if (!branch || typeof branch !== "object" || branch.project_id !== projectId) {
      throw new Error("inventory branch project does not match the selected project");
    }
  }
}

/**
 * Unknown is not false. Both flags are required before DELETE. Unused
 * fields on the row are ignored.
 *
 * @param {Record<string, unknown>} target
 * @param {string} projectId
 * @param {string} branchName
 */
function assertSelectedDeleteTarget(target, projectId, branchName) {
  if (target.project_id !== projectId) {
    throw new Error("delete target project does not match the selected project");
  }
  if (target.name !== branchName) {
    throw new Error("delete target name does not match the expected rehearsal branch");
  }
  if (target.default !== false) {
    throw new Error("delete target default flag is not false");
  }
  if (target.protected !== false) {
    throw new Error("delete target protected flag is not false");
  }
}

/**
 * @param {(cursor: string | undefined) => Promise<{ status?: number, body?: unknown }>} listBranches
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function exhaustActiveBranches(listBranches) {
  const { exhaustProjectBranchList } = await import("./neon-rehearsal-cow-guard.mjs");
  return exhaustProjectBranchList(listBranches);
}

/**
 * Complete active inventory, then DELETE, then a bounded GET-only poll
 * until HTTP 404, then a second exhaustive inventory. Continue the poll
 * only while the read is HTTP 200. `input.branchId` is not a delete
 * selector. Optional sleep and readiness bounds match create and default
 * to the client constants. The CLI does not pass them.
 *
 * @param {{
 *   projectId: string,
 *   installMap: unknown,
 *   prNumber: string | number,
 *   runId: string | number,
 *   runAttempt?: string | number,
 *   operation: string,
 *   context: Record<string, unknown>,
 *   apiKey: string,
 *   fetchImpl: typeof fetch,
 *   receiptPath: string,
 *   branchId?: string,
 *   sleep?: (ms: number) => Promise<void>,
 *   readyAttempts?: number,
 *   readyDelayMs?: number,
 * }} input
 */
export async function deleteRehearsalChild(input) {
  const projectId = assertSelectedRehearsalProject(input?.projectId, input?.installMap);
  const branchName = expectedRehearsalBranchName({
    prNumber: input.prNumber,
    runId: input.runId,
    runAttempt: input.runAttempt,
  });
  assertDeleteTarget({
    branchName,
    prNumber: input.prNumber,
    runId: input.runId,
    runAttempt: input.runAttempt,
  });
  const { assertTrustedCaller } = await import("./neon-rehearsal-cow-guard.mjs");
  assertTrustedCaller({
    eventName: String(input.context?.eventName ?? ""),
    workflowRef: String(input.context?.workflowRef ?? ""),
    repository: String(input.context?.repository ?? ""),
    jobId: String(input.context?.jobId ?? ""),
  });
  if (input.operation !== "create" && input.operation !== "delete") {
    throw new Error("operation must be create or delete");
  }
  const api = createFixedOriginClient({
    apiKey: input.apiKey,
    projectId,
    fetchImpl: input.fetchImpl,
    sleep: input.sleep,
    readyAttempts: input.readyAttempts,
    readyDelayMs: input.readyDelayMs,
  });
  const before = await exhaustActiveBranches((cursor) => api.listBranches(cursor));
  assertSelectedProjectInventory(before, projectId);
  const matches = before.filter((branch) => branch.name === branchName);
  if (matches.length > 1) {
    throw new Error("delete target name is ambiguous");
  }
  /** @type {string | null} */
  let childId = null;
  /** @type {number | null} */
  let deleteStatus = null;
  /** @type {number | null} */
  let readbackStatus = null;
  if (matches.length === 1) {
    const target = matches[0];
    assertSelectedDeleteTarget(target, projectId, branchName);
    childId = String(target.id);
    const deleted = await api.deleteBranch(childId);
    deleteStatus = deleted.status;
    if (deleteStatus !== 200 && deleteStatus !== 204 && deleteStatus !== 404) {
      throw new Error(`delete branch status ${statusToken(deleteStatus)}`);
    }
    const readback = await api.awaitBranchAbsence(childId);
    readbackStatus = readback.status;
    if (readbackStatus !== 404) {
      throw new Error(
        readbackStatus === 200
          ? "delete readback did not return HTTP 404"
          : `delete readback status ${statusToken(readbackStatus)}`,
      );
    }
  }
  const after = await exhaustActiveBranches((cursor) => api.listBranches(cursor));
  assertSelectedProjectInventory(after, projectId);
  if (after.some((branch) => branch.name === branchName || (childId != null && branch.id === childId))) {
    throw new Error("delete target is still present");
  }
  const receipt = {
    phase: "delete",
    operation: input.operation,
    projectId,
    childId,
    childName: branchName,
    deleteStatus,
    readbackStatus,
    inventoryAbsent: true,
    result: "absent",
  };
  writeJsonReceipt(input.receiptPath, receipt);
  console.log(
    `rehearsal-phase=delete-absent project=${projectId} child=${childId ?? "none"} name=${branchName} operation=${input.operation}`,
  );
  return receipt;
}

/**
 * @param {unknown} err
 * @param {string} [apiKey]
 */
function publicError(err, apiKey) {
  const raw = err instanceof Error ? err.message : "rehearsal resource command failed";
  let message = raw.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[REDACTED]");
  if (apiKey) message = message.split(apiKey).join("[REDACTED]");
  message = message.replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  return message.slice(0, 300) || "rehearsal resource command failed";
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
function requireEnv(env, key) {
  const value = env[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} is missing`);
  }
  return value;
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
async function cliCreate(env) {
  const installMap = readTrustedInstallMap(import.meta.url);
  await createRehearsalChild({
    projectId: requireEnv(env, "NEON_PROJECT_ID"),
    installMap,
    prNumber: requireEnv(env, "PR_NUMBER"),
    runId: requireEnv(env, "RUN_ID"),
    context: contextFromEnv(env),
    apiKey: requireEnv(env, "NEON_API_KEY"),
    fetchImpl: globalThis.fetch,
    githubEnvPath: requireEnv(env, "GITHUB_ENV"),
    manifestPath: requireEnv(env, "REHEARSAL_MANIFEST_PATH"),
    receiptPath: requireEnv(env, "CREATE_RECEIPT_PATH"),
  });
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
async function cliDelete(env) {
  const installMap = readTrustedInstallMap(import.meta.url);
  await deleteRehearsalChild({
    projectId: requireEnv(env, "NEON_PROJECT_ID"),
    installMap,
    prNumber: requireEnv(env, "PR_NUMBER"),
    runId: requireEnv(env, "RUN_ID"),
    runAttempt: env.RUN_ATTEMPT,
    operation: requireEnv(env, "OPERATION"),
    context: contextFromEnv(env),
    apiKey: requireEnv(env, "NEON_API_KEY"),
    fetchImpl: globalThis.fetch,
    receiptPath: requireEnv(env, "DELETE_RECEIPT_PATH"),
  });
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
function cliPublish(env) {
  publishDatabaseUrl(
    requireEnv(env, "DATABASE_URL"),
    requireEnv(env, "GITHUB_OUTPUT"),
    requireEnv(env, "PUBLISH_RECEIPT_PATH"),
  );
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 */
export async function runResourcesCli(argv, env) {
  assertProductionCliEnv(env);
  if (argv.length !== 3) {
    throw new Error("usage: neon-rehearsal-resources.mjs create|delete|publish");
  }
  const command = argv[2];
  if (command === "create") {
    await cliCreate(env);
    return;
  }
  if (command === "delete") {
    await cliDelete(env);
    return;
  }
  if (command === "publish") {
    cliPublish(env);
    return;
  }
  throw new Error("usage: neon-rehearsal-resources.mjs create|delete|publish");
}

if (isMainModule(import.meta.url)) {
  runResourcesCli(process.argv, process.env).catch((err) => {
    console.error(`::error::${publicError(err, process.env.NEON_API_KEY)}`);
    process.exitCode = 1;
  });
}
