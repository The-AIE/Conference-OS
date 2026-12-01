/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";




/**
 * Resource attestation for a fresh rehearsal child, before role rotation.
 * Fixtures are hardcoded. A fake client is not a live Neon proof.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { readInstallMap } from "./rehearsal-test-fixtures.mjs";
import {
  MAX_BRANCH_LIST_PAGES,
  NEON_BRANCH_LIST_PAGINATION,
  REHEARSAL_PARENT_BRANCH_NAME,
  TRUSTED_CALLER_PATH,
  TRUSTED_EVENT_NAME,
  TRUSTED_REPOSITORY,
  attestRehearsalChildBeforeRoleRotation,
  exhaustProjectBranchList,
} from "./neon-rehearsal-cow-guard.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const GUARD_SOURCE = readFileSync(join(repoRoot, "scripts/neon-rehearsal-cow-guard.mjs"), "utf8");
const installMap = readInstallMap(import.meta.url);

const canonicalInstallEntry = Object.entries(installMap.installs).find(([, entry]) => entry?.slug === "canonical");
if (!canonicalInstallEntry) throw new Error("canonical install missing");
const CANONICAL_INSTALL_KEY = canonicalInstallEntry[0];
const CANONICAL_PREVIEW_PROJECT_ID = canonicalInstallEntry[1].neon.preview.projectId;
const mappedProduction = Object.values(installMap.installs)
  .map((entry) => entry?.neon?.production)
  .find((production) => production?.projectId && production.projectId !== CANONICAL_PREVIEW_PROJECT_ID);
if (!mappedProduction?.projectId || !mappedProduction.endpointFingerprint) {
  throw new Error("mapped production project missing");
}
const MAPPED_PRODUCTION_PROJECT_ID = mappedProduction.projectId;
const MAPPED_PRODUCTION_FINGERPRINT = mappedProduction.endpointFingerprint;
const WORKFLOW_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PR_NUMBER = "73";
const RUN_ID = "42123070538";
const CHILD_NAME = "cow/pr-73-42123070538";
const PARENT_ID = "br-parent-baseline";
const CHILD_ID = "br-child-new";
const ENDPOINT_ID = "ep-rehearsal-child";
const ENDPOINT_HOST = "ep-rehearsal-child.us-east-2.aws.neon.tech";
const PLANTED_URI = "postgresql://neondb_owner:planted-password-should-not-leak@ep-rehearsal-child.us-east-2.aws.neon.tech/neondb";

test("guard static imports stay old-callee compatible and CLI commands stay the three originals", () => {
  const imports = GUARD_SOURCE.split("\n").filter((line) => line.startsWith("import "));
  assert.deepEqual(imports, ['import { isMainModule } from "./lib/is-main.mjs";']);
  assert.match(
    GUARD_SOURCE,
    /authenticate-caller \| authenticate-delete-target \| expected-branch-name/
  );
  assert.equal(NEON_BRANCH_LIST_PAGINATION.requestQuery, "cursor");
  assert.equal(NEON_BRANCH_LIST_PAGINATION.responseCursorPath, "pagination.next");
  assert.equal(NEON_BRANCH_LIST_PAGINATION.totalField, null);
  assert.equal(
    NEON_BRANCH_LIST_PAGINATION.documentedAt,
    "https://neon.com/docs/reference/api/branches/list-project-branches"
  );
  assert.equal(REHEARSAL_PARENT_BRANCH_NAME, "schema-rehearsal-baseline");
  assert.notEqual(CANONICAL_PREVIEW_PROJECT_ID, MAPPED_PRODUCTION_PROJECT_ID);
  assert.match(MAPPED_PRODUCTION_FINGERPRINT, /^ep-[a-z0-9-]+$/);
  assert.equal(
    Object.values(installMap.installs).filter((entry) => entry.slug === "canonical").length,
    1
  );
});

function context() {
  return {
    eventName: TRUSTED_EVENT_NAME,
    repository: TRUSTED_REPOSITORY,
    workflowRef: `${TRUSTED_CALLER_PATH}@refs/heads/main`,
    workflowSha: WORKFLOW_SHA,
    prNumber: PR_NUMBER,
    runId: RUN_ID,
    jobId: "provision",
  };
}

function parentBranch(overrides = {}) {
  return {
    id: PARENT_ID,
    project_id: CANONICAL_PREVIEW_PROJECT_ID,
    name: "schema-rehearsal-baseline",
    default: false,
    protected: true,
    ...overrides,
  };
}

function childBranch(overrides = {}) {
  return {
    id: CHILD_ID,
    project_id: CANONICAL_PREVIEW_PROJECT_ID,
    parent_id: PARENT_ID,
    name: CHILD_NAME,
    default: false,
    protected: false,
    ...overrides,
  };
}

function endpoint(overrides = {}) {
  return {
    id: ENDPOINT_ID,
    host: ENDPOINT_HOST,
    branch_id: CHILD_ID,
    project_id: CANONICAL_PREVIEW_PROJECT_ID,
    type: "read_write",
    ...overrides,
  };
}

/**
 * @param {{
 *   pages?: Array<{ status?: number, body?: unknown }>,
 *   created?: { status?: number, body?: unknown },
 *   fetched?: { status?: number, body?: unknown },
 *   endpoints?: { status?: number, body?: unknown },
 * }} [script]
 */
