#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  EXAMPLE_INSTALL_MAP_REFUSAL,
  isDeploymentGuardContext,
  isExampleInstallDatabaseMap,
  loadInstallDatabaseMap,
} from "./install-database-map.mjs";

const EXAMPLE_ENTRY = {
  neon: { production: { endpointFingerprint: "ep-example-prod" }, preview: { endpointFingerprint: "ep-example-preview" } },
};

const REAL_MAP = {
  installs: {
    "conference-os-vercel": {
      slug: "canonical",
      pinBranch: "release",
      vercelProject: "conference-os-vercel",
      neon: {
        production: { projectId: "prj-operator", endpointFingerprint: "ep-operator-prod" },
        preview: { projectId: "prj-operator-preview", endpointFingerprint: "ep-operator-preview" },
      },
    },
  },
};

function load(env) {
  return loadInstallDatabaseMap({ env, fresh: true });
}

test("deployment context is Vercel production or preview, or CI outside a unit runner", () => {
  assert.equal(isDeploymentGuardContext({ VERCEL: "1" }), true);
  assert.equal(isDeploymentGuardContext({ VERCEL_ENV: "production" }), true);
  assert.equal(isDeploymentGuardContext({ VERCEL_ENV: "preview" }), true);
  assert.equal(isDeploymentGuardContext({ CI: "true" }), true);
  assert.equal(isDeploymentGuardContext({ VITEST: "1", NODE_ENV: "test", CI: "true" }), false);
  // VITEST alone, without Vitest's NODE_ENV=test, does not opt a CI build out.
  assert.equal(isDeploymentGuardContext({ VITEST: "1", CI: "true" }), true);
  assert.equal(isDeploymentGuardContext({ VITEST: "1", NODE_ENV: "production", CI: "true" }), true);
  assert.equal(isDeploymentGuardContext({ VITEST: "1", NODE_ENV: "test", VERCEL_ENV: "production" }), true);
  assert.equal(isDeploymentGuardContext({}), false);
});

test("a missing path does not fall through to the example", () => {
  const loaded = load({ INSTALL_DATABASE_MAP_PATH: "/nonexistent/install-map.json" });
  assert.equal(loaded.ok, false);
  assert.match(loaded.error, /could not be read/);
});

test("unparseable JSON is not an empty denylist", () => {
  const loaded = load({ INSTALL_DATABASE_MAP_JSON: "{not json" });
  assert.equal(loaded.ok, false);
  assert.match(loaded.error, /not valid JSON/);
});

test("an empty installs object is refused, not accepted as protecting nothing", () => {
  const loaded = load({ INSTALL_DATABASE_MAP_JSON: JSON.stringify({ installs: {} }) });
  assert.equal(loaded.ok, false);
  assert.match(loaded.error, /Refusing to protect nothing/);
});

test("an install entry that cannot protect its production database is refused", () => {
  for (const installs of [
    { broken: {} },
    { broken: null },
    { broken: [] },
    { broken: { neon: {} } },
    { broken: { neon: { production: { endpointFingerprint: "   " } } } },
    { ok: REAL_MAP.installs["conference-os-vercel"], broken: { neon: { production: {} } } },
  ]) {
    const loaded = load({ INSTALL_DATABASE_MAP_JSON: JSON.stringify({ installs }) });
    assert.equal(loaded.ok, false, JSON.stringify(installs));
    assert.match(loaded.error, /endpointFingerprint/);
  }
});

test("a non-example document supplied as JSON is accepted and is not the example", () => {
  const loaded = load({ INSTALL_DATABASE_MAP_JSON: JSON.stringify(REAL_MAP), CI: "true" });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.example, false);
  assert.equal(isExampleInstallDatabaseMap(loaded.map), false);
});

test("the committed example is detected, including when pasted into the env var", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "install-map-"));
  const file = path.join(dir, "map.json");
  writeFileSync(file, JSON.stringify({ _example: true, installs: { "example-conf": EXAMPLE_ENTRY } }));
  const viaPath = load({ INSTALL_DATABASE_MAP_PATH: file });
  assert.equal(viaPath.ok, true);
  assert.equal(viaPath.example, true);
  const viaJson = load({ INSTALL_DATABASE_MAP_JSON: JSON.stringify({ _example: true, installs: { "example-conf": EXAMPLE_ENTRY } }) });
  assert.equal(viaJson.ok, true);
  assert.equal(viaJson.example, true);
});

test("a deployment never runs on the example map", () => {
  const example = JSON.stringify({ _example: true, installs: { "example-conf": EXAMPLE_ENTRY } });
  for (const env of [{ CI: "true" }, { VERCEL: "1" }, { VERCEL_ENV: "preview" }, { VERCEL_ENV: "production", VITEST: "1", NODE_ENV: "test" }, { CI: "true", VITEST: "1" }]) {
    const loaded = load({ ...env, INSTALL_DATABASE_MAP_JSON: example });
    assert.equal(loaded.ok, false, JSON.stringify(env));
    assert.equal(loaded.error, EXAMPLE_INSTALL_MAP_REFUSAL);
    assert.equal(loaded.map, null);
  }
  // Local development and unit runners may load it.
  assert.equal(load({ INSTALL_DATABASE_MAP_JSON: example }).ok, true);
  assert.equal(load({ VITEST: "1", NODE_ENV: "test", CI: "true", INSTALL_DATABASE_MAP_JSON: example }).ok, true);
});
