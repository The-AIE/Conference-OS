/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

// The hook sniffs these to identify the agent vendor. They are frequently set
// in the very environment these tests run in — an agent CLI running the suite
// would otherwise silently change what the hook does — so every test starts
// from a clean slate and opts in explicitly.
const VENDOR_ENV_KEYS = [
  "AGENT_VENDOR",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CODEX_SANDBOX",
  "CODEX_HOME",
  "GROK_SESSION_ID",
  "GROK_HOME",
];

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

  const baseEnv = { ...process.env };
  for (const key of VENDOR_ENV_KEYS) delete baseEnv[key];

  execFileSync("bash", [hookPath, msgFile], {
    cwd: dir,
    env: { ...baseEnv, ...env },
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

test("prepare-commit-msg keeps both trailers in one block for a message with no final newline", () => {
  // `git merge -m "..."` writes the message without a trailing newline.
  const result = runHook("Merge main into feat/x (#1)", { AGENT_VENDOR: "claude" });
  assert.equal(
    result,
    "Merge main into feat/x (#1)\n\nSigned-off-by: Hook Tester <hook-tester@example.com>\nAgent-Vendor: claude\n"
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

test("prepare-commit-msg records AGENT_VENDOR as a trailer", () => {
  const result = runHook("feat: something\n", { AGENT_VENDOR: "grok" });
  assert.match(result, /^Agent-Vendor: grok\s*$/m);
  assert.match(result, /^Signed-off-by: Hook Tester <hook-tester@example.com>\s*$/m);
});

test("prepare-commit-msg adds the vendor trailer even when signed off already", () => {
  // The Signed-off-by early exit must not swallow vendor attribution: commits
  // made with `git commit -s` still need to say which lane wrote them.
  const original =
    "fix: something\n\nSigned-off-by: Existing Person <existing@example.com>\n";
  const result = runHook(original, { AGENT_VENDOR: "codex" });
  assert.match(result, /^Agent-Vendor: codex\s*$/m);
  assert.match(result, /^Signed-off-by: Existing Person <existing@example.com>\s*$/m);
  assert.doesNotMatch(result, /Hook Tester/);
});

test("prepare-commit-msg detects the vendor from a CLI marker", () => {
  const result = runHook("chore: something\n", { CLAUDECODE: "1" });
  assert.match(result, /^Agent-Vendor: claude\s*$/m);
});

test("prepare-commit-msg lower-cases the vendor", () => {
  const result = runHook("chore: something\n", { AGENT_VENDOR: "GROK" });
  assert.match(result, /^Agent-Vendor: grok\s*$/m);
});

test("prepare-commit-msg writes no vendor trailer for a human commit", () => {
  const result = runHook("docs: something\n");
  assert.doesNotMatch(result, /Agent-Vendor:/);
});

test("prepare-commit-msg never overwrites an existing vendor trailer", () => {
  const original = "feat: something\n\nAgent-Vendor: mini\n";
  const result = runHook(original, { AGENT_VENDOR: "grok" });
  assert.match(result, /^Agent-Vendor: mini\s*$/m);
  assert.doesNotMatch(result, /Agent-Vendor: grok/);
});

test("prepare-commit-msg rejects a vendor that isn't a plain token", () => {
  // The value lands in the commit message verbatim, so anything with newlines
  // or trailer syntax in it must be dropped rather than written through.
  const result = runHook("feat: something\n", {
    AGENT_VENDOR: "grok\nX-Injected: yes",
  });
  assert.doesNotMatch(result, /X-Injected/);
  assert.doesNotMatch(result, /Agent-Vendor:/);
});