function scriptedClient(script = {}) {
  const calls = { list: [], create: 0, get: 0, endpoints: 0, rotate: 0, mutation: 0 };
  const pages = script.pages ?? [
    {
      status: 200,
      body: {
        branches: [{ id: "br-main", project_id: CANONICAL_PREVIEW_PROJECT_ID, name: "main", default: true, protected: false }],
        pagination: { next: "cursor-2", total: 1 },
      },
    },
    {
      status: 200,
      body: {
        branches: [parentBranch()],
        pagination: { sort_by: "updated_at" },
      },
    },
  ];
  const createdBranch = childBranch();
  const client = {
    calls,
    async listBranches(cursor) {
      calls.list.push(cursor);
      const page = pages[calls.list.length - 1];
      if (!page) throw new Error("no scripted page");
      return page;
    },
    async createBranch() {
      calls.create += 1;
      return script.created ?? {
        status: 201,
        body: { branch: createdBranch, connection_uris: [{ uri: PLANTED_URI }] },
      };
    },
    async getBranch() {
      calls.get += 1;
      return script.fetched ?? { status: 200, body: { branch: childBranch() } };
    },
    async listEndpoints() {
      calls.endpoints += 1;
      return script.endpoints ?? { status: 200, body: { endpoints: [endpoint()] } };
    },
    rotateRole() {
      calls.rotate += 1;
      throw new Error("rotateRole called");
    },
    resetPassword() {
      calls.rotate += 1;
      throw new Error("resetPassword called");
    },
  };
  return client;
}

function input(client, overrides = {}) {
  return {
    projectId: CANONICAL_PREVIEW_PROJECT_ID,
    installMap,
    prNumber: PR_NUMBER,
    runId: RUN_ID,
    context: context(),
    client,
    onMutation() {
      client.calls.mutation += 1;
      throw new Error("onMutation called");
    },
    ...overrides,
  };
}

test("exhaustive pagination attests a fresh child and does not rotate or copy the connection URI", async () => {
  const client = scriptedClient();
  const manifest = await attestRehearsalChildBeforeRoleRotation(input(client));
  assert.deepEqual(client.calls.list, [undefined, "cursor-2"]);
  assert.equal(client.calls.create, 1);
  assert.equal(client.calls.get, 1);
  assert.equal(client.calls.endpoints, 1);
  assert.equal(client.calls.rotate, 0);
  assert.equal(client.calls.mutation, 0);
  assert.equal(manifest.projectId, CANONICAL_PREVIEW_PROJECT_ID);
  assert.deepEqual(manifest.parent, { id: PARENT_ID, name: "schema-rehearsal-baseline" });
  assert.deepEqual(manifest.child, { id: CHILD_ID, name: CHILD_NAME });
  assert.deepEqual(manifest.endpoint, { id: ENDPOINT_ID, host: ENDPOINT_HOST });
  assert.equal(manifest.workflowSha, WORKFLOW_SHA);
  assert.equal(manifest.context.repository, TRUSTED_REPOSITORY);
  const encoded = JSON.stringify(manifest);
  assert.equal(encoded.includes("planted-password-should-not-leak"), false);
  assert.equal(encoded.includes("postgresql://"), false);
  assert.equal(encoded.includes(PLANTED_URI), false);
});

