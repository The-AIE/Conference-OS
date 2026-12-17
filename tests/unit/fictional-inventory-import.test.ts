/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "vitest";
const INVENTORY_ENV = "CONFERENCEOS_DATABASE_IDENTIFIERS";

test("fictional fixture and Vitest import from main plus the PR diff without the example", { timeout: 300_000 }, async () => {
  const { execFileSync } = await import("node:child_process"), { symlinkSync } = await import("node:fs"), join = resolve;
  const root = new URL("../../", import.meta.url); const paths = ["config", "tests", "scripts", "src", "package.json",
    "tsconfig.json", "vitest.config.ts"]; const patch = execFileSync("git", ["diff", "--binary", "origin/main", "--", ...paths], { cwd: root, maxBuffer: 16 * 1024 * 1024 }); const archive = execFileSync("git", ["archive", "origin/main", ...paths], { cwd: root, maxBuffer: 64 * 1024 * 1024 }); mkdirSync(new URL("../../tmp/", import.meta.url), { recursive: true }); const isolated = mkdtempSync(fileURLToPath(new URL("../../tmp/fictional-inventory-", import.meta.url))); try {
    execFileSync("tar", ["-x", "-C", isolated], { input: archive }); execFileSync("git", ["init", "--quiet", isolated]); if (patch.length) execFileSync("git", ["apply"], { cwd: isolated, input: patch }); symlinkSync(new URL("../../node_modules", import.meta.url), join(isolated, "node_modules"), "dir"); mkdirSync(join(isolated, "src/generated"), { recursive: true }); symlinkSync(new URL("../../src/generated/prisma", import.meta.url), join(isolated, "src/generated/prisma"), "dir"); const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: "test" }; const checkImports = () => {
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import { identifiers } from "./tests/fixtures/operator-identifiers.mjs";
        import { loadConfigFromFile } from "vite";
        assert.ok(Object.keys(identifiers).length > 0);
        for (const value of Object.values(identifiers)) assert.match(value, /example/);
        const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, "vitest.config.ts");
        assert.ok(loaded.config.test.include.includes("tests/unit/**/*.test.ts"));
        assert.deepEqual(JSON.parse(process.env.${INVENTORY_ENV}), identifiers);
      `], { cwd: isolated, env, encoding: "utf8", timeout: 30_000 }); assert.equal(child.status, 0, child.stderr);
    }; checkImports(); rmSync(join(isolated, "config/database-identifiers.example.json")); checkImports(); const focused = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2",
      "tests/unit/bootstrap-production-keys.test.ts", "tests/unit/status.test.ts",
      "tests/unit/status-route.test.ts", "tests/unit/resend.test.ts"],
    { cwd: isolated, env, encoding: "utf8", timeout: 180_000 }); assert.equal(focused.status, 0, focused.stdout + focused.stderr);
  } finally { rmSync(isolated, { recursive: true, force: true }); }
});
