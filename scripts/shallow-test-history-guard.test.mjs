/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  applyExactHistoryExceptions,
  findForbiddenTestHistoryCommands,
  scanUnitTestsForPinnedHistory,
} from "./shallow-test-history-guard.mjs";

const PINNED_SHA = "1".repeat(40);
const SYNTHETIC_PATH = "tests/unit/middleware-routes.test.ts";

function commandsFor(source) {
  return findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source).map(
    ({ command }) => command,
  );
}

test("unit tests do not shell out to pinned Git history", () => {
  assert.deepEqual(scanUnitTestsForPinnedHistory(), []);
});

test("guard rejects git show in a unit test", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    const pinned = "${PINNED_SHA}";
    execFileSync("git", ["show", pinned]);
  `;
  assert.deepEqual(commandsFor(source), ["show"]);
});

test("guard rejects git cat-file in a unit test", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["cat-file", "blob", "${PINNED_SHA}:package.json"]);
  `;
  assert.deepEqual(commandsFor(source), ["cat-file"]);
});

test("guard rejects git log in a unit test", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["log", "-1", "${PINNED_SHA}"]);
  `;
  assert.deepEqual(commandsFor(source), ["log"]);
});

test("guard rejects literal exec and execSync history commands with supported call shapes", () => {
  const source = `
    import { exec as run, execSync } from "node:child_process";
    execSync("git show ${PINNED_SHA}:package.json");
    execSync("git cat-file blob ${PINNED_SHA}:package.json", { encoding: "utf8" });
    run("git log -1 ${PINNED_SHA}", { cwd: process.cwd() }, () => {});
  `;
  assert.deepEqual(commandsFor(source), ["show", "cat-file", "log"]);
});

test("guard accepts a literal non-history exec command", () => {
  const source = `
    import { execSync } from "node:child_process";
    execSync("git status --short", { encoding: "utf8" });
  `;
  assert.deepEqual(commandsFor(source), []);
});

test("guard reports only calls through supported child-process bindings", () => {
  const source = `
    import { execFileSync as runGit } from "node:child_process";
    function execFileSync() {}
    const pinned = "${PINNED_SHA}";
    expect(runGit).not.toHaveBeenCalledWith("git", ["show", pinned]);
    execFileSync("git", ["show", pinned]);
    runGit("git", ["show", pinned]);
  `;
  assert.deepEqual(commandsFor(source), ["show"]);
});

test("guard rejects imported and required child-process bindings", () => {
  const source = `
    import * as childProcess from "node:child_process";
    const { execFileSync: runGit } = require("child_process");
    const cp = require("node:child_process");
    childProcess.execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
    runGit("git", ["cat-file", "blob", "${PINNED_SHA}:package.json"]);
    cp.execSync("git log -1 ${PINNED_SHA}");
  `;
  assert.deepEqual(commandsFor(source), ["show", "cat-file", "log"]);
});

test("guard resolves callback-local child-process bindings and aliases", () => {
  const source = `
    import { execFileSync as importedExecFileSync } from "node:child_process";
    import * as importedChildProcess from "node:child_process";
    test("local bindings", () => {
      const { execFileSync: runShow } = require("node:child_process");
      runShow("git", ["show", "${PINNED_SHA}:package.json"]);
      {
        const childProcess = require("child_process");
        childProcess["execFileSync"]("git", ["cat-file", "blob", "${PINNED_SHA}:package.json"]);
      }
      const runLog = require("node:child_process").execSync;
      runLog("git log -1 ${PINNED_SHA}");
      const aliasedExecFileSync = importedExecFileSync;
      aliasedExecFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
      const namespacedExecFileSync = importedChildProcess.execFileSync;
      namespacedExecFileSync("git", ["cat-file", "blob", "${PINNED_SHA}:package.json"]);
      const { execSync: destructuredNamespaceExecSync } = importedChildProcess;
      destructuredNamespaceExecSync("git log -1 ${PINNED_SHA}");
    });
  `;
  assert.deepEqual(commandsFor(source), [
    "show",
    "cat-file",
    "log",
    "show",
    "cat-file",
    "log",
  ]);
});

test("guard respects parameter and local shadowing in each lexical scope", () => {
  const source = `
    import { execFileSync, execSync } from "node:child_process";
    import * as childProcess from "node:child_process";
    function parameterShadow(execFileSync, childProcess, require) {
      execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
      childProcess.execFileSync("git", ["cat-file", "blob", "${PINNED_SHA}:package.json"]);
      require("node:child_process").execSync("git log -1 ${PINNED_SHA}");
    }
    function localShadow() {
      const execSync = () => {};
      execSync("git log -1 ${PINNED_SHA}");
      function execFileSync() {}
      execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
    }
    execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
  `;
  assert.deepEqual(commandsFor(source), ["show"]);
});

test("guard finds history subcommands after supported Git global options", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["--no-pager", "show", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["--no-pager", "cat-file", "blob", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["--no-pager", "log", "-1", "${PINNED_SHA}"]);
    execFileSync("git", ["-C", ".", "show", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["-C", ".", "cat-file", "blob", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["-C", ".", "log", "-1", "${PINNED_SHA}"]);
  `;
  assert.deepEqual(commandsFor(source), [
    "show",
    "cat-file",
    "log",
    "show",
    "cat-file",
    "log",
  ]);
});