/**
 * @param {Parameters<typeof scriptedClient>[0]} script
 * @param {RegExp} pattern
 * @param {{ projectId?: string, installMap?: unknown }} [overrides]
 * @param {{ create?: number, get?: number, endpoints?: number, list?: number }} [counts]
 */
async function rejectsBeforeMutation(script, pattern, overrides = {}, counts = {}) {
  const client = scriptedClient(script);
  await assert.rejects(
    () => attestRehearsalChildBeforeRoleRotation(input(client, overrides)),
    pattern
  );
  assert.equal(client.calls.rotate, 0);
  assert.equal(client.calls.mutation, 0);
  if (counts.create != null) assert.equal(client.calls.create, counts.create);
  if (counts.get != null) assert.equal(client.calls.get, counts.get);
  if (counts.endpoints != null) assert.equal(client.calls.endpoints, counts.endpoints);
  if (counts.list != null) assert.equal(client.calls.list.length, counts.list);
  return client;
}

test("a tampered canonical preview pointing at mapped production fails before any API call", async () => {
  const altered = structuredClone(installMap);
  altered.installs[CANONICAL_INSTALL_KEY].neon.preview.projectId = MAPPED_PRODUCTION_PROJECT_ID;
  await rejectsBeforeMutation(undefined, /production project/, {
    projectId: MAPPED_PRODUCTION_PROJECT_ID,
    installMap: altered,
  }, { list: 0, create: 0, get: 0, endpoints: 0 });
  await rejectsBeforeMutation(undefined, /production project/, {
    projectId: CANONICAL_PREVIEW_PROJECT_ID,
    installMap: altered,
  }, { list: 0, create: 0 });
});

test("selecting the mapped production project against the real map fails before any API call", async () => {
  await rejectsBeforeMutation(undefined, /not the canonical preview project/, {
    projectId: MAPPED_PRODUCTION_PROJECT_ID,
  }, { list: 0, create: 0 });
});

test("partial, malformed, duplicate, and non-cursor pagination fail before create", async () => {
  await rejectsBeforeMutation({
    pages: [
      { status: 200, body: { branches: [parentBranch()], pagination: { next: "cursor-2" } } },
      { status: 503, body: { message: "unavailable" } },
    ],
  }, /branch list page status 503/, {}, { create: 0, list: 2 });

  await rejectsBeforeMutation({
    pages: [{ status: 200, body: { branches: [{ name: "schema-rehearsal-baseline" }] } }],
  }, /malformed/, {}, { create: 0 });

  await rejectsBeforeMutation({
    pages: [
      { status: 200, body: { branches: [parentBranch()], pagination: { next: "again" } } },
      { status: 200, body: { branches: [parentBranch({ id: "br-other" })], pagination: { next: "again" } } },
    ],
  }, /pagination cursor repeated/, {}, { create: 0 });

  await rejectsBeforeMutation({
    pages: [
      { status: 200, body: { branches: [parentBranch()], pagination: { next: "cursor-2" } } },
      { status: 200, body: { branches: [parentBranch()], pagination: {} } },
    ],
  }, /duplicate branch id/, {}, { create: 0 });

  const looping = {
    pages: Array.from({ length: MAX_BRANCH_LIST_PAGES + 1 }, (_, index) => ({
      status: 200,
      body: {
        branches: [{ id: `br-page-${index}`, project_id: CANONICAL_PREVIEW_PROJECT_ID, name: `page-${index}` }],
        pagination: { next: `cursor-${index + 1}` },
      },
    })),
  };
  const client = await rejectsBeforeMutation(looping, /page cap/, {}, { create: 0 });
  assert.equal(client.calls.list.length, MAX_BRANCH_LIST_PAGES);
});

test("missing, ambiguous, or wrong-project parent fails before create", async () => {
  await rejectsBeforeMutation({
    pages: [{ status: 200, body: { branches: [{ id: "br-main", project_id: CANONICAL_PREVIEW_PROJECT_ID, name: "main" }] } }],
  }, /parent branch schema-rehearsal-baseline is missing/, {}, { create: 0 });

  await rejectsBeforeMutation({
    pages: [{
      status: 200,
      body: { branches: [parentBranch(), parentBranch({ id: "br-parent-other" })] },
    }],
  }, /ambiguous/, {}, { create: 0 });

  await rejectsBeforeMutation({
    pages: [{
      status: 200,
      body: { branches: [parentBranch({ project_id: MAPPED_PRODUCTION_PROJECT_ID })] },
    }],
  }, /parent project does not match/, {}, { create: 0 });
});

