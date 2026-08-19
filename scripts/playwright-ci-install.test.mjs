/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Tests for scripts/playwright-ci-install.sh (#1423).
 * Run: node --test scripts/playwright-ci-install.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installScript = join(repoRoot, "scripts", "playwright-ci-install.sh");
const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8"
);

const TIMEOUT_SHIM = `#!/usr/bin/env python3
import os, signal, subprocess, sys, time

args = sys.argv[1:]
kill_after = 15
if args and args[0].startswith("--kill-after="):
    spec = args.pop(0).split("=", 1)[1]
    kill_after = int(spec.rstrip("s"))
if not args:
    sys.exit(125)
duration_tok = args.pop(0)
duration = int(duration_tok.rstrip("s"))
if not args:
    sys.exit(125)

proc = subprocess.Popen(args, start_new_session=True)
deadline = time.monotonic() + duration
while time.monotonic() < deadline:
    rc = proc.poll()
    if rc is not None:
        sys.exit(rc)
    time.sleep(0.05)

os.killpg(proc.pid, signal.SIGTERM)
kill_deadline = time.monotonic() + kill_after
while time.monotonic() < kill_deadline:
    rc = proc.poll()
    if rc is not None:
        sys.exit(124)
    time.sleep(0.05)
os.killpg(proc.pid, signal.SIGKILL)
proc.wait()
sys.exit(137)
`;

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "pw-ci-install-"));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const timeoutPath = join(bin, "timeout");
  writeFileSync(timeoutPath, TIMEOUT_SHIM);
  chmodSync(timeoutPath, 0o755);
  return { dir, bin };
}

function writeStub(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

function runInstall(bin, extraEnv) {
  return spawnSync("bash", [installScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${pathSep()}${process.env.PATH || ""}`,
      PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "1",
      PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "1",
      PLAYWRIGHT_INSTALL_SKIP_RECOVER: "1",
      PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS: "0",
      ...extraEnv,
    },
  });
}

function pathSep() {
  return ":";
}

function runLegacy(bin, stubPath) {
  const legacy = `
set -uo pipefail
if timeout --kill-after=15s 300s "${stubPath}"; then
  exit 0
fi
echo "::warning::Playwright OS deps attempt 1 failed or timed out after 300s"
if timeout --kill-after=15s 300s "${stubPath}"; then
  exit 0
fi
echo "::warning::Playwright OS deps attempt 2 failed or timed out after 300s"
echo "::error::Playwright OS dependencies failed; this is an install failure, not an E2E test failure"
exit 1
`;
  return spawnSync("bash", ["-c", legacy], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${pathSep()}${process.env.PATH || ""}`,
    },
  });
}

