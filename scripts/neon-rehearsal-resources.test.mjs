/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";




/**
 * Paired tests for the rehearsal resource module.
 *
 * The preview project id is the canonical install in the real map,
 * because the CLI reads that file. The production project id in the
 * direct-call fixture is synthetic. Fetch is injected. An unknown
 * request throws. Nothing here is a live Neon or SQL proof.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gunzipSync } from "node:zlib";

import { assertNoLeak, jsonResponse as json, makeTempDir, readInstallMap } from "./rehearsal-test-fixtures.mjs";
import {
  CHILD_EXPIRY_MS,
  NEON_API_ORIGIN,
  RESPONSE_BYTE_CAP,
  assertNoRawControlCharacters,
  assertProductionCliEnv,
  createFixedOriginClient,
  createRehearsalChild,
  deleteRehearsalChild,
  encodePublishedDatabaseUrl,
  escapeWorkflowCommandData,
  publishDatabaseUrl,
  rehearsalExpiryTimestamp,
  runResourcesCli,
  writeDatabaseUrlEnv,
} from "./neon-rehearsal-resources.mjs";

const realInstallMap = readInstallMap(import.meta.url);
const canonicalEntry = Object.values(realInstallMap.installs).find((entry) => entry?.slug === "canonical");
if (!canonicalEntry?.neon?.preview?.projectId) throw new Error("canonical preview project missing");
const PREVIEW = canonicalEntry.neon.preview.projectId;
const PRODUCTION = "prod-project-22222222";
const PARENT_ID = "br-parent-baseline";
const CHILD_ID = "br-child-new";
const OTHER_ID = "br-other-branch";
const FOREIGN_ID = "br-foreign-project";
const ENDPOINT_ID = "ep-rehearsal-child";
const ENDPOINT_HOST = "ep-rehearsal-child.us-east-2.aws.neon.tech";
const PARENT_NAME = "schema-rehearsal-baseline";
const PR = "73";
const RUN = "12345";
const CHILD_NAME = "cow/pr-73-12345";
const WORKFLOW_SHA = "9fe91be0be99074f32636098c8f7a774f636a59d";
const API_KEY = "planted-not-real";
const PASSWORD = "p%0Aassword";
const ROLE_SECRET = "raw-role-password";
const CURSOR_SECRET = "cursor-secret-value";
const LEAK_URI = "postgresql://neondb_owner:leak@evil.example/neondb";
const FINISHED_OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const OPERATION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OPERATION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const URI = `postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb`;
const NOW = 1_700_000_000_000;
const CALLER_REF =
  "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml@refs/heads/main";

const installMap = {
  installs: {
    "fixture-canonical": {
      slug: "canonical",
      neon: {
        preview: { projectId: PREVIEW },
        production: {
          projectId: PRODUCTION,
          endpointFingerprint: PRODUCTION,
        },
      },
    },
  },
};

function context(jobId) {
  return {
    eventName: "pull_request_target",
    repository: "The-AIE/conference-os",
    workflowRef: CALLER_REF,
    workflowSha: WORKFLOW_SHA,
    prNumber: PR,
    runId: RUN,
    jobId,
  };
}

function tempPaths() {
  const tmp = makeTempDir("rehearsal-resource-");
  return {
    dir: tmp.dir,
    githubEnvPath: tmp.path("github.env"),
    githubOutputPath: tmp.path("github.out"),
    manifestPath: tmp.path("manifest.json"),
    receiptPath: tmp.path("receipt.json"),
    cleanup() {
      tmp.cleanup();
    },
  };
}

function page(branches, pagination = { next: null }) {
  return json({ branches, pagination });
}

function parent(overrides = {}) {
  return {
    id: PARENT_ID,
    project_id: PREVIEW,
    name: PARENT_NAME,
    default: false,
    protected: true,
    ...overrides,
  };
}

function child(overrides = {}) {
  return {
    id: CHILD_ID,
    project_id: PREVIEW,
    parent_id: PARENT_ID,
    name: CHILD_NAME,
    default: false,
    protected: false,
    current_state: "ready",
    ...overrides,
  };
}

function endpoint(overrides = {}) {
  return {
    id: ENDPOINT_ID,
    host: ENDPOINT_HOST,
    project_id: PREVIEW,
    branch_id: CHILD_ID,
    type: "read_write",
    ...overrides,
  };
}

function looseSibling() {
  return {
    id: OTHER_ID,
    project_id: PREVIEW,
    name: "docs",
    avatar_url: "https://example.test/avatar.png",
    connection_uri: "postgresql://should-not-be-scanned.example/neondb",
  };
}

function recordedFetch(handler) {
  const calls = [];
  let realFetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    realFetches += 1;
    throw new Error("real fetch called");
  };
  const fetchImpl = async (url, init = {}) => {
    const parsed = url instanceof URL ? url : new URL(String(url));
    const method = String(init.method ?? "GET");
    calls.push({ url: parsed, method, init });
    if (parsed.origin !== NEON_API_ORIGIN) {
      throw new Error("unexpected fake request origin");
    }
    const response = await handler(parsed, init, calls);
    if (!response) {
      throw new Error(`unexpected fake request ${method} ${parsed.pathname}`);
    }
    return response;
  };
  return {
    fetchImpl,
    calls,
    realFetches: () => realFetches,
    restore() {
      globalThis.fetch = previous;
    },
  };
}

function counts(calls) {
  const seen = { creates: 0, deletes: 0, rotates: 0, uris: 0, lists: 0, gets: 0, endpoints: 0 };
  for (const call of calls) {
    const path = call.url.pathname;
    if (call.method === "GET" && path.endsWith("/branches")) seen.lists += 1;
    else if (call.method === "POST" && path.endsWith("/branches")) seen.creates += 1;
    else if (call.method === "DELETE") seen.deletes += 1;
    else if (path.endsWith("/reset_password")) seen.rotates += 1;
    else if (path.endsWith("/connection_uri")) seen.uris += 1;
    else if (path.endsWith("/endpoints")) seen.endpoints += 1;
    else if (call.method === "GET") seen.gets += 1;
  }
  return seen;
}

function assertNoSecrets(text) {
  assertNoLeak(text, [PASSWORD, API_KEY, "should-not-be-scanned"]);
}

function assertTransport(call) {
  assert.equal(call.url.origin, NEON_API_ORIGIN);
  assert.equal(call.url.pathname.startsWith("/api/v2/projects/"), true);
  assert.equal(call.init.redirect, "manual");
  assert.equal(call.init.headers.Authorization, `Bearer ${API_KEY}`);
  assert.equal(typeof call.init.signal, "object");
}

function createInput(fetchImpl, paths, overrides = {}) {
  return {
    projectId: PREVIEW,
    installMap,
    prNumber: PR,
    runId: RUN,
    context: context("provision"),
    apiKey: API_KEY,
    fetchImpl,
    githubEnvPath: paths.githubEnvPath,
    manifestPath: paths.manifestPath,
    receiptPath: paths.receiptPath,
    sleep: async () => {},
    now: () => NOW,
    readyAttempts: 3,
    readyDelayMs: 0,
    branchId: "br-attacker-supplied",
    ...overrides,
  };
}

function deleteInput(fetchImpl, paths, overrides = {}) {
  return {
    projectId: PREVIEW,
    installMap,
    prNumber: PR,
    runId: RUN,
    operation: "create",
    context: context("cleanup"),
    apiKey: API_KEY,
    fetchImpl,
    receiptPath: paths.receiptPath,
    branchId: "br-attacker-supplied",
    ...overrides,
  };
}

async function captureStdout(fn) {
  const chunks = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, encoding, cb) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    const done = typeof encoding === "function" ? encoding : cb;
    if (typeof done === "function") done();
    return true;
  };
  try {
    const result = await fn();
    return { result, stdout: chunks.join("") };
  } finally {
    process.stdout.write = original;
  }
}

function resetOperation(overrides = {}, omit = []) {
  const operation = {
    id: FINISHED_OPERATION_ID,
    project_id: PREVIEW,
    branch_id: CHILD_ID,
    endpoint_id: ENDPOINT_ID,
    action: "apply_config",
    status: "finished",
    failures_count: 0,
    created_at: "2022-12-03T12:58:18Z",
    updated_at: "2022-12-03T12:58:18Z",
    total_duration_ms: 0,
    ...overrides,
  };
  for (const key of omit) delete operation[key];
  return operation;
}

function resetOperationsBody(operations, roleOverrides = {}) {
  return {
    role: {
      branch_id: CHILD_ID,
      name: "neondb_owner",
      protected: false,
      created_at: "2022-12-03T12:39:39Z",
      updated_at: "2022-12-03T12:58:18Z",
      ...roleOverrides,
    },
    operations,
  };
}

function pollCalls(calls) {
  return calls.filter((call) => call.method === "GET" && call.url.pathname.includes("/operations/"));
}

function assertSafeText(text, name) {
  assertNoLeak(text, [ROLE_SECRET, CURSOR_SECRET, API_KEY, PASSWORD, "evil.example"], name);
}

async function captureSettled(fn) {
  const chunks = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, encoding, cb) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    const done = typeof encoding === "function" ? encoding : cb;
    if (typeof done === "function") done();
    return true;
  };
  try {
    const result = await fn();
    return { result, stdout: chunks.join(""), error: null };
  } catch (error) {
    return { result: null, stdout: chunks.join(""), error };
  } finally {
    process.stdout.write = original;
  }
}

function roleWaitScript({
  resetStatus = 200,
  resetStatuses,
  resetThrowAt,
  resetBody,
  polls = {},
  uri = URI,
  uriStatus = 200,
}) {
  const seen = new Map();
  let resets = 0;
  return async (url, init) => {
    const method = String(init.method ?? "GET");
    if (method === "GET" && url.pathname.endsWith("/branches")) return page([parent()]);
    if (method === "POST" && url.pathname.endsWith("/branches")) return json({ branch: child() }, 201);
    if (method === "GET" && url.pathname.endsWith("/endpoints")) return json({ endpoints: [endpoint()] });
    if (method === "POST" && url.pathname.endsWith("/reset_password")) {
      resets += 1;
      if (resetThrowAt === resets) throw new Error(`${LEAK_URI} ${API_KEY}`);
      const status = Array.isArray(resetStatuses)
        ? resetStatuses[Math.min(resets - 1, resetStatuses.length - 1)]
        : resetStatus;
      return json(resetBody, status);
    }
    if (url.pathname.includes("/operations/")) {
      const id = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
      const script = polls[id];
      if (!script) throw new Error(`unexpected operation poll ${id}`);
      const index = seen.get(id) ?? 0;
      seen.set(id, index + 1);
      const step = script[Math.min(index, script.length - 1)];
      if (typeof step === "function") return step();
      if (step instanceof Response) return step;
      return json({ operation: step });
    }
    if (method === "GET" && url.pathname.endsWith("/connection_uri")) return json({ uri }, uriStatus);
    if (method === "GET" && url.pathname.includes("/branches/")) return json({ branch: child() });
    throw new Error(`unexpected fake request ${method} ${url.pathname}`);
  };
}

function scriptCreate({ pages, created, fetched, endpoints, resetStatus = 200, uri = URI, uriStatus = 200 }) {
  let lists = 0;
  let gets = 0;
  return async (url, init) => {
    const method = String(init.method ?? "GET");
    if (method === "GET" && url.pathname.endsWith("/branches")) {
      const item = pages[lists++];
      if (!item) throw new Error("unexpected fake request list");
      return item;
    }
    if (method === "POST" && url.pathname.endsWith("/branches")) return created;
    if (method === "GET" && url.pathname.endsWith("/endpoints")) return endpoints;
    if (method === "POST" && url.pathname.endsWith("/reset_password")) {
      return json(resetOperationsBody([resetOperation()], { password: ROLE_SECRET }), resetStatus);
    }
    if (method === "GET" && url.pathname.endsWith("/connection_uri")) return json({ uri }, uriStatus);
    if (method === "GET" && url.pathname.includes("/branches/")) {
      const item = Array.isArray(fetched) ? fetched[gets++] : fetched;
      if (!item) throw new Error("unexpected fake request get");
      return item;
    }
    throw new Error(`unexpected fake request ${method} ${url.pathname}`);
  };
}

function scriptPages(listPages, extras = {}) {
  let lists = 0;
  return async (url, init) => {
    const method = String(init.method ?? "GET");
    if (method === "GET" && url.pathname.endsWith("/branches")) {
      const item = listPages[lists++];
      if (!item) throw new Error("unexpected fake request list");
      return item;
    }
    if (method === "DELETE") {
      return extras.onDelete ? extras.onDelete(url, init) : new Response(null, { status: 204 });
    }
    if (method === "GET") {
      return extras.onReadback ? extras.onReadback(url, init) : new Response(null, { status: 404 });
    }
    throw new Error(`unexpected fake request ${method} ${url.pathname}`);
  };
}

function scriptBoundedDelete({ listPages, deleteStatuses = [204], readStatuses = [404], deleteThrowAt }) {
  let lists = 0;
  let deletes = 0;
  let reads = 0;
  return async (url, init) => {
    const method = String(init.method ?? "GET");
    if (method === "GET" && url.pathname.endsWith("/branches")) {
      const item = listPages[lists++];
      if (!item) throw new Error("unexpected fake request list");
      return item;
    }
    if (method === "DELETE") {
      deletes += 1;
      if (deleteThrowAt === deletes) throw new Error("socket down");
      const status = deleteStatuses[Math.min(deletes - 1, deleteStatuses.length - 1)];
      if (status === "423-text") {
        return new Response("Locked", { status: 423, headers: { "content-type": "text/plain" } });
      }
      if (status === 204 || status === 404) return new Response(null, { status });
      return json({ message: "status" }, status);
    }
    if (method === "GET" && url.pathname === `/api/v2/projects/${PREVIEW}/branches/${CHILD_ID}`) {
      const status = readStatuses[Math.min(reads, readStatuses.length - 1)];
      reads += 1;
      if (status === "throw") throw new Error("read socket down");
      if (status === 404) return new Response(null, { status: 404 });
      return json({ branch: { id: CHILD_ID, name: CHILD_NAME } }, status);
    }
    throw new Error(`unexpected fake request ${method} ${url.pathname}`);
  };
}

describe("neon-rehearsal-resources", { concurrency: false }, () => {
  test("module imports stay builtin plus the guard and is-main", () => {
    const source = readFileSync(new URL("./neon-rehearsal-resources.mjs", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/(?:from\s+|import\()\s*["']([^"']+)["']/g)].map((match) => match[1]);
    assert.equal(specifiers.length > 0, true);
    for (const specifier of specifiers) {
      assert.equal(specifier.startsWith("node:") || specifier.startsWith("./"), true);
    }
    assert.equal(source.includes("fetchImpl: globalThis.fetch"), true);
    assert.equal(source.includes("localhost"), false);
    assert.equal(source.includes("127.0.0.1"), false);
    assert.equal(source.includes("REHEARSAL_TEST_MODE"), true);
  });

  test("six hour expiry is a safety-net timestamp", () => {
    assert.equal(CHILD_EXPIRY_MS, 6 * 60 * 60 * 1000);
    assert.equal(rehearsalExpiryTimestamp(0), "1970-01-01T06:00:00Z");
    assert.equal(rehearsalExpiryTimestamp(NOW), rehearsalExpiryTimestamp(NOW));
    assert.equal(rehearsalExpiryTimestamp(NOW).endsWith("Z"), true);
    assert.equal(rehearsalExpiryTimestamp(NOW).includes("."), false);
  });

  test("positive paginated create reaches role and URI only after attestation", async () => {
    const paths = tempPaths();
    const sleeps = [];
    const ready = child();
    const notReady = child({ current_state: "init" });
    const recorded = recordedFetch(scriptCreate({
      pages: [
        page([looseSibling()], { next: "opaque/cursor+1", total: 99 }),
        page([parent()], { next: null, sort_by: "updated_at" }),
      ],
      created: json({ branch: child(), connection_uris: [{ uri: URI }] }, 201),
      fetched: [json({ branch: notReady }), json({ branch: ready })],
      endpoints: json({
        endpoints: [{ ...endpoint(), type: "read_only" }, endpoint()],
        pagination: { next: "" },
      }),
    }));
    try {
      const { result, stdout } = await captureStdout(() => createRehearsalChild(createInput(
        recorded.fetchImpl,
        paths,
        { sleep: async (ms) => sleeps.push(ms) },
      )));
      const seen = counts(recorded.calls);
      assert.deepEqual(seen, { creates: 1, deletes: 0, rotates: 1, uris: 1, lists: 2, gets: 2, endpoints: 1 });
      assert.deepEqual(sleeps, [0]);
      assert.equal(recorded.realFetches(), 0);
      for (const call of recorded.calls) assertTransport(call);
      assert.deepEqual(recorded.calls.map((call) => `${call.method} ${call.url.pathname}`), [
        `GET /api/v2/projects/${PREVIEW}/branches`,
        `GET /api/v2/projects/${PREVIEW}/branches`,
        `POST /api/v2/projects/${PREVIEW}/branches`,
        `GET /api/v2/projects/${PREVIEW}/branches/br-child-new`,
        `GET /api/v2/projects/${PREVIEW}/branches/br-child-new`,
        `GET /api/v2/projects/${PREVIEW}/branches/br-child-new/endpoints`,
        `POST /api/v2/projects/${PREVIEW}/branches/br-child-new/roles/neondb_owner/reset_password`,
        `GET /api/v2/projects/${PREVIEW}/connection_uri`,
      ]);
      assert.equal(recorded.calls.some((call) => call.url.pathname.includes("/operations/")), false);
      assert.equal(recorded.calls[0].url.searchParams.get("include_deleted"), "false");
      assert.equal(recorded.calls[0].url.searchParams.get("limit"), "100");
      assert.equal(recorded.calls[0].url.searchParams.get("cursor"), null);
      assert.equal(recorded.calls[1].url.searchParams.get("cursor"), "opaque/cursor+1");
      assert.equal(recorded.calls.some((call) => call.url.pathname.includes("br-attacker-supplied")), false);
      const createdBody = JSON.parse(String(recorded.calls[2].init.body));
      assert.deepEqual(createdBody, {
        branch: {
          name: CHILD_NAME,
          parent_id: PARENT_ID,
          expires_at: rehearsalExpiryTimestamp(NOW),
        },
        endpoints: [{ type: "read_write" }],
      });
      assert.equal(createdBody.branch.expires_at, "2023-11-15T04:13:20Z");
      const uriCall = recorded.calls[7];
      assert.equal(uriCall.url.searchParams.get("database_name"), "neondb");
      assert.equal(uriCall.url.searchParams.get("role_name"), "neondb_owner");
      assert.equal(uriCall.url.searchParams.get("pooled"), "false");
      assert.equal(uriCall.url.searchParams.get("branch_id"), CHILD_ID);
      assert.equal(uriCall.url.searchParams.get("endpoint_id"), ENDPOINT_ID);
      assert.equal(result.roleRotated, true);
      assert.equal(result.publicationPresent, false);
      const envText = readFileSync(paths.githubEnvPath, "utf8");
      assert.equal(envText, `DATABASE_URL=${URI}\n`);
      assert.equal(envText.split("\n").length, 2);
      assert.equal(envText.split("=").length, 2);
      const receiptText = readFileSync(paths.receiptPath, "utf8");
      const manifestText = readFileSync(paths.manifestPath, "utf8");
      assertNoSecrets(receiptText);
      assertNoSecrets(manifestText);
      assert.equal(receiptText.includes(ROLE_SECRET), false);
      assert.equal(manifestText.includes(ROLE_SECRET), false);
      assert.equal(stdout.includes(ROLE_SECRET), false);
      const progress = stdout.split("\n").filter((line) => !line.startsWith("::add-mask::")).join("\n");
      assertNoSecrets(progress);
      assert.equal(stdout.includes("expiry is a safety net, not success"), true);
      assert.equal(stdout.includes("::error::"), false);
      const masks = stdout.split("\n").filter((line) => line.startsWith("::"));
      assert.deepEqual(masks, [
        `::add-mask::${escapeWorkflowCommandData(URI)}`,
        `::add-mask::${escapeWorkflowCommandData(PASSWORD)}`,
      ]);
      assert.equal(masks[1], "::add-mask::p%250Aassword");
      const receipt = JSON.parse(receiptText);
      assert.equal(receipt.publicationPresent, false);
      assert.equal(receipt.roleRotated, true);
      assert.equal(receipt.parentProtected, true);
      assert.equal(Object.hasOwn(receipt, "expires_at"), false);
      assert.equal(readdirSync(paths.dir).includes("github.out"), false);
      assert.deepEqual(JSON.parse(manifestText), {
        projectId: PREVIEW,
        parent: { id: PARENT_ID, name: PARENT_NAME },
        child: { id: CHILD_ID, name: CHILD_NAME },
        endpoint: { id: ENDPOINT_ID, host: ENDPOINT_HOST },
        workflowSha: WORKFLOW_SHA,
        context: context("provision"),
      });
    } finally {
      recorded.restore();
      paths.cleanup();
    }
  });

  test("parent protected false is explicit metadata and may create", async () => {
    const paths = tempPaths();
    const recorded = recordedFetch(scriptCreate({
      pages: [page([parent({ protected: false })])],
      created: json({ message: "stop" }, 500),
      fetched: json({}),
      endpoints: json({}),
    }));
    try {
      await assert.rejects(
        () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
        /create branch status 500/,
      );
      const seen = counts(recorded.calls);
      assert.equal(seen.creates, 1);
      assert.equal(seen.rotates, 0);
      assert.equal(seen.uris, 0);
      assert.equal(recorded.realFetches(), 0);
    } finally {
      recorded.restore();
      paths.cleanup();
    }
  });

  test("missing parent protected does not create or rotate", async () => {
    const paths = tempPaths();
    const row = parent();
    delete row.protected;
    const recorded = recordedFetch(scriptCreate({
      pages: [page([row])],
      created: json({ branch: child() }, 201),
      fetched: json({ branch: child() }),
      endpoints: json({ endpoints: [endpoint()] }),
    }));
    try {
      await assert.rejects(
        () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
        /create branch failed/,
      );
      const seen = counts(recorded.calls);
      assert.equal(seen.lists, 1);
      assert.equal(seen.creates, 0);
      assert.equal(seen.rotates, 0);
      assert.equal(seen.uris, 0);
      assert.equal(existsSync(paths.receiptPath), false);
      assert.equal(existsSync(paths.githubEnvPath), false);
      assert.equal(recorded.realFetches(), 0);
    } finally {
      recorded.restore();
      paths.cleanup();
    }
  });

  test("malformed, incomplete, looped, and wrong pre-create inventory does not mutate", async () => {
    const cases = [
      {
        name: "non-boolean protected",
        pages: [page([parent({ protected: "true" })])],
        pattern: /malformed/,
      },
      {
        name: "ambiguous parent",
        pages: [page([parent(), parent({ id: "br-parent-other" })])],
        pattern: /ambiguous/,
      },
      {
        name: "preexisting child",
        pages: [page([parent(), child()])],
        pattern: /already in the inventory/,
      },
      {
        name: "wrong parent project",
        pages: [page([parent({ project_id: PRODUCTION })])],
        pattern: /selected project/,
      },
      {
        name: "foreign row beside a valid parent",
        pages: [page([parent(), { id: FOREIGN_ID, project_id: PRODUCTION, name: "unrelated", default: false, protected: false }])],
        pattern: /selected project/,
      },
      {
        name: "malformed page",
        pages: [json({ branches: [{ name: PARENT_NAME }] })],
        pattern: /malformed/,
      },
      {
        name: "incomplete second page",
        pages: [
          page([parent()], { next: "cursor-2" }),
          json({ message: `postgresql://secret@h/${PASSWORD}` }, 503),
        ],
        pattern: /branch list page status 503/,
      },
      {
        name: "repeated cursor",
        pages: [
          page([parent()], { next: "again" }),
          page([parent({ id: "br-parent-other" })], { next: "again" }),
        ],
        pattern: /pagination cursor repeated/,
      },
      {
        name: "duplicate id",
        pages: [
          page([parent()], { next: "cursor-2" }),
          page([parent()]),
        ],
        pattern: /duplicate branch id/,
      },
      {
        name: "http error",
        pages: [json({ message: "postgresql://nope.example/db" }, 401)],
        pattern: /branch list page status 401/,
      },
      {
        name: "malformed json",
        pages: [new Response("not-json", { status: 200 })],
        pattern: /branch list page failed/,
      },
      {
        name: "redirect",
        pages: [new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } })],
        pattern: /branch list page failed/,
      },
    ];
    for (const item of cases) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptCreate({
        pages: item.pages,
        created: json({ branch: child() }, 201),
        fetched: json({ branch: child() }),
        endpoints: json({ endpoints: [endpoint()] }),
      }));
      try {
        await assert.rejects(
          () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
          (err) => {
            assert.match(err.message, item.pattern, item.name);
            assert.equal(err.message.includes(PASSWORD), false, item.name);
            assert.equal(/postgres(?:ql)?:\/\//i.test(err.message), false, item.name);
            assert.equal(err.message.includes("evil.example"), false, item.name);
            return true;
          },
        );
        const seen = counts(recorded.calls);
        assert.equal(seen.creates, 0, item.name);
        assert.equal(seen.rotates, 0, item.name);
        assert.equal(seen.uris, 0, item.name);
        assert.equal(seen.endpoints, 0, item.name);
        assert.equal(recorded.realFetches(), 0, item.name);
        if (item.name === "redirect") {
          assert.equal(recorded.calls.length, 1, item.name);
          assert.equal(recorded.calls[0].init.redirect, "manual");
        }
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }
  });

  test("create and fresh GET disagreements do not rotate or publish", async () => {
    const cases = [
      {
        name: "get B vs create A",
        created: child(),
        fetched: child({ id: "br-child-other" }),
        pattern: /disagree on id/,
      },
      {
        name: "wrong name",
        created: child({ name: "cow/pr-73-99999" }),
        fetched: child({ name: "cow/pr-73-99999" }),
        pattern: /name does not match/,
      },
      {
        name: "wrong project",
        created: child({ project_id: PRODUCTION }),
        fetched: child({ project_id: PRODUCTION }),
        pattern: /project_id/,
      },
      {
        name: "wrong parent",
        created: child({ parent_id: "br-wrong-parent" }),
        fetched: child({ parent_id: "br-wrong-parent" }),
        pattern: /parent_id/,
      },
      {
        name: "default",
        created: child({ default: true }),
        fetched: child({ default: true }),
        pattern: /default must be false/,
      },
      {
        name: "protected",
        created: child({ protected: true }),
        fetched: child({ protected: true }),
        pattern: /protected must be false/,
      },
    ];
    for (const item of cases) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptCreate({
        pages: [page([parent()])],
        created: json({ branch: item.created, connection_uris: [{ uri: URI }] }, 201),
        fetched: json({ branch: item.fetched }),
        endpoints: json({ endpoints: [endpoint()] }),
      }));
      try {
        await assert.rejects(
          () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
          item.pattern,
        );
        const seen = counts(recorded.calls);
        assert.equal(seen.creates, 1, item.name);
        assert.equal(seen.gets, 1, item.name);
        assert.equal(seen.endpoints, 0, item.name);
        assert.equal(seen.rotates, 0, item.name);
        assert.equal(seen.uris, 0, item.name);
        assert.equal(existsSync(paths.githubEnvPath), false, item.name);
        assert.equal(existsSync(paths.receiptPath), false, item.name);
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }
  });

  test("bad endpoint, exhausted ready poll, and bad role or URI do not publish", async () => {
    const paths = tempPaths();
    const endpointCases = [
      {
        name: "foreign endpoint project",
        endpoints: json({ endpoints: [endpoint({ project_id: PRODUCTION })] }),
        pattern: /endpoint project/,
        rotates: 0,
        uris: 0,
      },
      {
        name: "partial endpoint list",
        endpoints: json({ endpoints: [endpoint()], pagination: { next: "more" } }),
        pattern: /partial endpoint/,
        rotates: 0,
        uris: 0,
      },
      {
        name: "production fingerprint",
        endpoints: json({
          endpoints: [endpoint({ host: `ep-rehearsal-child.${PRODUCTION}.neon.tech` })],
        }),
        pattern: /production fingerprint/,
        rotates: 0,
        uris: 0,
      },
    ];
    for (const item of endpointCases) {
      const recorded = recordedFetch(scriptCreate({
        pages: [page([parent()])],
        created: json({ branch: child() }, 201),
        fetched: json({ branch: child() }),
        endpoints: item.endpoints,
      }));
      try {
        await assert.rejects(
          () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
          item.pattern,
        );
        const seen = counts(recorded.calls);
        assert.equal(seen.creates, 1, item.name);
        assert.equal(seen.endpoints, 1, item.name);
        assert.equal(seen.rotates, item.rotates, item.name);
        assert.equal(seen.uris, item.uris, item.name);
        assert.equal(existsSync(paths.githubEnvPath), false, item.name);
      } finally {
        recorded.restore();
      }
    }

    const polling = recordedFetch(scriptCreate({
      pages: [page([parent()])],
      created: json({ branch: child() }, 201),
      fetched: [json({ branch: child({ current_state: "init" }) }), json({ branch: child({ current_state: "init" }) })],
      endpoints: json({ endpoints: [endpoint()] }),
    }));
    try {
      await assert.rejects(
        () => createRehearsalChild(createInput(polling.fetchImpl, paths, { readyAttempts: 2 })),
        /get branch failed/,
      );
      const seen = counts(polling.calls);
      assert.equal(seen.creates, 1);
      assert.equal(seen.gets, 2);
      assert.equal(seen.rotates, 0);
    } finally {
      polling.restore();
    }

    const reset = recordedFetch(scriptCreate({
      pages: [page([parent()])],
      created: json({ branch: child() }, 201),
      fetched: json({ branch: child() }),
      endpoints: json({ endpoints: [endpoint()] }),
      resetStatus: 500,
    }));
    try {
      await assert.rejects(
        () => createRehearsalChild(createInput(reset.fetchImpl, paths)),
        /reset_password status 500/,
      );
      const seen = counts(reset.calls);
      assert.equal(seen.rotates, 1);
      assert.equal(seen.uris, 0);
      assert.equal(existsSync(paths.githubEnvPath), false);
    } finally {
      reset.restore();
    }

    const uriStatus = recordedFetch(scriptCreate({
      pages: [page([parent()])],
      created: json({ branch: child() }, 201),
      fetched: json({ branch: child() }),
      endpoints: json({ endpoints: [endpoint()] }),
      uri: `postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb`,
      uriStatus: 500,
    }));
    try {
      await assert.rejects(
        () => createRehearsalChild(createInput(uriStatus.fetchImpl, paths)),
        (err) => {
          assert.match(err.message, /connection URI status 500/);
          assert.equal(err.message.includes(PASSWORD), false);
          return true;
        },
      );
      assert.equal(counts(uriStatus.calls).uris, 1);
      assert.equal(existsSync(paths.githubEnvPath), false);
    } finally {
      uriStatus.restore();
    }
    paths.cleanup();
  });

  test("a URI with a newline or workflow command does not bind env or output", async () => {
    const paths = tempPaths();
    const injected = `postgresql://neondb_owner:secret@${ENDPOINT_HOST}/neondb\nEVIL=1\n::error::owned`;
    const recorded = recordedFetch(scriptCreate({
      pages: [page([parent()])],
      created: json({ branch: child() }, 201),
      fetched: json({ branch: child() }),
      endpoints: json({ endpoints: [endpoint()] }),
      uri: injected,
    }));
    try {
      const { stdout } = await captureStdout(() => assert.rejects(
        () => createRehearsalChild(createInput(recorded.fetchImpl, paths)),
        /control character/,
      ));
      assert.equal(counts(recorded.calls).rotates, 1);
      assert.equal(counts(recorded.calls).uris, 1);
      assert.equal(existsSync(paths.githubEnvPath), false);
      assert.equal(existsSync(paths.receiptPath), false);
      assert.equal(stdout.includes("EVIL=1"), false);
      assert.equal(stdout.includes("::error::owned"), false);
      assert.equal(stdout.includes("::add-mask::"), false);
    } finally {
      recorded.restore();
      paths.cleanup();
    }
  });

  test("returned URI must match the attested endpoint before masks or DATABASE_URL", async () => {
    const encodedPassword = "p%40ss%2Fword";
    const accepted = `postgresql://neondb_owner:${encodedPassword}@${ENDPOINT_HOST}/neondb?sslmode=require`;
    const rejected = [
      `postgresql://neondb_owner:${encodedPassword}@evil.example/neondb`,
      `postgresql://neondb_owner:${encodedPassword}@${ENDPOINT_HOST}/neondb?host=evil.example`,
      `postgresql://neondb_owner:${encodedPassword}@${ENDPOINT_HOST}/neondb?user=other`,
      `postgresql://attacker:${encodedPassword}@${ENDPOINT_HOST}/neondb?user=neondb_owner`,
      `postgresql://neondb_owner:${encodedPassword}@${ENDPOINT_HOST}/neondb?dbname=postgres`,
      `postgresql://neondb_owner:${encodedPassword}@${ENDPOINT_HOST}/neondb?options=${encodeURIComponent("endpoint=ep-foreign")}`,
    ];

    async function run(uri) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptCreate({
        pages: [page([parent()])],
        created: json({ branch: child() }, 201),
        fetched: json({ branch: child() }),
        endpoints: json({ endpoints: [endpoint()] }),
        uri,
      }));
      try {
        const settled = await captureSettled(() => createRehearsalChild(createInput(recorded.fetchImpl, paths)));
        return {
          settled,
          env: existsSync(paths.githubEnvPath) ? readFileSync(paths.githubEnvPath, "utf8") : "",
          receipt: existsSync(paths.receiptPath),
          manifest: existsSync(paths.manifestPath),
          uris: counts(recorded.calls).uris,
        };
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }

    const ok = await run(accepted);
    assert.equal(ok.settled.error, null);
    assert.equal(ok.env, `DATABASE_URL=${accepted}\n`);
    assert.equal(ok.env.includes(encodedPassword), true);
    assert.equal(ok.receipt, true);
    assert.equal(ok.manifest, true);
    assert.equal(ok.uris, 1);
    assert.match(ok.settled.stdout, /::add-mask::/);

    for (const uri of rejected) {
      const outcome = await run(uri);
      assert.ok(outcome.settled.error, uri);
      assert.match(outcome.settled.error.message, /database URL does not match the attested endpoint/);
      assert.equal(outcome.settled.error.message.includes(encodedPassword), false, uri);
      assert.equal(outcome.settled.stdout.includes("::add-mask::"), false, uri);
      assert.equal(outcome.env, "", uri);
      assert.equal(outcome.receipt, false, uri);
      assert.equal(outcome.manifest, false, uri);
      assert.equal(outcome.uris, 1, uri);
    }
  });

  test("writer functions reject control characters and escape mask data", () => {
    const paths = tempPaths();
    try {
      assert.equal(escapeWorkflowCommandData("%0A"), "%250A");
      assert.equal(escapeWorkflowCommandData("%\r\n"), "%25%0D%0A");
      assert.equal(escapeWorkflowCommandData("100%"), "100%25");
      for (const bad of ["\n", "\r", "\u0000", "\u001b", "\u2028", "\u2029"]) {
        const evil = `postgresql://neondb_owner:pw${bad}x@${ENDPOINT_HOST}/neondb`;
        assert.throws(() => writeDatabaseUrlEnv(evil, paths.githubEnvPath), /control character/);
        assert.throws(() => publishDatabaseUrl(evil, paths.githubOutputPath, paths.receiptPath), /control character/);
        assert.throws(() => assertNoRawControlCharacters(evil, "database URL"), /control character/);
        assert.equal(existsSync(paths.githubEnvPath), false);
        assert.equal(existsSync(paths.githubOutputPath), false);
      }
      const command = `postgresql://neondb_owner:pw@${ENDPOINT_HOST}/neondb\nEVIL=1\n::set-output name=x::1`;
      assert.throws(() => writeDatabaseUrlEnv(command, paths.githubEnvPath), /control character/);
      assert.equal(existsSync(paths.githubEnvPath), false);
      writeDatabaseUrlEnv(URI, paths.githubEnvPath);
      assert.equal(readFileSync(paths.githubEnvPath, "utf8"), `DATABASE_URL=${URI}\n`);
      const encoded = encodePublishedDatabaseUrl(URI);
      assert.equal(/postgres(?:ql)?:\/\//i.test(encoded), false);
      assert.equal(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"), URI);
      publishDatabaseUrl(URI, paths.githubOutputPath, paths.receiptPath);
      const output = readFileSync(paths.githubOutputPath, "utf8");
      assert.match(output, /^database_url=[A-Za-z0-9+/=]+\n$/);
      assert.equal(/postgres(?:ql)?:\/\//i.test(output), false);
      assert.equal(output.includes(PASSWORD), false);
      assert.equal(output.split("\n").length, 2);
      const receipt = readFileSync(paths.receiptPath, "utf8");
      assert.equal(receipt, "{\"phase\":\"publish\",\"publicationPresent\":true}\n");
      assertNoSecrets(receipt);
      assert.throws(() => writeDatabaseUrlEnv(URI, `bad\npath`), /GITHUB_ENV path/);
    } finally {
      paths.cleanup();
    }
  });

  test("fixed-origin client refuses redirects, bad JSON, and unknown paths without a second request", async () => {
    const redirect = recordedFetch(async () => new Response(null, {
      status: 302,
      headers: { Location: "https://evil.example/steal" },
    }));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: redirect.fetchImpl,
      });
      await assert.rejects(() => api.listBranches(undefined), /API redirect was refused/);
      assert.equal(redirect.calls.length, 1);
      assert.equal(redirect.calls[0].init.redirect, "manual");
      assert.equal(redirect.realFetches(), 0);
    } finally {
      redirect.restore();
    }

    const badJson = recordedFetch(async () => new Response("not-json{postgres://x", { status: 200 }));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: badJson.fetchImpl,
      });
      await assert.rejects(() => api.listBranches(undefined), (err) => {
        assert.match(err.message, /API response JSON is malformed/);
        assert.equal(err.message.includes("postgres"), false);
        return true;
      });
    } finally {
      badJson.restore();
    }

    const network = recordedFetch(async () => {
      throw new Error(`connect ECONNREFUSED postgresql://secret@h/${PASSWORD}`);
    });
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: network.fetchImpl,
      });
      await assert.rejects(() => api.getBranch(CHILD_ID), (err) => {
        assert.match(err.message, /API request failed/);
        assert.equal(err.message.includes("ECONNREFUSED"), false);
        assert.equal(err.message.includes(PASSWORD), false);
        return true;
      });
    } finally {
      network.restore();
    }

    const idle = recordedFetch(async () => page([]));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: idle.fetchImpl,
      });
      await api.listBranches("https://evil.example/cursor");
      assert.equal(idle.calls.length, 1);
      assert.equal(idle.calls[0].url.origin, NEON_API_ORIGIN);
      assert.equal(idle.calls[0].url.pathname, `/api/v2/projects/${PREVIEW}/branches`);
      assert.equal(idle.calls[0].url.searchParams.get("cursor"), "https://evil.example/cursor");
      assert.equal(idle.calls[0].init.redirect, "manual");
      assert.equal(idle.realFetches(), 0);
      assert.throws(
        () => createFixedOriginClient({ apiKey: "", projectId: PREVIEW, fetchImpl: idle.fetchImpl }),
        /API key is missing/,
      );
      assert.throws(
        () => createFixedOriginClient({ apiKey: API_KEY, projectId: "BAD ID", fetchImpl: idle.fetchImpl }),
        /project id is malformed/,
      );
    } finally {
      idle.restore();
    }
  });

  test("plain-text 423 stays visible to the retry path", async () => {
    const branchPath = `/api/v2/projects/${PREVIEW}/branches/${CHILD_ID}`;
    const resetPath = `${branchPath}/roles/neondb_owner/reset_password`;

    function plainLocked() {
      return new Response("Locked", {
        status: 423,
        headers: { "content-type": "text/plain" },
      });
    }

    const exhausted = recordedFetch(async () => plainLocked());
    const exhaustedSleeps = [];
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: exhausted.fetchImpl,
        readyAttempts: 2,
        readyDelayMs: 7,
        sleep: async (ms) => {
          exhaustedSleeps.push(ms);
        },
      });
      const deleted = await api.deleteBranch(CHILD_ID);
      const reset = await api.resetPassword(CHILD_ID);
      assert.equal(deleted.status, 423);
      assert.equal(deleted.body, null);
      assert.equal(reset.status, 423);
      assert.equal(reset.body, null);
      assert.deepEqual(exhaustedSleeps, [7, 7]);
      assert.deepEqual(
        exhausted.calls.map((call) => `${call.method} ${call.url.pathname}`),
        [`DELETE ${branchPath}`, `DELETE ${branchPath}`, `POST ${resetPath}`, `POST ${resetPath}`],
      );
      assert.equal(exhausted.realFetches(), 0);
      for (const call of exhausted.calls) {
        assert.equal(call.url.origin, NEON_API_ORIGIN);
        assert.equal(call.init.redirect, "manual");
      }
    } finally {
      exhausted.restore();
    }

    let deletes = 0;
    const cleared = recordedFetch(async (_url, init) => {
      if (String(init.method) !== "DELETE") throw new Error("unexpected method");
      deletes += 1;
      if (deletes === 1) return plainLocked();
      return new Response(null, { status: 204 });
    });
    const clearedSleeps = [];
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: cleared.fetchImpl,
        readyAttempts: 3,
        readyDelayMs: 7,
        sleep: async (ms) => {
          clearedSleeps.push(ms);
        },
      });
      const deleted = await api.deleteBranch(CHILD_ID);
      assert.equal(deleted.status, 204);
      assert.equal(deleted.body, null);
      assert.deepEqual(clearedSleeps, [7]);
      assert.equal(cleared.calls.length, 2);
    } finally {
      cleared.restore();
    }

    const jsonLock = recordedFetch(async () => json({ message: "locked" }, 423));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: jsonLock.fetchImpl,
        readyAttempts: 1,
        readyDelayMs: 7,
        sleep: async () => {
          throw new Error("sleep");
        },
      });
      const deleted = await api.deleteBranch(CHILD_ID);
      assert.equal(deleted.status, 423);
      assert.deepEqual(deleted.body, { message: "locked" });
      assert.equal(jsonLock.calls.length, 1);
    } finally {
      jsonLock.restore();
    }

    const plain500 = recordedFetch(async () => new Response("Locked", {
      status: 500,
      headers: { "content-type": "text/plain" },
    }));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: plain500.fetchImpl,
        readyAttempts: 4,
        readyDelayMs: 7,
        sleep: async () => {
          throw new Error("sleep");
        },
      });
      await assert.rejects(() => api.deleteBranch(CHILD_ID), /API response JSON is malformed/);
      assert.equal(plain500.calls.length, 1);
    } finally {
      plain500.restore();
    }
  });

  test("response byte cap counts UTF-8 bytes and cancels the read", async () => {
    const payload = JSON.stringify({ message: "é".repeat(600_000) });
    assert.ok(payload.length <= RESPONSE_BYTE_CAP);
    assert.ok(Buffer.byteLength(payload, "utf8") > RESPONSE_BYTE_CAP);
    const wide = recordedFetch(async () => new Response(payload, {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: wide.fetchImpl,
      });
      await assert.rejects(() => api.listBranches(undefined), /API response is malformed/);
      assert.equal(wide.calls.length, 1);
    } finally {
      wide.restore();
    }

    let cancelled = false;
    let reads = 0;
    const body = {
      getReader() {
        return {
          async read() {
            reads += 1;
            if (reads === 1) return { done: false, value: new Uint8Array(RESPONSE_BYTE_CAP) };
            if (reads === 2) return { done: false, value: new Uint8Array([1]) };
            return { done: true, value: undefined };
          },
          async cancel() {
            cancelled = true;
          },
        };
      },
    };
    const streamed = recordedFetch(async () => ({
      status: 200,
      body,
      text: async () => {
        throw new Error("text() should not buffer");
      },
    }));
    try {
      const api = createFixedOriginClient({
        apiKey: API_KEY,
        projectId: PREVIEW,
        fetchImpl: streamed.fetchImpl,
      });
      await assert.rejects(() => api.listBranches(undefined), /API response is malformed/);
      assert.equal(cancelled, true);
      assert.equal(reads, 2);
    } finally {
      streamed.restore();
    }
  });

  test("a target missed by the first inventory fails closed and a later run deletes it", async () => {
    const target = { id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, default: false, protected: false };
    const paths = tempPaths();
    const missed = recordedFetch(scriptBoundedDelete({
      listPages: [page([]), page([target])],
    }));
    try {
      await assert.rejects(
        () => deleteRehearsalChild(deleteInput(missed.fetchImpl, paths)),
        /delete target is still present/,
      );
      assert.equal(counts(missed.calls).deletes, 0);
      assert.equal(existsSync(paths.receiptPath), false);
    } finally {
      missed.restore();
    }

    const later = recordedFetch(scriptBoundedDelete({
      listPages: [page([target]), page([])],
      deleteStatuses: [204],
      readStatuses: [404],
    }));
    try {
      const receipt = await deleteRehearsalChild(deleteInput(later.fetchImpl, paths));
      assert.equal(receipt.result, "absent");
      assert.equal(receipt.inventoryAbsent, true);
      assert.equal(counts(later.calls).deletes, 1);
      assert.equal(existsSync(paths.receiptPath), true);
    } finally {
      later.restore();
      paths.cleanup();
    }
  });

  test("later-page delete and a proved miss both require a second selected-project inventory", async () => {
    const paths = tempPaths();
    const deleted = recordedFetch(scriptPages([
      page([looseSibling()], { next: "later-page" }),
      page([{
        id: CHILD_ID,
        project_id: PREVIEW,
        name: CHILD_NAME,
        default: false,
        protected: false,
        avatar_url: "https://example.test/avatar.png",
      }]),
      page([looseSibling()]),
    ]));
    try {
      const { result, stdout } = await captureStdout(() => deleteRehearsalChild(deleteInput(
        deleted.fetchImpl,
        paths,
        { operation: "delete" },
      )));
      const seen = counts(deleted.calls);
      assert.equal(seen.deletes, 1);
      assert.equal(seen.gets, 1);
      assert.equal(seen.lists, 3);
      assert.equal(deleted.calls[2].method, "DELETE");
      assert.equal(deleted.calls[2].url.pathname, `/api/v2/projects/${PREVIEW}/branches/${CHILD_ID}`);
      assert.equal(deleted.calls.some((call) => call.url.pathname.includes("br-attacker-supplied")), false);
      for (const call of deleted.calls.filter((call) => call.method === "GET" && call.url.pathname.endsWith("/branches"))) {
        assert.equal(call.url.searchParams.get("include_deleted"), "false");
      }
      assert.equal(deleted.calls[1].url.searchParams.get("cursor"), "later-page");
      assert.deepEqual(result, {
        phase: "delete",
        operation: "delete",
        projectId: PREVIEW,
        childId: CHILD_ID,
        childName: CHILD_NAME,
        deleteStatus: 204,
        readbackStatus: 404,
        inventoryAbsent: true,
        result: "absent",
      });
      assertNoSecrets(readFileSync(paths.receiptPath, "utf8"));
      assertNoSecrets(stdout);
      assert.equal(stdout.includes("rehearsal-phase=delete-absent"), true);
      assert.equal(deleted.realFetches(), 0);
    } finally {
      deleted.restore();
    }

    const absent = recordedFetch(scriptPages([
      page([looseSibling()]),
      page([looseSibling()]),
    ]));
    const absentPaths = tempPaths();
    try {
      const result = await deleteRehearsalChild(deleteInput(absent.fetchImpl, absentPaths));
      const seen = counts(absent.calls);
      assert.equal(seen.deletes, 0);
      assert.equal(seen.gets, 0);
      assert.equal(seen.lists, 2);
      assert.deepEqual(result, {
        phase: "delete",
        operation: "create",
        projectId: PREVIEW,
        childId: null,
        childName: CHILD_NAME,
        deleteStatus: null,
        readbackStatus: null,
        inventoryAbsent: true,
        result: "absent",
      });
      assertNoSecrets(readFileSync(absentPaths.receiptPath, "utf8"));
    } finally {
      absent.restore();
      absentPaths.cleanup();
      paths.cleanup();
    }
  });

  test("delete 200 and delete 404 still require a 404 readback and a clean second inventory", async () => {
    for (const status of [200, 404]) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptPages(
        [
          page([{ id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, default: false, protected: false }]),
          page([looseSibling()]),
        ],
        { onDelete: () => json({ branch: { id: CHILD_ID } }, status) },
      ));
      try {
        const result = await deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths));
        assert.equal(result.deleteStatus, status);
        assert.equal(result.readbackStatus, 404);
        assert.equal(result.result, "absent");
        assert.equal(counts(recorded.calls).deletes, 1);
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }
  });

  test("wrong project, unknown flags, ambiguity, and incomplete lists do not delete", async () => {
    const target = { id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, default: false, protected: false };
    const cases = [
      {
        name: "foreign only",
        pages: [page([{ id: FOREIGN_ID, project_id: PRODUCTION, name: "unrelated", default: false, protected: false }])],
        pattern: /selected project/,
      },
      {
        name: "foreign later page",
        pages: [
          page([looseSibling()], { next: "cursor-2" }),
          page([{ id: FOREIGN_ID, project_id: PRODUCTION, name: "flat", default: false, protected: false }]),
        ],
        pattern: /selected project/,
      },
      {
        name: "foreign name match",
        pages: [page([{ id: FOREIGN_ID, project_id: PRODUCTION, name: CHILD_NAME, default: false, protected: false }])],
        pattern: /selected project/,
      },
      {
        name: "both flags absent",
        pages: [page([{ id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME }])],
        pattern: /default flag is not false/,
      },
      {
        name: "protected absent",
        pages: [page([{ ...target, protected: undefined }])],
        pattern: /protected flag is not false/,
      },
      {
        name: "default absent",
        pages: [page([{ id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, protected: false }])],
        pattern: /default flag is not false/,
      },
      {
        name: "default true",
        pages: [page([{ ...target, default: true }])],
        pattern: /default flag is not false/,
      },
      {
        name: "protected true",
        pages: [page([{ ...target, protected: true }])],
        pattern: /protected flag is not false/,
      },
      {
        name: "ambiguous",
        pages: [page([target, { ...target, id: "br-child-other" }])],
        pattern: /ambiguous/,
      },
      {
        name: "incomplete",
        pages: [page([looseSibling()], { next: "cursor-2" }), json({ message: "postgresql://secret" }, 500)],
        pattern: /branch list page status 500/,
      },
      {
        name: "list error is not absence",
        pages: [json({ message: "missing" }, 404)],
        pattern: /branch list page status 404/,
      },
      {
        name: "malformed json",
        pages: [new Response("{", { status: 200 })],
        pattern: /branch list page failed/,
      },
      {
        name: "cursor loop",
        pages: [
          page([looseSibling()], { next: "again" }),
          page([target], { next: "again" }),
        ],
        pattern: /pagination cursor repeated/,
      },
    ];
    for (const item of cases) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptPages(item.pages));
      try {
        await assert.rejects(
          () => deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths)),
          (err) => {
            assert.match(err.message, item.pattern, item.name);
            assert.equal(/postgres(?:ql)?:\/\//i.test(err.message), false, item.name);
            assert.equal(err.message.includes("result"), false, item.name);
            return true;
          },
        );
        const seen = counts(recorded.calls);
        assert.equal(seen.deletes, 0, item.name);
        assert.equal(seen.gets, 0, item.name);
        assert.equal(existsSync(paths.receiptPath), false, item.name);
        assert.equal(recorded.realFetches(), 0, item.name);
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }
  });

  test("failed delete, non-404 readback, still-present, and foreign after-inventory do not claim absence", async () => {
    const target = { id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, default: false, protected: false };
    const cases = [
      {
        name: "failed delete",
        pages: [page([target])],
        onDelete: () => json({ message: `postgresql://secret@h/${PASSWORD}` }, 500),
        pattern: /delete branch status 500/,
        deletes: 1,
        gets: 0,
      },
      {
        name: "redirect delete",
        pages: [page([target])],
        onDelete: () => new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } }),
        pattern: /API redirect was refused/,
        deletes: 1,
        gets: 0,
      },
      {
        name: "readback still present",
        pages: [page([target])],
        onReadback: () => json({ branch: target }, 200),
        pattern: /did not return HTTP 404/,
        deletes: 1,
        gets: 2,
        readyAttempts: 2,
      },
      {
        name: "still present after",
        pages: [page([target]), page([target])],
        pattern: /still present/,
        deletes: 1,
        gets: 1,
      },
      {
        name: "foreign after",
        pages: [
          page([target]),
          page([{ id: FOREIGN_ID, project_id: PRODUCTION, name: "flat", default: false, protected: false }]),
        ],
        pattern: /selected project/,
        deletes: 1,
        gets: 1,
      },
      {
        name: "after inventory failed",
        pages: [page([target]), json({ message: "postgresql://secret" }, 500)],
        pattern: /branch list page status 500/,
        deletes: 1,
        gets: 1,
      },
    ];
    for (const item of cases) {
      const paths = tempPaths();
      const recorded = recordedFetch(scriptPages(item.pages, {
        onDelete: item.onDelete,
        onReadback: item.onReadback,
      }));
      try {
        await assert.rejects(
          () => deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths, item.readyAttempts
            ? { readyAttempts: item.readyAttempts, readyDelayMs: 0, sleep: async () => {} }
            : {})),
          (err) => {
            assert.match(err.message, item.pattern, item.name);
            assert.equal(err.message.includes(PASSWORD), false, item.name);
            assert.equal(err.message.includes("evil.example"), false, item.name);
            assert.equal(/postgres(?:ql)?:\/\//i.test(err.message), false, item.name);
            return true;
          },
        );
        const seen = counts(recorded.calls);
        assert.equal(seen.deletes, item.deletes, item.name);
        assert.equal(seen.gets, item.gets, item.name);
        assert.equal(existsSync(paths.receiptPath), false, item.name);
        if (item.name === "redirect delete") {
          assert.equal(recorded.calls.filter((call) => call.method === "DELETE").length, 1);
          assert.equal(recorded.calls.at(-1).init.redirect, "manual");
        }
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }
  });

  test("untrusted caller, bad operation, and the wrong project do not fetch", async () => {
    const paths = tempPaths();
    const recorded = recordedFetch(async () => {
      throw new Error("unexpected fake request");
    });
    try {
      await assert.rejects(
        () => deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths, { operation: "drop" })),
        /operation must be create or delete/,
      );
      await assert.rejects(
        () => deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths, {
          context: context("apply"),
        })),
        /github\.job/,
      );
      await assert.rejects(
        () => deleteRehearsalChild(deleteInput(recorded.fetchImpl, paths, { projectId: PRODUCTION })),
        /not the canonical preview project/,
      );
      const tampered = structuredClone(installMap);
      tampered.installs["fixture-canonical"].neon.preview.projectId = PRODUCTION;
      await assert.rejects(
        () => createRehearsalChild(createInput(recorded.fetchImpl, paths, {
          projectId: PRODUCTION,
          installMap: tampered,
        })),
        /production project/,
      );
      assert.equal(recorded.calls.length, 0);
      assert.equal(recorded.realFetches(), 0);
    } finally {
      recorded.restore();
      paths.cleanup();
    }
  });

  test("production CLI rejects overrides and uses global fetch at the fixed origin", async () => {
    const paths = tempPaths();
    const previous = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error("should not fetch");
    };
    try {
      for (const key of [
        "NEON_API",
        "NEON_API_ORIGIN",
        "NEON_API_BASE",
        "NEON_API_URL",
        "NEON_FETCH",
        "REHEARSAL_TEST_MODE",
        "REHEARSAL_SKIP_INIT",
        "SKIP_NEON",
      ]) {
        assert.throws(() => assertProductionCliEnv({ [key]: "https://evil.example" }), /API origin override/);
        await assert.rejects(
          () => runResourcesCli(["node", "neon-rehearsal-resources.mjs", "create"], { [key]: "on" }),
          /API origin override/,
        );
      }
      assert.equal(calls, 0);
      await assert.rejects(
        () => runResourcesCli(["node", "neon-rehearsal-resources.mjs"], {}),
        /usage:/,
      );
      await assert.rejects(
        () => runResourcesCli(["node", "neon-rehearsal-resources.mjs", "publish"], {
          DATABASE_URL: `postgresql://neondb_owner:pw@${ENDPOINT_HOST}/neondb\nEVIL=1`,
          GITHUB_OUTPUT: paths.githubOutputPath,
          PUBLISH_RECEIPT_PATH: paths.receiptPath,
        }),
        /control character/,
      );
      assert.equal(existsSync(paths.githubOutputPath), false);
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = previous;
      paths.cleanup();
    }

    const cliPaths = tempPaths();
    const seen = [];
    const prior = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const parsed = new URL(url);
      seen.push({ url: parsed, method: String(init.method), redirect: init.redirect });
      if (parsed.origin !== NEON_API_ORIGIN) throw new Error("unexpected fake request origin");
      if (parsed.pathname.endsWith("/branches") && init.method === "GET") {
        return page([parent()]);
      }
      if (parsed.pathname.endsWith("/branches") && init.method === "POST") {
        return json({ branch: child() }, 201);
      }
      if (parsed.pathname.endsWith("/endpoints")) return json({ endpoints: [endpoint()] });
      if (parsed.pathname.endsWith("/reset_password")) {
        return json(resetOperationsBody([resetOperation()], { password: ROLE_SECRET }));
      }
      if (parsed.pathname.endsWith("/connection_uri")) return json({ uri: URI });
      if (init.method === "GET") return json({ branch: child() });
      throw new Error(`unexpected fake request ${init.method} ${parsed.pathname}`);
    };
    try {
      const { stdout } = await captureStdout(() => runResourcesCli(["node", "neon-rehearsal-resources.mjs", "create"], {
        NEON_PROJECT_ID: PREVIEW,
        PR_NUMBER: PR,
        RUN_ID: RUN,
        EVENT_NAME: "pull_request_target",
        REPOSITORY: "The-AIE/conference-os",
        WORKFLOW_REF: CALLER_REF,
        WORKFLOW_SHA,
        JOB_ID: "provision",
        NEON_API_KEY: API_KEY,
        GITHUB_ENV: cliPaths.githubEnvPath,
        REHEARSAL_MANIFEST_PATH: cliPaths.manifestPath,
        CREATE_RECEIPT_PATH: cliPaths.receiptPath,
      }));
      const masks = stdout.split("\n").filter((line) => line.startsWith("::"));
      assert.equal(masks.length, 2);
      assert.equal(masks[1], `::add-mask::${escapeWorkflowCommandData(PASSWORD)}`);
      assertNoSecrets(stdout.split("\n").filter((line) => !line.startsWith("::add-mask::")).join("\n"));
      assert.equal(stdout.includes(ROLE_SECRET), false);
      assert.equal(readFileSync(cliPaths.receiptPath, "utf8").includes(ROLE_SECRET), false);
      assert.equal(seen.length > 0, true);
      assert.equal(seen.every((call) => call.url.origin === NEON_API_ORIGIN), true);
      assert.equal(seen.every((call) => call.redirect === "manual"), true);
      assert.equal(seen[0].url.pathname, `/api/v2/projects/${PREVIEW}/branches`);
      assertNoSecrets(readFileSync(cliPaths.receiptPath, "utf8"));
      const deleteSeen = [];
      globalThis.fetch = async (url, init) => {
        const parsed = new URL(url);
        deleteSeen.push({ method: String(init.method), pathname: parsed.pathname, origin: parsed.origin });
        if (parsed.origin !== NEON_API_ORIGIN) throw new Error("unexpected fake request origin");
        if (parsed.pathname.endsWith("/branches") && init.method === "GET") return page([]);
        throw new Error(`unexpected fake request ${init.method} ${parsed.pathname}`);
      };
      await captureStdout(() => runResourcesCli(["node", "neon-rehearsal-resources.mjs", "delete"], {
        NEON_PROJECT_ID: PREVIEW,
        PR_NUMBER: PR,
        RUN_ID: RUN,
        RUN_ATTEMPT: "1",
        OPERATION: "create",
        EVENT_NAME: "pull_request_target",
        REPOSITORY: "The-AIE/conference-os",
        WORKFLOW_REF: CALLER_REF,
        WORKFLOW_SHA,
        JOB_ID: "cleanup",
        NEON_API_KEY: API_KEY,
        DELETE_RECEIPT_PATH: cliPaths.receiptPath,
      }));
      assert.equal(deleteSeen.length, 2);
      assert.equal(deleteSeen.every((call) => call.method === "GET"), true);
      assert.equal(deleteSeen.every((call) => call.origin === NEON_API_ORIGIN), true);
    } finally {
      globalThis.fetch = prior;
      cliPaths.cleanup();
    }
  });

  test("connection URI waits until every returned reset operation finishes", async () => {
    const pending = await expectUriAfterOperations("multiple pending", {
      readyAttempts: 3,
      readyDelayMs: 5,
      resetBody: resetOperationsBody([
        resetOperation({ id: OPERATION_A, status: "running", cursor: CURSOR_SECRET }),
        resetOperation({ id: OPERATION_B, status: "scheduling" }),
      ], { password: ROLE_SECRET }),
      polls: {
        [OPERATION_A]: [
          resetOperation({ id: OPERATION_A, status: "running" }),
          resetOperation({ id: OPERATION_A, status: "finished" }),
        ],
        [OPERATION_B]: [
          resetOperation({ id: OPERATION_B, status: "scheduling" }),
          resetOperation({ id: OPERATION_B, status: "running" }),
          resetOperation({ id: OPERATION_B, status: "finished" }),
        ],
      },
    });
    assert.deepEqual(
      pollCalls(pending.recorded.calls).map((call) => call.url.pathname.split("/").pop()),
      [OPERATION_A, OPERATION_A, OPERATION_B, OPERATION_B, OPERATION_B],
    );
    assert.deepEqual(pending.sleeps, [5, 5, 5]);
    assert.equal(pending.settled.result.roleRotated, true);
    assert.equal(pending.settled.result.publicationPresent, false);
    assert.equal(pending.settled.stdout.includes("::add-mask::"), true);
    assert.equal(pending.settled.stdout.includes(ROLE_SECRET), false);

    const last = await expectUriAfterOperations("pending last", {
      resetStatus: 201,
      readyAttempts: 2,
      readyDelayMs: 5,
      resetBody: resetOperationsBody([
        resetOperation({ id: OPERATION_A, status: "finished" }),
        resetOperation({ id: OPERATION_B, status: "scheduling" }),
      ], { password: ROLE_SECRET }),
      polls: {
        [OPERATION_B]: [
          resetOperation({ id: OPERATION_B, status: "running" }),
          resetOperation({ id: OPERATION_B, status: "finished" }),
        ],
      },
    });
    assert.deepEqual(
      pollCalls(last.recorded.calls).map((call) => call.url.pathname.split("/").pop()),
      [OPERATION_B, OPERATION_B],
    );
    assert.equal(pollCalls(last.recorded.calls).some((call) => call.url.pathname.endsWith(OPERATION_A)), false);
    assert.deepEqual(last.sleeps, [5]);
    const resetAt = last.recorded.calls.findIndex((call) => call.url.pathname.endsWith("/reset_password"));
    const uriAt = last.recorded.calls.findIndex((call) => call.url.pathname.endsWith("/connection_uri"));
    assert.ok(uriAt > resetAt);
    assert.equal(last.recorded.calls[uriAt].url.searchParams.get("branch_id"), CHILD_ID);
    assert.equal(last.recorded.calls[uriAt].url.searchParams.get("endpoint_id"), ENDPOINT_ID);

    await expectUriAfterOperations("already finished, including omitted bindings", {
      readyDelayMs: 5,
      resetBody: resetOperationsBody([
        resetOperation({ id: OPERATION_A, status: "finished" }, ["branch_id", "endpoint_id"]),
        resetOperation({ id: OPERATION_B, status: "finished" }, ["endpoint_id"]),
      ], { password: ROLE_SECRET }),
    });
  });

  test("documented empty reset operation list reaches the URI without a poll", async () => {
    const empty = await expectUriAfterOperations("documented empty list", {
      readyDelayMs: 5,
      resetBody: resetOperationsBody([], { password: ROLE_SECRET, cursor: CURSOR_SECRET }),
    });
    assert.equal(pollCalls(empty.recorded.calls).length, 0);
    assert.deepEqual(empty.sleeps, []);
    assert.equal(empty.settled.stdout.includes(CURSOR_SECRET), false);
    const paths = empty.recorded.calls.map((call) => `${call.method} ${call.url.pathname}`);
    assert.equal(paths.at(-2).endsWith("/reset_password"), true);
    assert.equal(paths.at(-1).endsWith("/connection_uri"), true);
  });

  test("failed, malformed, unbound, or unfinished reset operations do not publish", async () => {
    const running = (extra = {}, omit = []) => resetOperationsBody([
      resetOperation({ id: OPERATION_A, status: "running", cursor: CURSOR_SECRET, ...extra }, omit),
    ], { password: ROLE_SECRET });
    const cases = [
      {
        name: "failed",
        resetBody: resetOperationsBody([
          resetOperation({ status: "failed", error: LEAK_URI, cursor: CURSOR_SECRET }),
        ], { password: ROLE_SECRET }),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "error",
        resetBody: resetOperationsBody([
          resetOperation({ status: "error", error: ROLE_SECRET }),
        ]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "cancelled",
        resetBody: resetOperationsBody([resetOperation({ status: "cancelled" })]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "skipped",
        resetBody: resetOperationsBody([resetOperation({ status: "skipped" })]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "unknown succeeded",
        resetBody: resetOperationsBody([resetOperation({ status: "succeeded" })]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "unknown Finished",
        resetBody: resetOperationsBody([resetOperation({ status: "Finished" })]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "status is a secret string",
        resetBody: resetOperationsBody([resetOperation({ status: ROLE_SECRET })]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "status is an object",
        resetBody: resetOperationsBody([
          resetOperation({ status: { leak: LEAK_URI, cursor: CURSOR_SECRET } }),
        ]),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "missing operations",
        resetBody: { role: { name: "neondb_owner", password: ROLE_SECRET, cursor: CURSOR_SECRET } },
        pattern: /reset operations are missing/,
        pollsExpected: 0,
      },
      {
        name: "null operations",
        resetBody: { operations: null, role: { password: ROLE_SECRET } },
        pattern: /reset operations are malformed/,
        pollsExpected: 0,
      },
      {
        name: "operations string",
        resetBody: { operations: LEAK_URI, cursor: CURSOR_SECRET },
        pattern: /reset operations are malformed/,
        pollsExpected: 0,
      },
      {
        name: "null body",
        resetBody: null,
        pattern: /reset operations are missing/,
        pollsExpected: 0,
      },
      {
        name: "malformed operation id",
        resetBody: resetOperationsBody([resetOperation({ id: "../not-a-uuid", status: "running" })]),
        pattern: /reset operation id is malformed/,
        pollsExpected: 0,
      },
      {
        name: "wrong project",
        resetBody: resetOperationsBody([resetOperation({ project_id: PRODUCTION, status: "finished" })]),
        pattern: /reset operation project does not match the selected project/,
        pollsExpected: 0,
      },
      {
        name: "wrong branch",
        resetBody: resetOperationsBody([resetOperation({ branch_id: OTHER_ID, status: "finished" })]),
        pattern: /reset operation branch does not match the attested child/,
        pollsExpected: 0,
      },
      {
        name: "wrong endpoint",
        resetBody: resetOperationsBody([resetOperation({ endpoint_id: "ep-other-endpoint", status: "finished" })]),
        pattern: /reset operation endpoint does not match the attested endpoint/,
        pollsExpected: 0,
      },
      {
        name: "later operation already failed",
        resetBody: resetOperationsBody([
          resetOperation({ id: OPERATION_A, status: "running" }),
          resetOperation({ id: OPERATION_B, status: "failed", error: LEAK_URI, cursor: CURSOR_SECRET }),
        ], { password: ROLE_SECRET }),
        pattern: /reset operation status is not finished/,
        pollsExpected: 0,
      },
      {
        name: "operation HTTP 500",
        resetBody: running(),
        polls: {
          [OPERATION_A]: [() => json({
            message: LEAK_URI,
            password: ROLE_SECRET,
            cursor: CURSOR_SECRET,
            api_key: API_KEY,
          }, 500)],
        },
        pattern: /reset operation status 500/,
        pollsExpected: 1,
      },
      {
        name: "operation HTTP 404",
        resetBody: running(),
        polls: { [OPERATION_A]: [() => json({ message: LEAK_URI }, 404)] },
        pattern: /reset operation status 404/,
        pollsExpected: 1,
      },
      {
        name: "operation HTTP 201",
        resetBody: running(),
        polls: {
          [OPERATION_A]: [() => json({ operation: resetOperation({ id: OPERATION_A, status: "finished" }) }, 201)],
        },
        pattern: /reset operation status 201/,
        pollsExpected: 1,
      },
      {
        name: "operation redirect",
        resetBody: running(),
        polls: {
          [OPERATION_A]: [() => new Response(null, { status: 302, headers: { Location: LEAK_URI } })],
        },
        pattern: /API redirect was refused/,
        pollsExpected: 1,
      },
      {
        name: "operation transport failure",
        resetBody: running(),
        polls: { [OPERATION_A]: [() => { throw new Error(`${LEAK_URI} ${API_KEY} ${CURSOR_SECRET}`); }] },
        pattern: /^API request failed$/,
        pollsExpected: 1,
      },
      {
        name: "malformed operation response",
        resetBody: running(),
        polls: { [OPERATION_A]: [() => json({ operations: [resetOperation({ id: OPERATION_A, status: "finished" })] })] },
        pattern: /reset operation response is malformed/,
        pollsExpected: 1,
      },
      {
        name: "changed operation id",
        resetBody: running(),
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_B, status: "finished" })] },
        pattern: /reset operation id changed/,
        pollsExpected: 1,
      },
      {
        name: "changed project",
        resetBody: running(),
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_A, project_id: PRODUCTION, status: "finished" })] },
        pattern: /reset operation project does not match the selected project/,
        pollsExpected: 1,
      },
      {
        name: "changed branch",
        resetBody: running(),
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_A, branch_id: OTHER_ID, status: "finished" })] },
        pattern: /reset operation branch does not match the attested child/,
        pollsExpected: 1,
      },
      {
        name: "changed endpoint",
        resetBody: running(),
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_A, endpoint_id: "ep-other-endpoint", status: "finished" })] },
        pattern: /reset operation endpoint does not match the attested endpoint/,
        pollsExpected: 1,
      },
      {
        name: "never finished",
        resetBody: running(),
        readyAttempts: 2,
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_A, status: "running", error: LEAK_URI })] },
        pattern: /reset operation poll exhausted/,
        pollsExpected: 2,
        sleepsExpected: [5],
      },
      {
        name: "cancelling never finishes",
        resetBody: running({ status: "cancelling" }),
        readyAttempts: 2,
        polls: { [OPERATION_A]: [resetOperation({ id: OPERATION_A, status: "cancelling" })] },
        pattern: /reset operation poll exhausted/,
        pollsExpected: 2,
        sleepsExpected: [5],
      },
      {
        name: "cancelling then cancelled",
        resetBody: running({ status: "cancelling" }),
        readyAttempts: 4,
        polls: {
          [OPERATION_A]: [
            resetOperation({ id: OPERATION_A, status: "cancelling" }),
            resetOperation({ id: OPERATION_A, status: "cancelled", error: LEAK_URI }),
          ],
        },
        pattern: /reset operation status is not finished/,
        pollsExpected: 2,
        sleepsExpected: [5],
      },
    ];

    for (const item of cases) {
      const outcome = await expectResetClosed(item);
      assert.equal(pollCalls(outcome.recorded.calls).length, item.pollsExpected, item.name);
      if (item.sleepsExpected) assert.deepEqual(outcome.sleeps, item.sleepsExpected, item.name);
      assert.match(outcome.settled.error.message, item.pattern, item.name);
      assertSafeText(outcome.settled.error.message, item.name);
      assertSafeText(outcome.settled.stdout, item.name);
      assert.equal(outcome.settled.stdout.includes("::add-mask::"), false, item.name);
    }
  });

  test("rejected 423 retries stay bounded and delete absence is a GET poll", async () => {
    const target = { id: CHILD_ID, project_id: PREVIEW, name: CHILD_NAME, default: false, protected: false };
    const branchPath = `/api/v2/projects/${PREVIEW}/branches/${CHILD_ID}`;
    const resetPath = `${branchPath}/roles/neondb_owner/reset_password`;

    async function runDelete(options) {
      const paths = tempPaths();
      const sleeps = [];
      const recorded = recordedFetch(scriptBoundedDelete({
        listPages: options.listPages,
        deleteStatuses: options.deleteStatuses,
        readStatuses: options.readStatuses,
        deleteThrowAt: options.deleteThrowAt,
      }));
      try {
        const settled = await captureSettled(() => deleteRehearsalChild(deleteInput(
          recorded.fetchImpl,
          paths,
          {
            sleep: async (ms) => {
              sleeps.push(ms);
            },
            readyAttempts: options.readyAttempts ?? 3,
            readyDelayMs: 7,
          },
        )));
        const receiptExists = existsSync(paths.receiptPath);
        const receiptText = receiptExists ? readFileSync(paths.receiptPath, "utf8") : "";
        return { recorded, sleeps, settled, receiptExists, receiptText };
      } finally {
        recorded.restore();
        paths.cleanup();
      }
    }

    function assertFixedBranchCalls(calls, name) {
      assert.equal(calls.some((call) => call.url.pathname.includes("br-attacker-supplied")), false, name);
      for (const call of calls) {
        assert.equal(call.url.origin, NEON_API_ORIGIN, name);
        assert.equal(call.init.redirect, "manual", name);
        if (call.method === "DELETE" || call.url.pathname === branchPath) {
          assert.equal(call.url.pathname, branchPath, name);
        }
      }
    }

    const bothPages = () => [page([target]), page([looseSibling()])];
    const onePage = () => [page([target])];
    const deleteCases = [
      { name: "200 then 404", listPages: bothPages(), deleteStatuses: [204], readStatuses: [200, 404], readyAttempts: 4, error: null, sleeps: [7], deletes: 1, gets: 2, receipt: true, readback: 404, inventoryAbsent: true, fixed: "200 then 404" },
      { name: "plain lock text", listPages: bothPages(), deleteStatuses: ["423-text", 204], readStatuses: [404], error: null, deletes: 2, readback: 404, noLocked: true },
      { name: "readback never 404", listPages: onePage(), deleteStatuses: [200], readStatuses: [200], readyAttempts: 3, error: /did not return HTTP 404/, sleeps: [7, 7], deletes: 1, gets: 3, receipt: false },
      { name: "200 then 403", listPages: onePage(), deleteStatuses: [204], readStatuses: [200, 403], readyAttempts: 4, error: /delete readback status 403/, sleeps: [7], gets: 2, deletes: 1, receipt: false },
      { name: "readback threw", listPages: onePage(), deleteStatuses: [204], readStatuses: ["throw"], readyAttempts: 4, error: /^API request failed$/, sleeps: [], deletes: 1, gets: 1, receipt: false },
      { name: "still present", listPages: [page([target]), page([target])], deleteStatuses: [204], readStatuses: [200, 404], readyAttempts: 4, error: /still present/, sleeps: [7], deletes: 1, gets: 2, receipt: false },
      { name: "423 then delete", listPages: bothPages(), deleteStatuses: [423, 204], readStatuses: [404], readyAttempts: 3, error: null, sleeps: [7], deletes: 2, gets: 1, receipt: true, fixed: "423 then delete" },
      { name: "delete 423 exhausted", listPages: onePage(), deleteStatuses: [423, 423, 204], readyAttempts: 2, error: /delete branch status 423/, sleeps: [7], deletes: 2, gets: 0, receipt: false },
      { name: "delete transport", listPages: onePage(), deleteThrowAt: 1, readyAttempts: 3, error: /^API request failed$/, sleeps: [], deletes: 1 },
      { name: "delete transport after 423", listPages: onePage(), deleteStatuses: [423, 204], deleteThrowAt: 2, readyAttempts: 4, error: /^API request failed$/, sleeps: [7], deletes: 2, gets: 0, receipt: false },
    ];
    for (const status of [403, 500, 429]) {
      deleteCases.push({
        name: `readback ${status}`,
        label: String(status),
        listPages: onePage(),
        deleteStatuses: [204],
        readStatuses: [status],
        readyAttempts: 4,
        error: new RegExp(`delete readback status ${status}`),
        sleeps: [],
        deletes: 1,
        gets: 1,
        receipt: false,
      });
    }
    for (const status of [500, 503, 429, 200]) {
      deleteCases.push({
        name: `delete status ${status}`,
        label: String(status),
        listPages: status === 200 ? bothPages() : onePage(),
        deleteStatuses: [status, 500],
        readStatuses: [404],
        readyAttempts: 4,
        deletes: 1,
        sleeps: [],
        ...(status === 200
          ? { error: null, receipt: true }
          : { error: new RegExp(`delete branch status ${status}`), gets: 0, receipt: false }),
      });
    }
    for (const item of deleteCases) {
      const result = await runDelete(item);
      const label = item.label ?? item.name;
      if (item.error == null) assert.equal(result.settled.error, null, label);
      else assert.match(result.settled.error.message, item.error, label);
      if ("sleeps" in item) assert.deepEqual(result.sleeps, item.sleeps, label);
      if ("deletes" in item) assert.equal(counts(result.recorded.calls).deletes, item.deletes, label);
      if ("gets" in item) assert.equal(counts(result.recorded.calls).gets, item.gets, label);
      if ("receipt" in item) assert.equal(result.receiptExists, item.receipt, label);
      if ("readback" in item) assert.equal(JSON.parse(result.receiptText).readbackStatus, item.readback, label);
      if ("inventoryAbsent" in item) {
        assert.equal(JSON.parse(result.receiptText).inventoryAbsent, item.inventoryAbsent, label);
      }
      if (item.noLocked) assert.equal(result.receiptText.includes("Locked"), false, label);
      if (item.fixed) assertFixedBranchCalls(result.recorded.calls, item.fixed);
    }

    const resetOnce = await expectUriAfterOperations("accepted reset is not replayed", {
      resetStatuses: [200, 500],
      readyAttempts: 4,
      readyDelayMs: 5,
      rotatesExpected: 1,
      resetBody: resetOperationsBody([resetOperation()], { password: ROLE_SECRET }),
    });
    assert.deepEqual(resetOnce.sleeps, []);
    assert.equal(
      resetOnce.recorded.calls.filter((call) => call.url.pathname === resetPath).length,
      1,
    );

    const resetRetried = await expectUriAfterOperations("423 then finished reset publishes once", {
      resetStatuses: [423, 201],
      readyAttempts: 3,
      readyDelayMs: 5,
      rotatesExpected: 2,
      resetBody: resetOperationsBody([
        resetOperation({ id: OPERATION_A, status: "running" }),
      ], { password: ROLE_SECRET }),
      polls: {
        [OPERATION_A]: [
          resetOperation({ id: OPERATION_A, status: "running" }),
          resetOperation({ id: OPERATION_A, status: "finished" }),
        ],
      },
    });
    assert.deepEqual(resetRetried.sleeps, [5, 5]);
    assert.equal(
      resetRetried.recorded.calls.filter((call) => call.method === "POST" && call.url.pathname === resetPath).length,
      2,
    );
    const resetCalls = resetRetried.recorded.calls.filter((call) => call.url.pathname === resetPath);
    const uriAt = resetRetried.recorded.calls.findIndex((call) => call.url.pathname.endsWith("/connection_uri"));
    assert.ok(uriAt > resetRetried.recorded.calls.lastIndexOf(resetCalls[1]));

    const resetLocked = await expectResetClosed({
      name: "reset 423 exhausted",
      resetStatuses: [423, 423, 200],
      readyAttempts: 2,
      resetBody: resetOperationsBody([resetOperation()], { password: ROLE_SECRET }),
      pattern: /reset_password status 423/,
      pollsExpected: 0,
      sleepsExpected: [5],
    });
    assert.equal(counts(resetLocked.recorded.calls).rotates, 2);
    assert.deepEqual(resetLocked.sleeps, [5]);
    assert.match(resetLocked.settled.error.message, /reset_password status 423/);
    assert.equal(resetLocked.recorded.calls.some((call) => call.url.pathname.endsWith("/connection_uri")), false);

    for (const status of [500, 503, 429]) {
      const closed = await expectResetClosed({
        name: `reset ${status} is not retried`,
        resetStatus: status,
        readyAttempts: 4,
        resetBody: resetOperationsBody([resetOperation()], { password: ROLE_SECRET }),
        pattern: new RegExp(`reset_password status ${status}`),
        pollsExpected: 0,
        sleepsExpected: [],
      });
      assert.equal(counts(closed.recorded.calls).rotates, 1, String(status));
      assert.deepEqual(closed.sleeps, [], String(status));
      assert.match(closed.settled.error.message, new RegExp(`reset_password status ${status}`), String(status));
    }

    const resetThrew = await expectResetClosed({
      name: "reset transport is not retried",
      resetThrowAt: 1,
      readyAttempts: 4,
      resetBody: resetOperationsBody([resetOperation()]),
      pattern: /^API request failed$/,
      pollsExpected: 0,
      sleepsExpected: [],
    });
    assert.equal(counts(resetThrew.recorded.calls).rotates, 1);
    assert.deepEqual(resetThrew.sleeps, []);
    assert.match(resetThrew.settled.error.message, /^API request failed$/);

    const resetThrewLater = await expectResetClosed({
      name: "reset transport after 423 is not retried",
      resetStatuses: [423, 200],
      resetThrowAt: 2,
      readyAttempts: 4,
      resetBody: resetOperationsBody([resetOperation()], { password: ROLE_SECRET }),
      pattern: /^API request failed$/,
      pollsExpected: 0,
      sleepsExpected: [5],
    });
    assert.equal(counts(resetThrewLater.recorded.calls).rotates, 2);
    assert.deepEqual(resetThrewLater.sleeps, [5]);
    assert.match(resetThrewLater.settled.error.message, /^API request failed$/);
    assert.equal(resetThrewLater.recorded.calls.filter((call) => call.url.pathname === resetPath).length, 2);

    const skipped = await expectResetClosed({
      name: "skipped reset operation still does not publish",
      resetBody: resetOperationsBody([resetOperation({ status: "skipped" })]),
      pattern: /reset operation status is not finished/,
      pollsExpected: 0,
      sleepsExpected: [],
    });
    assert.equal(counts(skipped.recorded.calls).rotates, 1);
    assert.deepEqual(skipped.sleeps, []);
    assert.match(skipped.settled.error.message, /reset operation status is not finished/);
  });
});

async function expectUriAfterOperations(name, options) {
  const paths = tempPaths();
  const sleeps = [];
  const recorded = recordedFetch(roleWaitScript(options));
  try {
    const settled = await captureSettled(() => createRehearsalChild(createInput(
      recorded.fetchImpl,
      paths,
      {
        sleep: async (ms) => sleeps.push(ms),
        readyAttempts: options.readyAttempts ?? 3,
        readyDelayMs: options.readyDelayMs ?? 0,
      },
    )));
    const uriIndex = recorded.calls.findIndex((call) => call.url.pathname.endsWith("/connection_uri"));
    const lastPoll = recorded.calls.findLastIndex((call) => call.url.pathname.includes("/operations/"));
    const minPolls = Object.keys(options.polls ?? {}).length;
    if (minPolls > 0) {
      assert.ok(lastPoll >= 0, `${name}: reset operation was not polled`);
      assert.ok(uriIndex > lastPoll, `${name}: connection URI ran before reset operations finished`);
    } else {
      assert.equal(lastPoll, -1, `${name}: reset operation was polled`);
      assert.ok(uriIndex >= 0, `${name}: connection URI was not requested`);
    }
    assert.equal(
      settled.error,
      null,
      `${name}: ${settled.error instanceof Error ? settled.error.message : "create failed"}`,
    );
    assert.equal(counts(recorded.calls).uris, 1, name);
    assert.equal(counts(recorded.calls).rotates, options.rotatesExpected ?? 1, name);
    assert.equal(recorded.realFetches(), 0, name);
    assert.equal(settled.stdout.includes(ROLE_SECRET), false, name);
    assert.equal(readFileSync(paths.receiptPath, "utf8").includes(ROLE_SECRET), false, name);
    assert.equal(readFileSync(paths.githubEnvPath, "utf8"), `DATABASE_URL=${URI}\n`, name);
    for (const call of recorded.calls) assertTransport(call);
    return { recorded, sleeps, settled, paths };
  } finally {
    recorded.restore();
    paths.cleanup();
  }
}

async function expectResetClosed(options) {
  const paths = tempPaths();
  const sleeps = [];
  const recorded = recordedFetch(roleWaitScript(options));
  try {
    const settled = await captureSettled(() => createRehearsalChild(createInput(
      recorded.fetchImpl,
      paths,
      {
        sleep: async (ms) => sleeps.push(ms),
        readyAttempts: options.readyAttempts ?? 3,
        readyDelayMs: 5,
      },
    )));
    assert.equal(
      counts(recorded.calls).uris,
      0,
      `${options.name}: connection URI ran before reset operations finished`,
    );
    assert.ok(settled.error, `${options.name}: pending or failed reset operation was treated as ready`);
    assert.equal(existsSync(paths.githubEnvPath), false, options.name);
    assert.equal(existsSync(paths.manifestPath), false, options.name);
    assert.equal(existsSync(paths.receiptPath), false, options.name);
    assert.equal(recorded.realFetches(), 0, options.name);
    for (const call of recorded.calls) assertTransport(call);
    return { recorded, sleeps, settled };
  } finally {
    recorded.restore();
    paths.cleanup();
  }
}