test("an expected child name already in the inventory fails before create", async () => {
  await rejectsBeforeMutation({
    pages: [{
      status: 200,
      body: {
        branches: [
          parentBranch(),
          { id: "br-old-child", project_id: CANONICAL_PREVIEW_PROJECT_ID, name: CHILD_NAME },
        ],
      },
    }],
  }, /already in the inventory/, {}, { create: 0 });
});

test("one wrong binding fails closed and does not rotate", async () => {
  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ id: "br-created-a" }), connection_uris: [{ uri: PLANTED_URI }] } },
    fetched: { status: 200, body: { branch: childBranch({ id: "br-fetched-b" }) } },
  }, /disagree on id/, {}, { create: 1, get: 1, endpoints: 0 });

  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ id: PARENT_ID }) } },
    fetched: { status: 200, body: { branch: childBranch({ id: PARENT_ID }) } },
  }, /equals the parent id/, {}, { endpoints: 0 });

  await rejectsBeforeMutation({
    pages: [{
      status: 200,
      body: {
        branches: [
          parentBranch(),
          { id: CHILD_ID, project_id: CANONICAL_PREVIEW_PROJECT_ID, name: "some-other-branch" },
        ],
      },
    }],
  }, /already in the pre-create inventory/, {}, { create: 1, endpoints: 0 });

  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ parent_id: "br-not-the-parent" }) } },
    fetched: { status: 200, body: { branch: childBranch({ parent_id: "br-not-the-parent" }) } },
  }, /parent_id does not match/, {}, { endpoints: 0 });

  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ default: true }) } },
    fetched: { status: 200, body: { branch: childBranch({ default: true }) } },
  }, /default must be false/, {}, { endpoints: 0 });

  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ protected: true }) } },
    fetched: { status: 200, body: { branch: childBranch({ protected: true }) } },
  }, /protected must be false/, {}, { endpoints: 0 });

  await rejectsBeforeMutation({
    created: { status: 201, body: { branch: childBranch({ project_id: MAPPED_PRODUCTION_PROJECT_ID }) } },
    fetched: { status: 200, body: { branch: childBranch({ project_id: MAPPED_PRODUCTION_PROJECT_ID }) } },
  }, /project_id does not match/, {}, { endpoints: 0 });

  await rejectsBeforeMutation({
    endpoints: {
      status: 200,
      body: { endpoints: [endpoint({ branch_id: "br-wrong-branch", host: ENDPOINT_HOST })] },
    },
  }, /endpoint branch id does not match the child/, {}, { endpoints: 1 });

  await rejectsBeforeMutation({
    endpoints: {
      status: 200,
      body: {
        endpoints: [endpoint({
          id: MAPPED_PRODUCTION_FINGERPRINT,
          host: `${MAPPED_PRODUCTION_FINGERPRINT}.us-east-2.aws.neon.tech`,
        })],
      },
    },
  }, /production fingerprint/, {}, { endpoints: 1 });
});

test("create and GET errors do not echo a planted connection URI", async () => {
  const client = scriptedClient({
    created: { status: 500, body: { uri: PLANTED_URI, message: PLANTED_URI } },
  });
  await assert.rejects(
    () => attestRehearsalChildBeforeRoleRotation(input(client)),
    (err) => {
      assert.match(String(/** @type {Error} */ (err).message), /create branch status 500/);
      assert.equal(String(/** @type {Error} */ (err).message).includes("planted-password-should-not-leak"), false);
      assert.equal(String(/** @type {Error} */ (err).message).includes("postgresql://"), false);
      return true;
    }
  );
  assert.equal(client.calls.rotate, 0);
  assert.equal(client.calls.mutation, 0);
  assert.equal(client.calls.get, 0);
});

/**
 * @param {string} message
 * @param {string[]} secrets
 */
function assertSecretsAbsent(message, secrets) {
  for (const secret of secrets) {
    assert.equal(message.includes(secret), false, secret);
  }
  assert.equal(message.includes("postgresql://"), false);
  assert.equal(message.includes("fixture_password"), false);
  assert.equal(message.includes("fixture_user"), false);
}

