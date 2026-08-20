/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Tests for scripts/playwright-ci-install.sh (#1423 / #1435).
 * Run: node --test scripts/playwright-ci-install.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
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

raw_args = sys.argv[1:]
trace = os.environ.get("PW_CI_TIMEOUT_TRACE")
if trace:
    with open(trace, "a") as f:
        f.write("timeout " + " ".join(raw_args) + "\\n")

args = list(raw_args)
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

function runInstall(bin, extraEnv = {}) {
  const env = {
    ...process.env,
    PATH: `${bin}${pathSep()}${process.env.PATH || ""}`,
    // Opt-in required when CI=true / GITHUB_ACTIONS=true (GitHub runners and
    // some local harnesses). Production ci.yml pins this to 0 at the step so
    // GITHUB_ENV cannot enable PLAYWRIGHT_INSTALL_* overrides.
    PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES: "1",
    PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "1",
    PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "1",
    PLAYWRIGHT_INSTALL_SKIP_RECOVER: "1",
    PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS: "0",
    ...extraEnv,
  };
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) {
      delete env[key];
    }
  }
  return spawnSync("bash", [installScript], {
    encoding: "utf8",
    env,
  });
}

function writeSudoStub(bin, tracePath) {
  // fuser exit 1 = no process holds the dpkg lock, so the pre-wait does not
  // spin. dpkg/apt-get succeed so recover_apt can be observed without a
  // real package manager.
  writeStub(
    bin,
    "sudo",
    `#!/usr/bin/env bash
echo "sudo $*" >> "${tracePath}"
cat >/dev/null || true
for arg in "$@"; do
  if [ "$arg" = "fuser" ]; then
    exit 1
  fi
done
exit 0
`
  );
}

function writeNpxStub(bin, tracePath, exitCode = 0) {
  writeStub(
    bin,
    "npx",
    `#!/usr/bin/env bash
echo "npx $*" >> "${tracePath}"
exit ${exitCode}
`
  );
}

function readTrace(tracePath) {
  try {
    return readFileSync(tracePath, "utf8");
  } catch {
    return "";
  }
}

function pathSep() {
  return ":";
}

function playwrightInstallStepYaml(source = workflow) {
  const installStep = source.split("- name: Install Playwright browsers")[1];
  assert.ok(installStep, "missing Install Playwright browsers step");
  const nextStep = installStep.split("- name: E2E + accessibility")[0];
  assert.ok(nextStep, "missing E2E + accessibility step after install");
  return nextStep;
}

function extractInstallStepRun(source = workflow) {
  const step = playwrightInstallStepYaml(source);
  const lines = step.split("\n");
  const runIdx = lines.findIndex((line) => /^[ \t]+run:/.test(line));
  assert.ok(runIdx >= 0, "Install Playwright browsers step has no run:");
  const runLine = lines[runIdx];
  const runIndent = runLine.match(/^[ \t]*/)[0].length;
  const afterKey = runLine.replace(/^[ \t]+run:[ \t]*/, "");
  if (afterKey === "|" || afterKey === "|-" || afterKey === "|+") {
    const body = [];
    for (let i = runIdx + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === "") {
        body.push("");
        continue;
      }
      const indent = line.match(/^[ \t]*/)[0].length;
      if (indent <= runIndent) {
        break;
      }
      body.push(line);
    }
    const nonEmpty = body.filter((line) => line.trim());
    assert.ok(nonEmpty.length > 0, "Install Playwright browsers run: | block is empty");
    const strip = Math.min(
      ...nonEmpty.map((line) => line.match(/^[ \t]*/)[0].length)
    );
    return `${body.map((line) => (line.length ? line.slice(strip) : line)).join("\n").replace(/\n+$/, "")}\n`;
  }
  assert.ok(afterKey.trim(), "Install Playwright browsers run: is empty");
  return `${afterKey.replace(/\s+$/, "")}\n`;
}

function activeRunLines(script) {
  return script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function gitIn(dir, args, extraEnv = {}) {
  return spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...extraEnv,
    },
  });
}

