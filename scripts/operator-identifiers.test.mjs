/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { identifiers } from "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveOperatorIdentifiers, lazyOperatorIdentifiers, loadInstallMap } from "./lib/operator-identifiers.mjs";
const template = JSON.parse(readFileSync(new URL("../config/install-database-map.json", import.meta.url), "utf8"));
const KEY = "CONFERENCEOS_DATABASE_IDENTIFIERS";
const envFor = (values) => ({ [KEY]: JSON.stringify(values) });
test("private identifiers preserve topology and branch policy", async () => {
  const { loadInstallProductionNeonTarget } = await import("./apply-production-migrations.mjs");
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
test("invalid inventory refuses guard import", () => {
  for (const value of [undefined, "", "{", "null", "[]", "{}", "false"]) {
    const env = { ...process.env };
    delete env[KEY];
    if (value !== undefined) env[KEY] = value;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e",
      'await import("./scripts/protected-database-hosts.mjs"); console.log("guard loaded");'], { env, encoding: "utf8" });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
    assert.doesNotMatch(child.stdout, /guard loaded/);
  }
});
test("every identifier is mandatory; errors omit values", () => {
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
test("inventory cannot remove installs or allow production", () => {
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
test("hosting requires team before fetch", async () => {
  const { fetchVercelProject } = await import("./ata-preview-rule.mjs");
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
test("resource errors name the missing configuration", async () => {
  const { readTrustedInstallMap: readResourceMap } = await import("./neon-rehearsal-resources.mjs");
  const previous = process.env[KEY];
  try {
    delete process.env[KEY];
    assert.throws(() => readResourceMap(import.meta.url), /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  } finally {
    process.env[KEY] = previous;
  }
});
test("operator slots refuse missing inventory", () => {
  assert.throws(() => resolveOperatorIdentifiers("@operator/canonicalProductionEndpoint", {}),
    /CONFERENCEOS_DATABASE_IDENTIFIERS is required and must be a JSON object; database operations refused/);
});
test("tracked fictional example loads the fixture from an isolated tree", () => {
  const root = new URL("../", import.meta.url);
  const files = ["config/database-identifiers.example.json", "tests/fixtures/operator-identifiers.mjs"];
  assert.deepEqual(JSON.parse(readFileSync(new URL(files[0], root), "utf8")), identifiers);
  // The index check also catches a local untracked example masking a missing commit.
  execFileSync("git", ["ls-files", "--error-unmatch", ...files], { cwd: root, stdio: "pipe" });
  const isolated = mkdtempSync(join(tmpdir(), "fictional-inventory-"));
  try {
    mkdirSync(join(isolated, "config"));
    mkdirSync(join(isolated, "tests/fixtures"), { recursive: true });
    for (const file of files) cpSync(new URL(file, root), join(isolated, file));
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { identifiers } from "./tests/fixtures/operator-identifiers.mjs";
      assert.ok(Object.keys(identifiers).length > 0);
      assert.deepEqual(JSON.parse(process.env.CONFERENCEOS_DATABASE_IDENTIFIERS), identifiers);
      for (const value of Object.values(identifiers)) assert.match(value, /example/);
    `], { cwd: isolated, env: {}, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
  } finally { rmSync(isolated, { recursive: true, force: true }); }
});
test("lazy topology and protected reads keep separate configuration boundaries", () => {
  assert.equal(loadInstallMap().installs["conference-os-vercel"].slug, "canonical");
  assert.throws(() => loadInstallMap(new URL("../config/protected-database-hosts.example.json", import.meta.url)), /Install map missing installs object/);
  for (const raw of [undefined, "{", JSON.stringify({ ...identifiers, demoPreviewProject: null })]) {
    const map = lazyOperatorIdentifiers(template, { [KEY]: raw });
    assert.equal(map.installs["conference-os-vercel"].slug, "canonical");
    assert.equal(map.installs, map.installs);
    assert.throws(() => map.installs["conference-os-demo"].neon.preview.projectId, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
    if (raw?.startsWith('{"')) assert.equal(map.installs["conference-os-vercel"].neon.production.projectId, identifiers.canonicalProductionProject);
  }
});
test("public loader rejects malformed installs and accepts fictional topology", () => {
  const dir = mkdtempSync(join(import.meta.dirname, "../tmp/install-map-"));
  const path = join(dir, "map.json");
  try {
    for (const installs of [undefined, null, [], "fictional", 7, false]) {
      writeFileSync(path, JSON.stringify({ installs }));
      assert.throws(() => loadInstallMap(path), /Install map missing installs object/);
    }
    const valid = resolveOperatorIdentifiers(template, envFor(identifiers));
    writeFileSync(path, JSON.stringify(valid));
    assert.doesNotThrow(() => assert.deepEqual(loadInstallMap(path), valid));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