test("unrelated password-reset and api-key branch names with an opaque cursor attest the fresh child", async () => {
  const passwordName = "preview/fix/password-reset";
  const apiKeyName = "preview/fix/api-key-management";
  const cursor = "opaque-password-api-key-cursor";
  const client = scriptedClient({
    pages: [
      {
        status: 200,
        body: {
          branches: [
            {
              id: "br-preview-reset",
              project_id: CANONICAL_PREVIEW_PROJECT_ID,
              name: passwordName,
              default: false,
              protected: false,
            },
            {
              id: "br-preview-keys",
              project_id: CANONICAL_PREVIEW_PROJECT_ID,
              name: apiKeyName,
              default: false,
              protected: false,
            },
          ],
          pagination: { next: cursor },
        },
      },
      {
        status: 200,
        body: { branches: [parentBranch()] },
      },
    ],
  });
  const manifest = await attestRehearsalChildBeforeRoleRotation(input(client));
  assert.deepEqual(client.calls.list, [undefined, cursor]);
  assert.equal(client.calls.create, 1);
  assert.equal(client.calls.get, 1);
  assert.equal(client.calls.endpoints, 1);
  assert.equal(client.calls.rotate, 0);
  assert.equal(client.calls.mutation, 0);
  assert.equal(manifest.parent.name, "schema-rehearsal-baseline");
  assert.equal(manifest.child.name, CHILD_NAME);
  const encoded = JSON.stringify(manifest);
  assert.equal(encoded.includes(passwordName), false);
  assert.equal(encoded.includes(apiKeyName), false);
  assert.equal(encoded.includes(cursor), false);
  assert.equal(encoded.includes("password"), false);
  assert.equal(encoded.includes("api-key"), false);
  assert.equal(encoded.includes("api_key"), false);
});

test("documented created_by avatar and opaque URI or Bearer cursors attest without entering the manifest", async () => {
  const avatar = "https://example.com/avatar.png";
  const operator = "Fixture operator";
  const uriCursor = "opaque://position-2";
  const bearerCursor = "Bearer next-position";
  const plantedCursor = "postgresql://fixture_user:fixture_password@fixture.invalid/neondb";
  const unrelated = "preview/arbitrary-operator";
  const createdBy = { name: operator, image: avatar };
  const client = scriptedClient({
    pages: [
      {
        status: 200,
        body: {
          branches: [{
            id: "br-unrelated-meta",
            project_id: CANONICAL_PREVIEW_PROJECT_ID,
            name: unrelated,
            default: false,
            protected: false,
            created_by: createdBy,
            connection_uri: plantedCursor,
            password: "fixture_password",
            api_key: "napi_live_key_should_not_leak",
          }],
          pagination: { next: uriCursor },
        },
      },
      {
        status: 200,
        body: {
          branches: [parentBranch({ created_by: createdBy })],
          pagination: { next: bearerCursor },
        },
      },
      {
        status: 200,
        body: {
          branches: [{
            id: "br-last-page",
            project_id: CANONICAL_PREVIEW_PROJECT_ID,
            name: "preview/fix/password-reset",
            default: false,
            protected: false,
            created_by: createdBy,
          }],
          pagination: { next: plantedCursor },
        },
      },
      {
        status: 200,
        body: { branches: [] },
      },
    ],
    created: {
      status: 201,
      body: {
        branch: childBranch({ created_by: createdBy }),
        connection_uris: [{ uri: PLANTED_URI }],
      },
    },
    fetched: {
      status: 200,
      body: { branch: childBranch({ created_by: createdBy }) },
    },
  });
  const manifest = await attestRehearsalChildBeforeRoleRotation(input(client));
  assert.deepEqual(client.calls.list, [undefined, uriCursor, bearerCursor, plantedCursor]);
  assert.equal(client.calls.create, 1);
  assert.equal(client.calls.get, 1);
  assert.equal(client.calls.endpoints, 1);
  assert.equal(client.calls.rotate, 0);
  assert.equal(client.calls.mutation, 0);
  assert.equal(manifest.child.name, CHILD_NAME);
  assert.equal(manifest.parent.name, "schema-rehearsal-baseline");
  const encoded = JSON.stringify(manifest);
  for (const absent of [
    avatar,
    operator,
    uriCursor,
    bearerCursor,
    plantedCursor,
    unrelated,
    "preview/fix/password-reset",
    "fixture_password",
    "napi_live_key_should_not_leak",
    "https://",
    "Bearer",
    "postgresql://",
    "created_by",
  ]) {
    assert.equal(encoded.includes(absent), false, absent);
  }
});

