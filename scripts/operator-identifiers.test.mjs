/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { identifiers } from "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";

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
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
});


test("fictional fixture and Vitest import from main plus the PR diff without the example", () => {
  const root = new URL("../", import.meta.url);
  const paths = ["config", "tests/fixtures", "scripts", "src", "package.json",
    "tsconfig.json", "vitest.config.ts", "tests/unit"];
  // Only read main's objects; apply the working diff so the check also runs before commit.
  const patch = execFileSync("git", ["diff", "--binary", "origin/main", "--", ...paths], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
  const archive = execFileSync("git", ["archive", "origin/main", ...paths], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  mkdirSync(new URL("../tmp/", import.meta.url), { recursive: true });
  const isolated = mkdtempSync(new URL("../tmp/fictional-inventory-", import.meta.url));
  try {
    execFileSync("tar", ["-x", "-C", isolated], { input: archive });
    execFileSync("git", ["init", "--quiet", isolated]);
    if (patch.length) execFileSync("git", ["apply"], { cwd: isolated, input: patch });
    symlinkSync(new URL("../node_modules", import.meta.url), join(isolated, "node_modules"), "dir");
    // Reuse installed/generated dependencies only, never local configuration.
    mkdirSync(join(isolated, "src/generated"), { recursive: true });
    symlinkSync(new URL("../src/generated/prisma", import.meta.url), join(isolated, "src/generated/prisma"), "dir");
    const env = { PATH: process.env.PATH, NODE_ENV: "test" };
    const checkImports = () => {
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import { identifiers } from "./tests/fixtures/operator-identifiers.mjs";
        import { loadConfigFromFile } from "vite";
        assert.ok(Object.keys(identifiers).length > 0);
        for (const value of Object.values(identifiers)) assert.match(value, /example/);
        const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, "vitest.config.ts");
        assert.ok(loaded.config.test.include.includes("tests/unit/**/*.test.ts"));
        assert.deepEqual(JSON.parse(process.env.CONFERENCEOS_DATABASE_IDENTIFIERS), identifiers);
      `], { cwd: isolated, env, encoding: "utf8", timeout: 30_000 });
      assert.equal(child.status, 0, child.stderr);
    };
    checkImports();
    // Reproduce the review input omission, rather than hiding it with a local copy.
    rmSync(join(isolated, "config/database-identifiers.example.json"));
    checkImports();
    const focused = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2",
      "tests/unit/bootstrap-production-keys.test.ts", "tests/unit/status.test.ts",
      "tests/unit/status-route.test.ts", "tests/unit/resend.test.ts"],
    { cwd: isolated, env, encoding: "utf8", timeout: 180_000 });
    assert.equal(focused.status, 0, focused.stdout + focused.stderr);
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
});
