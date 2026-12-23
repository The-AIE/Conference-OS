/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const example = fileURLToPath(new URL("../config/examples/content-pack", import.meta.url));
const tsxLoader = pathToFileURL(join(repo, "node_modules/tsx/dist/loader.mjs")).href;

function run(dir, options = {}) {
  const env = { ...process.env, ...options.extraEnv, TSX_TSCONFIG_PATH: join(repo, "tsconfig.json") };
  delete env.CONTENT_PACK_GIT_URL;
  if (dir === undefined) delete env.CONTENT_PACK_DIR;
  else env.CONTENT_PACK_DIR = dir;
  if (options.nodeEnv === null) delete env.NODE_ENV;
  else if (options.nodeEnv !== undefined) env.NODE_ENV = options.nodeEnv;
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      tsxLoader,
      join(repo, "scripts/check-content-pack.ts"),
    ],
    { cwd: options.cwd ?? repo, env, encoding: "utf8" },
  );
}

function envWorkspace() {
  const cwd = mkdtempSync(join(tmpdir(), "content-pack-env-"));
  const bad = mkdtempSync(join(tmpdir(), "content-pack-env-bad-"));
  return {
    cwd,
    bad,
    cleanup() {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(bad, { recursive: true, force: true });
    },
  };
}

test("an unset content pack exits 0 and says neutral defaults", () => {
  const workspace = envWorkspace();
  try {
    const result = run(undefined, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /content pack unset: neutral defaults/);
    assert.doesNotMatch(result.stdout, /content pack ok/);
  } finally {
    workspace.cleanup();
  }
});

test("the example pack exits 0 and names the pack id", () => {
  const result = run(example);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /content pack ok: example-install/);
  assert.doesNotMatch(result.stderr, /content pack failed/);
});

test("CONTENT_PACK_DIR in .env.local fails the check when that pack is invalid", () => {
  const workspace = envWorkspace();
  try {
    writeFileSync(join(workspace.bad, "pack.json"), "{");
    writeFileSync(join(workspace.cwd, ".env.local"), `CONTENT_PACK_DIR=${workspace.bad}\n`);
    const result = run(undefined, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /content pack failed:/);
    assert.match(result.stderr, /not valid JSON/);
    assert.doesNotMatch(result.stdout, /neutral defaults/);
    assert.doesNotMatch(result.stdout, /content pack ok/);
  } finally {
    workspace.cleanup();
  }
});

test("Next env precedence: process env wins, then .env.production.local, then .env.local, then .env", () => {
  const workspace = envWorkspace();
  try {
    writeFileSync(join(workspace.bad, "pack.json"), "{");
    // The example pack is the good directory. Copying is unnecessary: point at it.
    writeFileSync(join(workspace.cwd, ".env"), `CONTENT_PACK_DIR=${workspace.bad}\n`);
    writeFileSync(join(workspace.cwd, ".env.local"), `CONTENT_PACK_DIR=${example}\n`);
    const fromLocal = run(undefined, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.equal(fromLocal.status, 0, fromLocal.stderr);
    assert.match(fromLocal.stdout, /content pack ok: example-install/);

    writeFileSync(join(workspace.cwd, ".env.production.local"), `CONTENT_PACK_DIR=${workspace.bad}\n`);
    const fromProductionLocal = run(undefined, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.notEqual(fromProductionLocal.status, 0, fromProductionLocal.stdout);
    assert.match(fromProductionLocal.stderr, /content pack failed:/);
    assert.doesNotMatch(fromProductionLocal.stdout, /content pack ok/);

    const fromProcess = run(example, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.equal(fromProcess.status, 0, fromProcess.stderr);
    assert.match(fromProcess.stdout, /content pack ok: example-install/);
  } finally {
    workspace.cleanup();
  }
});

test("NODE_ENV=test skips .env.local the way Next.js does", () => {
  const workspace = envWorkspace();
  try {
    writeFileSync(join(workspace.bad, "pack.json"), "{");
    writeFileSync(join(workspace.cwd, ".env.local"), `CONTENT_PACK_DIR=${workspace.bad}\n`);
    const result = run(undefined, { cwd: workspace.cwd, nodeEnv: "test" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /content pack unset: neutral defaults/);
  } finally {
    workspace.cleanup();
  }
});

test("a CONTENT_PACK_DIR assignment can expand a variable the way Next.js does", () => {
  const workspace = envWorkspace();
  try {
    const parent = join(example, "..");
    writeFileSync(join(workspace.cwd, ".env.local"), "CONTENT_PACK_DIR=$PACK_PARENT/content-pack\n");
    const result = run(undefined, {
      cwd: workspace.cwd,
      nodeEnv: "production",
      extraEnv: { PACK_PARENT: parent },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /content pack ok: example-install/);
    assert.doesNotMatch(result.stdout, /neutral defaults/);
  } finally {
    workspace.cleanup();
  }
});

test("an unreadable env file fails the check instead of neutral defaults", () => {
  const workspace = envWorkspace();
  try {
    symlinkSync(".env.local", join(workspace.cwd, ".env.local"));
    const result = run(undefined, { cwd: workspace.cwd, nodeEnv: "production" });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /content pack failed:/);
    assert.doesNotMatch(result.stdout, /neutral defaults/);
    assert.doesNotMatch(result.stdout, /content pack ok/);
  } finally {
    workspace.cleanup();
  }
});

test("a malformed pack exits 1 and does not print success", () => {
  const dir = mkdtempSync(join(tmpdir(), "content-pack-check-"));
  try {
    writeFileSync(join(dir, "pack.json"), "{");
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /content pack failed:/);
    assert.match(result.stderr, /not valid JSON/);
    assert.doesNotMatch(result.stdout, /content pack ok/);
    assert.doesNotMatch(result.stdout, /neutral defaults/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