test("duplicate URI ids and malformed endpoint identities are not printed and do not mutate", async () => {
  const planted = "postgresql://fixture_user:fixture_password@fixture.invalid/neondb";
  const key = "napi_live_key_should_not_leak";
  const secrets = [planted, key, "fixture_password", "fixture_user", "fixture.invalid"];
  let calls = 0;
  let leaked = "";
  try {
    await exhaustProjectBranchList(async () => {
      calls += 1;
      return {
        status: 200,
        body: {
          branches: [
            { id: planted, name: "main", project_id: CANONICAL_PREVIEW_PROJECT_ID },
            { id: planted, name: "schema-rehearsal-baseline", project_id: CANONICAL_PREVIEW_PROJECT_ID },
          ],
        },
      };
    });
  } catch (err) {
    leaked = String(/** @type {Error} */ (err).message);
  }
  assert.match(leaked, /malformed/);
  assertSecretsAbsent(leaked, secrets);
  assert.equal(calls, 1);

  const thrownList = scriptedClient();
  thrownList.listBranches = async () => {
    throw new Error(`${planted} Bearer ${key} password=fixture_password`);
  };
  const cases = [
    [{
      pages: [{
        status: 200,
        body: { branches: [parentBranch()], pagination: { next: 2 } },
      }],
    }, /pagination\.next is malformed/, { create: 0 }],
    [{
      pages: [{ status: planted, body: { message: planted, api_key: key } }],
    }, /branch list page status malformed/, { create: 0 }],
    [{
      endpoints: {
        status: 200,
        body: { endpoints: [endpoint({ id: planted, host: ENDPOINT_HOST })] },
      },
    }, /malformed/, { create: 1, endpoints: 1 }],
    [{
      endpoints: {
        status: 200,
        body: { endpoints: [endpoint({ host: planted })] },
      },
    }, /malformed/, { create: 1, endpoints: 1 }],
    [{
      endpoints: {
        status: 200,
        body: { endpoints: [endpoint({ branch_id: planted })] },
      },
    }, /malformed/, { create: 1, endpoints: 1 }],
    [{
      created: { status: planted, body: { message: planted, uri: planted, api_key: key } },
    }, /create branch status malformed/, { create: 1, get: 0, endpoints: 0 }],
  ];
  for (const [script, pattern, counts] of cases) {
    const client = scriptedClient(script);
    let message = "";
    await assert.rejects(
      () => attestRehearsalChildBeforeRoleRotation(input(client)),
      (err) => {
        message = String(/** @type {Error} */ (err).message);
        assert.match(message, pattern);
        return true;
      }
    );
    assertSecretsAbsent(message, secrets);
    assert.equal(client.calls.rotate, 0);
    assert.equal(client.calls.mutation, 0);
    if (counts.create != null) assert.equal(client.calls.create, counts.create);
    if (counts.get != null) assert.equal(client.calls.get, counts.get);
    if (counts.endpoints != null) assert.equal(client.calls.endpoints, counts.endpoints);
  }

  let thrownMessage = "";
  await assert.rejects(
    () => attestRehearsalChildBeforeRoleRotation(input(thrownList)),
    (err) => {
      thrownMessage = String(/** @type {Error} */ (err).message);
      assert.match(thrownMessage, /branch list page failed/);
      return true;
    }
  );
  assertSecretsAbsent(thrownMessage, secrets);
  assert.equal(thrownList.calls.create, 0);
  assert.equal(thrownList.calls.rotate, 0);
  assert.equal(thrownList.calls.mutation, 0);

  const endpointThrow = scriptedClient();
  endpointThrow.listEndpoints = async () => {
    endpointThrow.calls.endpoints += 1;
    throw new Error(`${planted} ${key}`);
  };
  let endpointMessage = "";
  await assert.rejects(
    () => attestRehearsalChildBeforeRoleRotation(input(endpointThrow)),
    (err) => {
      endpointMessage = String(/** @type {Error} */ (err).message);
      assert.match(endpointMessage, /list endpoints failed/);
      return true;
    }
  );
  assertSecretsAbsent(endpointMessage, secrets);
  assert.equal(endpointThrow.calls.rotate, 0);
  assert.equal(endpointThrow.calls.mutation, 0);
  assert.equal(endpointThrow.calls.endpoints, 1);
});