test("guard accepts supported Git global options before non-history commands", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["--no-pager", "status", "--short"]);
    execFileSync("git", ["-C", ".", "diff", "--stat"]);
  `;
  assert.deepEqual(commandsFor(source), []);
});

test("guard rejects LF and CRLF separators hiding forbidden shell commands", () => {
  const source = `
    import { execSync } from "node:child_process";
    execSync("git status\\n git show ${PINNED_SHA}:package.json");
    execSync("git status\\r\\n git --no-pager show ${PINNED_SHA}:package.json");
    execSync("git status\\n git cat-file blob ${PINNED_SHA}:package.json");
    execSync("git status\\r\\n git -C . cat-file blob ${PINNED_SHA}:package.json");
    execSync("git status\\n git log -1 ${PINNED_SHA}");
    execSync("git status\\r\\n git -c core.quotePath=false log -1 ${PINNED_SHA}");
  `;
  assert.deepEqual(commandsFor(source), [
    "malformed-command-string",
    "malformed-command-string",
    "malformed-command-string",
    "malformed-command-string",
    "malformed-command-string",
    "malformed-command-string",
  ]);
});

test("guard accepts quoted newlines as arguments and a safe status command", () => {
  const source = `
    import { execSync } from "node:child_process";
    execSync("git status 'label\\n git show ${PINNED_SHA}:package.json'");
    execSync("git status \\\"label\\r\\n git log ${PINNED_SHA}\\\"");
    execSync("git status --short");
  `;
  assert.deepEqual(commandsFor(source), []);
});

test("guard fails closed for unknown and malformed Git global options", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["--future-option", "show", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["--git-dir"]);
    execFileSync("git", ["-C", dynamicPath, "log"]);
  `;
  assert.deepEqual(commandsFor(source), [
    "unknown-global-option",
    "malformed-global-option",
    "malformed-global-option",
  ]);
});

test("an exact justified history exception suppresses only its approved call", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
  `;
  const findings = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source);
  const approved = {
    ...findings[0],
    justification: "This synthetic entry proves exact exception matching.",
  };
  assert.deepEqual(applyExactHistoryExceptions(findings, [approved]), []);
});

test("history exceptions fail closed when any exact field is mutated", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
  `;
  const [finding] = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source);
  const approved = {
    ...finding,
    justification: "This synthetic entry proves exact exception matching.",
  };
  const mutations = [
    { ...approved, path: "tests/unit/install-updates-exports.test.ts" },
    {
      ...approved,
      invocation: approved.invocation.replace("execFileSync", "execFile"),
    },
    { ...approved, command: "log" },
    {
      ...approved,
      invocation: approved.invocation.replace("package.json", "package-lock.json"),
    },
    { ...approved, justification: "" },
  ];
  for (const mutation of mutations) {
    assert.throws(
      () => applyExactHistoryExceptions([finding], [mutation]),
      /exact history exception|non-empty justification/,
    );
  }
  for (const changedSource of [
    source.replaceAll("execFileSync", "execFile"),
    source.replace('"show"', '"log"'),
    source.replace("package.json", "package-lock.json"),
  ]) {
    const changedFindings = findForbiddenTestHistoryCommands(
      SYNTHETIC_PATH,
      changedSource,
    );
    assert.throws(
      () => applyExactHistoryExceptions(changedFindings, [approved]),
      /exact history exception/,
    );
  }
});

test("a history exception cannot exempt duplicate invocations broadly", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
    execFileSync("git", ["show", "${PINNED_SHA}:package.json"]);
  `;
  const findings = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source);
  const approved = {
    ...findings[0],
    justification: "Only the first exact source location is approved.",
  };
  assert.deepEqual(applyExactHistoryExceptions(findings, [approved]), [
    findings[1],
  ]);
});
