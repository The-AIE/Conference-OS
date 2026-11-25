/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const example = fileURLToPath(new URL("../config/examples/content-pack", import.meta.url));

function run(dir) {
  const env = { ...process.env };
  delete env.CONTENT_PACK_GIT_URL;
  if (dir === undefined) delete env.CONTENT_PACK_DIR;
  else env.CONTENT_PACK_DIR = dir;
  return spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", "scripts/check-content-pack.ts"],
    { cwd: repo, env, encoding: "utf8" },
  );
}

test("an unset content pack exits 0 and says neutral defaults", () => {
  const result = run(undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /content pack unset: neutral defaults/);
  assert.doesNotMatch(result.stdout, /content pack ok/);
});

test("the example pack exits 0 and names the pack id", () => {
  const result = run(example);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /content pack ok: example-install/);
  assert.doesNotMatch(result.stderr, /content pack failed/);
});

test("a malformed pack exits 1 and does not print success", () => {
  const dir = mkdtempSync(join(tmpdir(), "content-pack-check-"));
  try {
    writeFileSync(join(dir, "pack.json"), "{");
    const result = run(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /content pack failed:/);
    assert.match(result.stderr, /not valid JSON/);
    assert.doesNotMatch(result.stdout, /content pack ok/);
    assert.doesNotMatch(result.stdout, /neutral defaults/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
