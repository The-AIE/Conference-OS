/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { identifiers } from "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { loadInstallProductionNeonTarget } from "./apply-production-migrations.mjs";
import { readTrustedInstallMap as readResourceMap } from "./neon-rehearsal-resources.mjs";
import { fetchVercelProject } from "./ata-preview-rule.mjs";

const template = JSON.parse(readFileSync(new URL("../config/install-database-map.json", import.meta.url), "utf8"));
const envFor = (values) => ({ CONFERENCEOS_DATABASE_IDENTIFIERS: JSON.stringify(values) });

test("private identifiers fill every committed slot without changing install or branch policy", () => {
  const map = resolveOperatorIdentifiers(template, envFor(identifiers));
  assert.deepEqual(Object.keys(map.installs), Object.keys(template.installs));
  for (const [key, install] of Object.entries(map.installs)) {
    assert.equal(install.pinBranch, template.installs[key].pinBranch);
    assert.equal(install.controlledApplyBranch, template.installs[key].controlledApplyBranch);
    assert.match(install.neon.production.endpointFingerprint, /^ep-example-/);
    const target = loadInstallProductionNeonTarget(key);
    assert.equal(target.projectId, install.neon.production.projectId);
    assert.equal(target.endpointFingerprint, install.neon.production.endpointFingerprint);
  }
});

test("missing or malformed private configuration refuses before a guard can load", () => {
  for (const value of [undefined, "", "{", "null", "[]", "{}", "false"]) {
    const env = { ...process.env };
    delete env.CONFERENCEOS_DATABASE_IDENTIFIERS;
    if (value !== undefined) env.CONFERENCEOS_DATABASE_IDENTIFIERS = value;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e",
      'await import("./scripts/protected-database-hosts.mjs"); console.log("guard loaded");'], { env, encoding: "utf8" });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
    assert.doesNotMatch(child.stdout, /guard loaded/);
  }
});

test("each private identifier is mandatory and validates without echoing its value", () => {
  for (const key of Object.keys(identifiers)) {
    for (const invalid of [undefined, "", null, 123, {}, "sensitive-value/path", "line\nbreak"]) {
      const values = { ...identifiers, [key]: invalid };
      assert.throws(() => resolveOperatorIdentifiers(template, envFor(values)), (error) => {
        assert.match(error.message, /missing or invalid/);
        assert.ok(error.message.includes(key));
        assert.ok(!error.message.includes("sensitive-value"));
        return true;
      });
    }
  }
  assert.throws(() => resolveOperatorIdentifiers(template, envFor({ ...identifiers, canonicalProductionEndpoint: "not-an-endpoint" })), /canonicalProductionEndpoint/);
});

test("private configuration cannot remove installs or create a fallback safe list", () => {
  const env = envFor({ ...identifiers, installs: {} });
  const map = resolveOperatorIdentifiers(template, env);
  assert.equal(Object.keys(map.installs).length, Object.keys(template.installs).length);
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const m = await import("./scripts/protected-database-hosts.mjs");
    if (m.SAFE_DATABASE_HOST_FINGERPRINTS.length) throw new Error("safe list returned");
    for (const endpoint of ${JSON.stringify([identifiers.canonicalProductionEndpoint, identifiers.pinnedProductionEndpoint, identifiers.demoProductionEndpoint])}) {
      for (const pooled of ["", "-pooler"]) {
        if (!m.matchesProtectedDatabaseHost(endpoint + pooled + ".us-east-1.aws.neon.tech", [...m.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS])) throw new Error("production allowed");
      }
    }
  `], { env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
});

test("hosting checks refuse missing team before fetch and scope valid requests", async () => {
  const previous = process.env.VERCEL_TEAM_ID;
  let calls = 0;
  try {
    delete process.env.VERCEL_TEAM_ID;
    await assert.rejects(() => fetchVercelProject("example-project", "fixture-token", async () => { calls++; }), /VERCEL_TEAM_ID/);
    assert.equal(calls, 0);
    process.env.VERCEL_TEAM_ID = "team_example";
    const result = await fetchVercelProject("example-project", "fixture-token", async (url) => {
      calls++;
      assert.equal(new URL(url).searchParams.get("teamId"), "team_example");
      return new Response('{"id":"example-project"}');
    });
    assert.equal(result.id, "example-project");
    assert.equal(calls, 1);
  } finally {
    if (previous === undefined) delete process.env.VERCEL_TEAM_ID;
    else process.env.VERCEL_TEAM_ID = previous;
  }
});

test("resource map boundary preserves the actionable configuration error", () => {
  const previous = process.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
  try {
    delete process.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
    assert.throws(() => readResourceMap(import.meta.url), /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  } finally {
    process.env.CONFERENCEOS_DATABASE_IDENTIFIERS = previous;
  }
});
