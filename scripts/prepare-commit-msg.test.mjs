/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Regression tests for .githooks/prepare-commit-msg (#587).
 * Run: node --test scripts/prepare-commit-msg.test.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hookPath = join(repoRoot, ".githooks", "prepare-commit-msg");

function runHook(message, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "prepare-commit-msg-"));
  const msgFile = join(dir, "COMMIT_EDITMSG");
  writeFileSync(msgFile, message, "utf8");

  // Hook needs a git work tree for `git var` / `git interpret-trailers`.
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Hook Tester"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "hook-tester@example.com"], {
    cwd: dir,
  });

  execFileSync("bash", [hookPath, msgFile], {
    cwd: dir,
    env: { ...process.env, ...env },
  });

  return readFileSync(msgFile, "utf8");
}

test("prepare-commit-msg appends Signed-off-by when absent", () => {
  const result = runHook("fix: something\n");
  assert.match(
    result,
    /^fix: something\n\nSigned-off-by: Hook Tester <hook-tester@example.com>\n?$/m
  );
  assert.match(
    result,
    /^Signed-off-by: Hook Tester <hook-tester@example.com>\s*$/m
  );
});

test("prepare-commit-msg leaves an existing Signed-off-by alone", () => {
  const original =
    "fix: something\n\nSigned-off-by: Existing Person <existing@example.com>\n";
  const result = runHook(original);
  assert.equal(result, original);
  assert.doesNotMatch(result, /Hook Tester/);
});

test("setup-hooks.sh sets core.hooksPath to .githooks", () => {
  const dir = mkdtempSync(join(tmpdir(), "setup-hooks-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  // Minimal .githooks so setup-hooks does not skip on missing dir.
  const hooksDir = join(dir, ".githooks");
  execFileSync("mkdir", ["-p", hooksDir]);
  const stub = join(hooksDir, "prepare-commit-msg");
  writeFileSync(stub, "#!/usr/bin/env bash\nexit 0\n");
  // Drop execute bit; setup-hooks should restore it.
  chmodSync(stub, 0o644);

  const setup = join(repoRoot, "scripts", "setup-hooks.sh");
  const out = execFileSync("bash", [setup], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.match(out, /core\.hooksPath set to \.githooks/);

  const hooksPath = execFileSync(
    "git",
    ["config", "--get", "core.hooksPath"],
    { cwd: dir, encoding: "utf8" }
  ).trim();
  assert.equal(hooksPath, ".githooks");

  // Executable bit restored (owner/group/other execute).
  const mode = statSync(stub).mode;
  assert.ok(
    (mode & 0o111) !== 0,
    `expected executable mode, got ${mode.toString(8)}`
  );
});