test("playwright-ci-install.sh parses (bash -n)", () => {
  const result = spawnSync("bash", ["-n", installScript], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("ci.yml calls the helper and keeps the bounded-failure properties", () => {
  const installStep = workflow.split("- name: Install Playwright browsers")[1];
  const nextStep = installStep.split("- name: E2E + accessibility")[0];
  assert.match(nextStep, /timeout-minutes: 20/);
  assert.match(nextStep, /run: bash scripts\/playwright-ci-install\.sh/);
  assert.doesNotMatch(nextStep, /continue-on-error/);
  assert.match(nextStep, /timeout --kill-after/);

  const script = readFileSync(installScript, "utf8");
  assert.match(script, /timeout --kill-after=/);
  assert.match(script, /npx playwright install-deps chromium/);
  assert.doesNotMatch(script, /continue-on-error/);
  assert.match(
    script,
    /Playwright OS dependencies failed; this is an install failure, not an E2E test failure/
  );
});

test("build-e2e-required remains a required aggregate (gate not weakened)", () => {
  assert.match(
    workflow,
    /^  build-e2e-required:\n    name: build-e2e-required\n    needs: \[detect-e2e-paths, build-e2e\]\n    if: always\(\)$/m
  );
});

test("fast exit 100: new log reprints the apt error and says exited 100, not timed out", () => {
  const { dir, bin } = makeWorkspace();
  const aptLine =
    "E: Failed to fetch http://archive.example.test/ubuntu/dists/jammy/InRelease  404  Not Found [IP: 203.0.113.10 80]";
  const stub = writeStub(
    dir,
    "install-deps-100",
    `#!/usr/bin/env bash
echo "Installing dependencies..." >&2
echo "${aptLine}" >&2
echo "Error: Installation process exited with code: 100" >&2
exit 100
`
  );
  const aptLog = join(dir, "term.log");
  writeFileSync(
    aptLog,
    "Log started: 2026-08-19  21:04:43\n" +
      aptLine +
      "\nE: The repository 'http://archive.example.test/ubuntu jammy InRelease' is not signed.\n"
  );

  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_DEPS_CMD: stub,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "30",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: aptLog,
  });

  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, out);
  assert.match(out, /captured output \(exit 100,/);
  assert.match(out, /Failed to fetch http:\/\/archive\.example\.test/);
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 1 exited 100 after \d+s \(not a timeout; budget was 30s\)/
  );
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 2 exited 100 after \d+s \(not a timeout; budget was 30s\)/
  );
  assert.doesNotMatch(out, /failed or timed out after 300s/);
  assert.doesNotMatch(
    out,
    /::warning::Playwright OS deps attempt 1 timed out/
  );
  assert.match(out, /tail of .*term\.log \(apt\/dpkg log, not Playwright's wrapper\)/);
  assert.match(out, /repository 'http:\/\/archive\.example\.test\/ubuntu jammy InRelease' is not signed/);
  assert.match(
    out,
    /::error::Playwright OS dependencies failed; this is an install failure, not an E2E test failure/
  );
});

test("legacy wrapper hid the 5s exit-100 behind 'timed out after 300s'; new script does not", () => {
  const { dir, bin } = makeWorkspace();
  const aptLine =
    "E: Failed to fetch http://archive.example.test/ubuntu/dists/jammy/InRelease  404  Not Found";
  const stub = writeStub(
    dir,
    "install-deps-legacy",
    `#!/usr/bin/env bash
echo "${aptLine}" >&2
echo "Error: Installation process exited with code: 100" >&2
exit 100
`
  );

  const legacy = runLegacy(bin, stub);
  const legacyOut = `${legacy.stdout}\n${legacy.stderr}`;
  assert.equal(legacy.status, 1, legacyOut);
  // The apt line may appear (stdio inherit) but the warning still lies.
  assert.match(
    legacyOut,
    /::warning::Playwright OS deps attempt 1 failed or timed out after 300s/
  );
  assert.match(
    legacyOut,
    /::warning::Playwright OS deps attempt 2 failed or timed out after 300s/
  );
  assert.doesNotMatch(legacyOut, /exited 100 after \d+s \(not a timeout/);

  const modern = runInstall(bin, {
    PLAYWRIGHT_INSTALL_DEPS_CMD: stub,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "30",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const modernOut = `${modern.stdout}\n${modern.stderr}`;
  assert.equal(modern.status, 1, modernOut);
  assert.match(modernOut, /captured output \(exit 100,/);
  assert.match(modernOut, /Failed to fetch http:\/\/archive\.example\.test/);
  assert.match(
    modernOut,
    /::warning::Playwright OS deps attempt 1 exited 100 after \d+s \(not a timeout; budget was 30s\)/
  );
  assert.doesNotMatch(modernOut, /failed or timed out after 300s/);

  // Stash both transcripts so a reviewer can re-run this test and see them.
  console.log("----- LEGACY transcript (old warning text) -----");
  console.log(legacyOut.trimEnd());
  console.log("----- NEW transcript (classified exit 100 + captured apt error) -----");
  console.log(modernOut.trimEnd());
});

test("hanging install-deps is reported as timed out, not as exited N", () => {
  const { bin } = makeWorkspace();
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_DEPS_CMD: "sleep 30",
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "1",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, out);
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 1 timed out after 1s \(timeout exit 12[47]; ran \d+s\)/
  );
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 2 timed out after 1s \(timeout exit 12[47]; ran \d+s\)/
  );
  assert.doesNotMatch(out, /exited \d+ after \d+s \(not a timeout/);
  assert.doesNotMatch(out, /failed or timed out after 300s/);
  assert.match(
    out,
    /::error::Playwright OS dependencies failed; this is an install failure, not an E2E test failure/
  );
});

test("successful deps install exits 0 and does not emit the OS-deps error", () => {
  const { dir, bin } = makeWorkspace();
  const stub = writeStub(
    dir,
    "install-deps-ok",
    `#!/usr/bin/env bash
echo "Installing dependencies..."
echo "All system dependencies are installed."
exit 0
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_DEPS_CMD: stub,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /All system dependencies are installed/);
  assert.doesNotMatch(out, /::warning::Playwright OS deps/);
  assert.doesNotMatch(out, /Playwright OS dependencies failed/);
});
