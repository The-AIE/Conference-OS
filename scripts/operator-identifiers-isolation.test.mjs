/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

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