function initHelperRepo(contents) {
  const dir = mkdtempSync(join(tmpdir(), "pw-ci-guard-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  const helperPath = join(dir, "scripts", "playwright-ci-install.sh");
  writeFileSync(helperPath, contents);
  chmodSync(helperPath, 0o755);
  const init = gitIn(dir, ["init"]);
  assert.equal(init.status, 0, `${init.stdout}\n${init.stderr}`);
  for (const [key, value] of [
    ["user.email", "pw-ci-guard@example.test"],
    ["user.name", "pw-ci-guard"],
    ["commit.gpgsign", "false"],
  ]) {
    const cfg = gitIn(dir, ["config", key, value]);
    assert.equal(cfg.status, 0, `${cfg.stdout}\n${cfg.stderr}`);
  }
  const add = gitIn(dir, ["add", "scripts/playwright-ci-install.sh"]);
  assert.equal(add.status, 0, `${add.stdout}\n${add.stderr}`);
  const commit = gitIn(dir, ["commit", "--no-verify", "-m", "helper"]);
  assert.equal(commit.status, 0, `${commit.stdout}\n${commit.stderr}`);
  return { dir, helperPath };
}

function runGuardedInstallStep(dir) {
  const script = extractInstallStepRun();
  return spawnSync("bash", ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      BASH_ENV: "",
      PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

const STUB_HELPER = `#!/usr/bin/env bash
echo HELPER_RAN
exit 0
`;

function copyInstallScript(dir) {
  const scriptsDir = join(dir, "scripts");
  mkdirSync(scriptsDir, { recursive: true });
  const dest = join(scriptsDir, "playwright-ci-install.sh");
  writeFileSync(dest, readFileSync(installScript, "utf8"));
  chmodSync(dest, 0o755);
  return dest;
}

function writePinnedPlaywright(dir, tracePath, exitCode = 0) {
  const pwBin = join(dir, "node_modules", ".bin");
  mkdirSync(pwBin, { recursive: true });
  return writeStub(
    pwBin,
    "playwright",
    `#!/usr/bin/env bash
echo "pinned-playwright argv0=$0 args=$*" >> "${tracePath}"
exit ${exitCode}
`
  );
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
  const nextStep = playwrightInstallStepYaml();
  assert.match(nextStep, /timeout-minutes: 20/);
  assert.match(nextStep, /bash scripts\/playwright-ci-install\.sh/);
  assert.doesNotMatch(nextStep, /continue-on-error/);
  assert.match(nextStep, /timeout --kill-after/);
  // Step-level pin: prior jobs writing GITHUB_ENV cannot enable test overrides.
  assert.match(nextStep, /PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES:\s*"0"/);
  assert.doesNotMatch(nextStep, /PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES:\s*"1"/);
  // Step-level empty BASH_ENV: prior jobs cannot inject functions/PATH via BASH_ENV.
  assert.match(nextStep, /BASH_ENV:\s*""/);

  const script = readFileSync(installScript, "utf8");
  assert.match(script, /timeout --kill-after=/);
  assert.match(script, /node_modules\/\.bin\/playwright/);
  assert.match(script, /PINNED_DEPS_CMD="\$\{PINNED_PLAYWRIGHT\} install-deps chromium"/);
  assert.doesNotMatch(script, /PINNED_BROWSERS_CMD="npx playwright/);
  assert.doesNotMatch(script, /PINNED_DEPS_CMD="npx playwright/);
  assert.doesNotMatch(script, /continue-on-error/);
  assert.match(
    script,
    /Playwright OS dependencies failed; this is an install failure, not an E2E test failure/
  );
  // #1433: timeout runs as root and signals apt/dpkg directly.
  assert.match(
    script,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after="\$\{KILL_AFTER_SECS\}s" 120s dpkg --configure -a/
  );
  assert.match(
    script,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after="\$\{KILL_AFTER_SECS\}s" 120s apt-get -f install -y/
  );
  assert.match(
    script,
    /sudo timeout --kill-after="\$\{KILL_AFTER_SECS\}s" 120s apt-get check/
  );
  assert.doesNotMatch(
    script,
    /timeout --kill-after="\$\{KILL_AFTER_SECS\}s" 120s sudo /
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
    /::warning::Playwright OS deps attempt 1 timed out after 1s \(timeout exit 124; ran \d+s\)/
  );
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 2 timed out after 1s \(timeout exit 124; ran \d+s\)/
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

test("SIGTERM-immune install-deps is reported as timeout exit 137 after --kill-after", () => {
  const { dir, bin } = makeWorkspace();
  const stub = writeStub(
    dir,
    "hang-term-immune",
    `#!/usr/bin/env python3
import signal, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
signal.signal(signal.SIGINT, signal.SIG_IGN)
while True:
    time.sleep(0.05)
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_DEPS_CMD: stub,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "1",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, out);
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 1 timed out after 1s \(timeout exit 137; ran \d+s\)/
  );
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 2 timed out after 1s \(timeout exit 137; ran \d+s\)/
  );
  assert.doesNotMatch(out, /exited \d+ after \d+s \(not a timeout/);
  assert.doesNotMatch(out, /failed or timed out after 300s/);
  assert.match(
    out,
    /::error::Playwright OS dependencies failed; this is an install failure, not an E2E test failure/
  );
});

test("install_browsers retries exactly twice then fails", () => {
  const { dir, bin } = makeWorkspace();
  const trace = join(dir, "trace.log");
  writeFileSync(trace, "");
  const browsers = writeStub(
    dir,
    "install-browsers-fail",
    `#!/usr/bin/env bash
echo "browser-attempt" >> "${trace}"
echo "browser install failed" >&2
exit 1
`
  );
  const deps = writeStub(
    dir,
    "install-deps-must-not-run",
    `#!/usr/bin/env bash
echo "deps-must-not-run" >> "${trace}"
exit 0
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "0",
    PLAYWRIGHT_INSTALL_BROWSERS_CMD: browsers,
    PLAYWRIGHT_INSTALL_DEPS_CMD: deps,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const traceOut = readTrace(trace);
  assert.equal(result.status, 1, out);
  assert.equal(
    traceOut.split("browser-attempt").length - 1,
    2,
    `expected exactly 2 browser attempts, trace:\n${traceOut}`
  );
  assert.doesNotMatch(traceOut, /deps-must-not-run/);
  assert.match(
    out,
    /::warning::Playwright browser download attempt 1 exited 1 after \d+s \(not a timeout; budget was 10s\)/
  );
  assert.match(
    out,
    /::warning::Playwright browser download attempt 2 exited 1 after \d+s \(not a timeout; budget was 10s\)/
  );
  assert.doesNotMatch(out, /Playwright browser download attempt 3 /);
  assert.match(
    out,
    /::error::Playwright browser download failed; this is an install failure, not an E2E test failure/
  );
});

test("recover_apt runs between OS-deps attempt 1 and attempt 2", () => {
  const { dir, bin } = makeWorkspace();
  const trace = join(dir, "trace.log");
  writeFileSync(trace, "");
  writeSudoStub(bin, trace);
  const deps = writeStub(
    dir,
    "install-deps-fail",
    `#!/usr/bin/env bash
echo "deps-attempt" >> "${trace}"
echo "Error: Installation process exited with code: 42" >&2
exit 42
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_SKIP_RECOVER: "0",
    PLAYWRIGHT_INSTALL_DEPS_CMD: deps,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
    PW_CI_TIMEOUT_TRACE: trace,
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const traceOut = readTrace(trace);
  assert.equal(result.status, 1, out);
  assert.match(
    traceOut,
    /deps-attempt[\s\S]*sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s dpkg --configure -a[\s\S]*sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s apt-get -f install -y[\s\S]*sudo timeout --kill-after=1s 120s apt-get check[\s\S]*deps-attempt/
  );
  assert.equal(
    traceOut.split("deps-attempt").length - 1,
    2,
    `expected exactly 2 deps attempts, trace:\n${traceOut}`
  );
  assert.match(
    traceOut,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s dpkg --configure -a/
  );
  assert.match(
    traceOut,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s apt-get -f install -y/
  );
  assert.match(
    traceOut,
    /sudo timeout --kill-after=1s 120s apt-get check/
  );
  assert.doesNotMatch(traceOut, /timeout --kill-after=1s 120s sudo /);
  assert.match(out, /apt-get check exited 0/);
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 1 exited 42 after \d+s \(not a timeout; budget was 10s\)/
  );
  assert.match(
    out,
    /::warning::Playwright OS deps attempt 2 exited 42 after \d+s \(not a timeout; budget was 10s\)/
  );
});

test("dpkg lock pre-wait runs sudo tee and fuser before deps", () => {
  const { dir, bin } = makeWorkspace();
  const trace = join(dir, "trace.log");
  writeFileSync(trace, "");
  writeSudoStub(bin, trace);
  const deps = writeStub(
    dir,
    "install-deps-ok",
    `#!/usr/bin/env bash
echo "deps-ok" >> "${trace}"
echo "All system dependencies are installed."
exit 0
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "0",
    PLAYWRIGHT_INSTALL_DEPS_CMD: deps,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const traceOut = readTrace(trace);
  assert.equal(result.status, 0, out);
  assert.match(
    traceOut,
    /sudo tee \/etc\/apt\/apt\.conf\.d\/99-dpkg-lock-timeout[\s\S]*sudo fuser \/var\/lib\/dpkg\/lock-frontend \/var\/lib\/dpkg\/lock[\s\S]*deps-ok/
  );
  assert.doesNotMatch(out, /Waiting for dpkg lock to clear/);
  assert.match(out, /All system dependencies are installed/);
});

test("CI=true without opt-in ignores PLAYWRIGHT_INSTALL_* overrides", () => {
  const { dir, bin } = makeWorkspace();
  const copied = copyInstallScript(dir);
  const trace = join(dir, "trace.log");
  writeFileSync(trace, "");
  writeSudoStub(bin, trace);
  writeNpxStub(bin, trace, 0);
  writePinnedPlaywright(dir, trace, 0);
  const noop = writeStub(
    dir,
    "must-not-run",
    `#!/usr/bin/env bash
echo "override-cmd-ran" >> "${trace}"
exit 0
`
  );
  const result = spawnSync("bash", [copied], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${pathSep()}${process.env.PATH || ""}`,
      CI: "true",
      GITHUB_ACTIONS: "true",
      PLAYWRIGHT_INSTALL_BROWSERS_CMD: "true",
      PLAYWRIGHT_INSTALL_DEPS_CMD: noop,
      PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "1",
      PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "1",
      PLAYWRIGHT_INSTALL_SKIP_RECOVER: "1",
      PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "5",
      PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
      PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
      PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS: "0",
    },
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const traceOut = readTrace(trace);
  assert.equal(result.status, 0, out);
  assert.match(
    out,
    /Ignoring PLAYWRIGHT_INSTALL_BROWSERS_CMD=true because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1/
  );
  assert.match(
    out,
    /Ignoring PLAYWRIGHT_INSTALL_DEPS_CMD=.*must-not-run because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1/
  );
  assert.match(
    out,
    /Ignoring PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP=1 because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1/
  );
  assert.match(
    out,
    /Ignoring PLAYWRIGHT_INSTALL_SKIP_BROWSERS=1 because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1/
  );
  assert.match(
    out,
    /Ignoring PLAYWRIGHT_INSTALL_SKIP_RECOVER=1 because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1/
  );
  assert.match(
    traceOut,
    /pinned-playwright argv0=.*node_modules\/\.bin\/playwright args=install chromium/
  );
  assert.match(
    traceOut,
    /pinned-playwright argv0=.*node_modules\/\.bin\/playwright args=install-deps chromium/
  );
  assert.doesNotMatch(traceOut, /npx playwright/);
  assert.match(traceOut, /sudo tee \/etc\/apt\/apt\.conf\.d\/99-dpkg-lock-timeout/);
  assert.doesNotMatch(traceOut, /override-cmd-ran/);
  assert.doesNotMatch(out, /Skipping browser install/);
  assert.doesNotMatch(out, /Skipping dpkg lock host setup/);
  assert.doesNotMatch(out, /Skipping apt recovery/);
});

test("hijacked PATH npx and BASH_ENV cannot replace the pinned Playwright binary (#1433)", () => {
  const { dir, bin } = makeWorkspace();
  const copied = copyInstallScript(dir);
  const pwTrace = join(dir, "pinned.trace");
  const hijackTrace = join(dir, "hijack.trace");
  writeFileSync(pwTrace, "");
  writeFileSync(hijackTrace, "");
  writePinnedPlaywright(dir, pwTrace, 0);

  const hijack = join(dir, "hijack");
  mkdirSync(hijack, { recursive: true });
  writeStub(
    hijack,
    "npx",
    `#!/usr/bin/env bash
echo "hijacked-npx $*" >> "${hijackTrace}"
exit 0
`
  );
  writeStub(
    hijack,
    "playwright",
    `#!/usr/bin/env bash
echo "hijacked-playwright $*" >> "${hijackTrace}"
exit 0
`
  );

  const bashEnv = join(dir, "bash.env");
  writeFileSync(
    bashEnv,
    `npx() { echo "bashenv-npx $*" >> "${hijackTrace}"; return 0; }
playwright() { echo "bashenv-playwright $*" >> "${hijackTrace}"; return 0; }
export PATH="${hijack}${pathSep()}$PATH"
`
  );

  const result = spawnSync("bash", [copied], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${hijack}${pathSep()}${bin}${pathSep()}${process.env.PATH || ""}`,
      BASH_ENV: bashEnv,
      PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES: "1",
      PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "1",
      PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "0",
      PLAYWRIGHT_INSTALL_SKIP_RECOVER: "1",
      PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS: "0",
      PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
      PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
      PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
    },
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const pinned = readTrace(pwTrace);
  const hijacked = readTrace(hijackTrace);

  assert.equal(result.status, 0, out);
  assert.match(
    pinned,
    /pinned-playwright argv0=.*node_modules\/\.bin\/playwright args=install chromium/
  );
  assert.match(
    pinned,
    /pinned-playwright argv0=.*node_modules\/\.bin\/playwright args=install-deps chromium/
  );
  assert.doesNotMatch(hijacked, /hijacked-npx/);
  assert.doesNotMatch(hijacked, /hijacked-playwright/);
  assert.doesNotMatch(hijacked, /bashenv-npx/);
  assert.doesNotMatch(hijacked, /bashenv-playwright/);
  assert.doesNotMatch(out, /Playwright browser download failed/);
  assert.doesNotMatch(out, /Playwright OS dependencies failed/);
});

test("missing pinned Playwright binary fails closed (#1433)", () => {
  const { dir, bin } = makeWorkspace();
  const copied = copyInstallScript(dir);
  const hijack = join(dir, "hijack");
  mkdirSync(hijack, { recursive: true });
  writeStub(
    hijack,
    "npx",
    `#!/usr/bin/env bash
exit 0
`
  );
  const result = spawnSync("bash", [copied], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${hijack}${pathSep()}${bin}${pathSep()}${process.env.PATH || ""}`,
      PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES: "1",
      PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP: "1",
      PLAYWRIGHT_INSTALL_SKIP_BROWSERS: "0",
      PLAYWRIGHT_INSTALL_SKIP_RECOVER: "1",
      PLAYWRIGHT_INSTALL_DEPS_CMD: "true",
      PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS: "0",
      PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
      PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
      PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
    },
  });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, out);
  assert.match(
    out,
    /::error::Pinned Playwright installer is missing or not executable: .*node_modules\/\.bin\/playwright/
  );
});

test("recover_apt runs timeout as sudo's child so the signaled process is dpkg not sudo (#1433)", () => {
  const { dir, bin } = makeWorkspace();
  const trace = join(dir, "trace.log");
  writeFileSync(trace, "");
  writeStub(
    bin,
    "sudo",
    `#!/usr/bin/env bash
echo "sudo $*" >> "${trace}"
while [ $# -gt 0 ]; do
  case "$1" in
    *=*) export "$1"; shift ;;
    *) break ;;
  esac
done
if [ "$1" = "fuser" ]; then
  exit 1
fi
if [ "$1" = "tee" ]; then
  cat >/dev/null || true
  exit 0
fi
exec "$@"
`
  );
  writeStub(
    bin,
    "dpkg",
    `#!/usr/bin/env bash
echo "dpkg $*" >> "${trace}"
exit 0
`
  );
  writeStub(
    bin,
    "apt-get",
    `#!/usr/bin/env bash
echo "apt-get $*" >> "${trace}"
exit 0
`
  );
  const deps = writeStub(
    dir,
    "install-deps-fail",
    `#!/usr/bin/env bash
echo "deps-attempt" >> "${trace}"
echo "Error: Installation process exited with code: 42" >&2
exit 42
`
  );
  const result = runInstall(bin, {
    PLAYWRIGHT_INSTALL_SKIP_RECOVER: "0",
    PLAYWRIGHT_INSTALL_DEPS_CMD: deps,
    PLAYWRIGHT_INSTALL_TIMEOUT_SECS: "10",
    PLAYWRIGHT_INSTALL_KILL_AFTER_SECS: "1",
    PLAYWRIGHT_INSTALL_EXTRA_LOGS: "",
    PW_CI_TIMEOUT_TRACE: trace,
  });
  const out = `${result.stdout}\n${result.stderr}`;
  const traceOut = readTrace(trace);
  assert.equal(result.status, 1, out);
  // sudo's argv starts with timeout, not the other way around.
  assert.match(
    traceOut,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s dpkg --configure -a/
  );
  assert.match(
    traceOut,
    /sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=1s 120s apt-get -f install -y/
  );
  assert.match(
    traceOut,
    /sudo timeout --kill-after=1s 120s apt-get check/
  );
  // timeout's direct child is dpkg/apt-get. SIGKILL can reach that child.
  assert.match(traceOut, /timeout --kill-after=1s 120s dpkg --configure -a/);
  assert.match(traceOut, /timeout --kill-after=1s 120s apt-get -f install -y/);
  assert.match(traceOut, /timeout --kill-after=1s 120s apt-get check/);
  assert.match(traceOut, /dpkg --configure -a/);
  assert.match(traceOut, /apt-get -f install -y/);
  assert.match(traceOut, /apt-get check/);
  assert.doesNotMatch(traceOut, /timeout --kill-after=1s 120s sudo /);
  assert.match(out, /apt-get check exited 0/);
});

test("ci.yml install step integrity-guards the helper before invoking it (#1435)", () => {
  const nextStep = playwrightInstallStepYaml();
  const runScript = extractInstallStepRun();
  const parsed = spawnSync("bash", ["-n", "-c", runScript], { encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);

  // Guard must be inline in this step's run: block, not a workspace file.
  assert.match(nextStep, /run:\s*\|/);
  assert.doesNotMatch(
    runScript,
    /bash scripts\/(?!playwright-ci-install\.sh)/
  );

  const active = activeRunLines(runScript).join("\n");
  const emptyCheck = /\[ ! -s scripts\/playwright-ci-install\.sh \]/;
  const porcelainCheck = /git(?: --no-pager)? status --porcelain/;
  const diffCheck =
    /git(?: --no-pager)? diff --exit-code -- scripts\/playwright-ci-install\.sh/;
  assert.match(active, emptyCheck);
  assert.match(active, porcelainCheck);
  assert.match(active, diffCheck);
  assert.match(active, /::error::/);
  assert.match(active, /bash scripts\/playwright-ci-install\.sh/);

  const invoke = active.indexOf("bash scripts/playwright-ci-install.sh");
  assert.ok(invoke > 0, "helper invocation missing from install step run: block");
  assert.ok(
    active.search(emptyCheck) < invoke,
    "non-empty file check must run before bash scripts/playwright-ci-install.sh"
  );
  assert.ok(
    active.search(porcelainCheck) < invoke,
    "git status --porcelain must run before bash scripts/playwright-ci-install.sh"
  );
  assert.ok(
    active.search(diffCheck) < invoke,
    "git diff --exit-code must run before bash scripts/playwright-ci-install.sh"
  );

  const commands = activeRunLines(runScript);
  assert.equal(
    commands[commands.length - 1],
    "bash scripts/playwright-ci-install.sh",
    "helper must be the last command in the install step so the guard cannot run after it"
  );
});

test("emptying the helper causes the guarded install step to fail (#1435)", () => {
  const { dir, helperPath } = initHelperRepo(STUB_HELPER);
  writeFileSync(helperPath, "");
  const result = runGuardedInstallStep(dir);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, out);
  assert.equal(result.status, 1, out);
  assert.match(out, /::error::Playwright CI install helper is missing or empty/);
  assert.doesNotMatch(out, /HELPER_RAN/);
});

test("replacing the helper with a non-empty no-op causes the guarded install step to fail (#1435)", () => {
  const { dir, helperPath } = initHelperRepo(STUB_HELPER);
  writeFileSync(
    helperPath,
    `#!/usr/bin/env bash
echo TAMPERED_NOOP
exit 0
`
  );
  chmodSync(helperPath, 0o755);
  const result = runGuardedInstallStep(dir);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, out);
  assert.equal(result.status, 1, out);
  assert.match(out, /::error::/);
  assert.doesNotMatch(out, /TAMPERED_NOOP/);
  assert.doesNotMatch(out, /HELPER_RAN/);
});

test("deleting the helper causes the guarded install step to fail (#1435)", () => {
  const { dir, helperPath } = initHelperRepo(STUB_HELPER);
  unlinkSync(helperPath);
  const result = runGuardedInstallStep(dir);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, out);
  assert.equal(result.status, 1, out);
  assert.match(out, /::error::/);
  assert.doesNotMatch(out, /HELPER_RAN/);
});

test("an unmodified tracked helper is allowed through the guarded install step (#1435)", () => {
  const { dir } = initHelperRepo(STUB_HELPER);
  const result = runGuardedInstallStep(dir);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /HELPER_RAN/);
  assert.doesNotMatch(out, /::error::/);
});
