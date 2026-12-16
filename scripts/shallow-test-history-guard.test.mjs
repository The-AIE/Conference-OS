/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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

async function commandsForMutation(name, mutate, source) {
  const guardPath = join(process.cwd(), "scripts", "shallow-test-history-guard.mjs");
  const original = readFileSync(guardPath, "utf8");
  const mutated = mutate(original);
  assert.notEqual(mutated, original, `${name} must change the guard source`);
  const mutatedPath = join(
    process.cwd(),
    "scripts",
    `.shallow-test-history-guard-${name}-${process.pid}.mjs`,
  );
  writeFileSync(mutatedPath, mutated);
  try {
    const guard = await import(`${pathToFileURL(mutatedPath).href}?mutation=${name}`);
    return guard.findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source).map(
      ({ command }) => command,
    );
  } finally {
    rmSync(mutatedPath, { force: true });
  }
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

test("guard rejects interpolated and partially dynamic Git command strings", () => {
  const source = `
    import { execSync } from "node:child_process";
    const sha = "${PINNED_SHA}";
    execSync(\`git show \${sha}:x\`);
    execSync("git " + command);
  `;
  assert.deepEqual(commandsFor(source), ["dynamic-command-string", "dynamic-command-string"]);
});

test("guard rejects spawn APIs and execa aliases while preserving unrelated calls", () => {
  const source = `
    import { spawn as run, spawnSync } from "node:child_process";
    import { execa as x, execaSync } from "execa";
    import * as ex from "execa";
    run("git", ["show", "${PINNED_SHA}:x"]);
    spawnSync("git", ["log", "${PINNED_SHA}"]);
    x("git", ["cat-file", "blob", "${PINNED_SHA}:x"]);
    execaSync("git", ["ls-tree", "${PINNED_SHA}"]);
    ex.execa("git", ["rev-list", "${PINNED_SHA}"]);
    run("node", ["safe.mjs"]);
  `;
  assert.deepEqual(commandsFor(source), ["show", "log", "cat-file", "ls-tree", "rev-list"]);
});

test("guard rejects every history-capable Git form and accepts worktree-only forms", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    execFileSync("git", ["ls-tree", "${PINNED_SHA}"]);
    execFileSync("git", ["rev-parse", "HEAD"]);
    execFileSync("git", ["rev-list", "HEAD"]);
    execFileSync("git", ["merge-base", "HEAD", "main"]);
    execFileSync("git", ["diff", "HEAD", "--", "x"]);
    execFileSync("git", ["archive", "HEAD"]);
    execFileSync("git", ["grep", "needle", "HEAD"]);
    execFileSync("git", ["-c", "alias.s=show", "s", "${PINNED_SHA}:x"]);
    execFileSync("git", ["--no-pager", "status", "--short"]);
    execFileSync("git", ["diff", "--cached", "--", "x"]);
    execFileSync("git", ["grep", "needle", "--", "x"]);
    execFileSync("git", ["ls-files", "--", dynamicPath]);
  `;
  assert.deepEqual(commandsFor(source), ["ls-tree", "rev-parse", "rev-list", "merge-base", "diff", "archive", "grep", "show"]);
});

test("guard fails closed for dynamic Git argv and subcommands", () => {
  const source = `
    import { execFileSync, spawnSync } from "node:child_process";
    const cmd = "show";
    execFileSync("git", [cmd, "${PINNED_SHA}:x"]);
    execFileSync("git", args);
    spawnSync("git", ["diff", revision]);
  `;
  assert.deepEqual(commandsFor(source), ["dynamic-git-arguments", "dynamic-git-arguments", "dynamic-git-arguments"]);
});

test("guard resolves awaited imports, importActual, function aliases, and shadowing", () => {
  const source = `
    async function reads() {
      const cp = await import("node:child_process");
      const actual = await vi.importActual("node:child_process");
      const run = cp.execFileSync;
      run("git", ["show", "${PINNED_SHA}:x"]);
      actual.spawnSync("git", ["log", "${PINNED_SHA}"]);
    }
    function shadow(cp) { cp.execFileSync("git", ["show", "${PINNED_SHA}:x"]); }
  `;
  assert.deepEqual(commandsFor(source), ["show", "log"]);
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

test("Git builtin names keep builtin precedence over same-invocation aliases", () => {
  const source = `
    import { execFileSync, spawnSync, execSync } from "node:child_process";
    import { execaSync } from "execa";
    execFileSync("git", ["-c", "alias.show=status", "show", "${PINNED_SHA}:x"]);
    spawnSync("git", ["-c", "alias.log=status", "log", "-1", "${PINNED_SHA}"]);
    execaSync("git", ["-c", "alias.diff=status", "diff", "HEAD"]);
    execSync("git -c alias.show=status show ${PINNED_SHA}:x");
    execSync("git -c 'alias.grep=status' grep needle HEAD");
  `;
  assert.deepEqual(commandsFor(source), ["show", "log", "diff", "show", "grep"]);
});

test("literal exec and execSync strings expand history aliases like argv APIs", () => {
  const source = `
    import { exec as importedExec, execSync as importedExecSync } from "node:child_process";
    const { exec: requiredExec } = require("child_process");
    const requiredExecSync = require("node:child_process").execSync;
    importedExec("git -c alias.s=show s ${PINNED_SHA}:x", () => {});
    importedExecSync("git -c 'alias.h=log -1' h ${PINNED_SHA}");
    requiredExec("git -c alias.d=diff d HEAD -- x", () => {});
    requiredExecSync("git -c alias.g=grep g needle HEAD -- x");
    importedExecSync("git -c Alias.caseful=show caseful ${PINNED_SHA}:x");
    importedExecSync("git -c alias.ok=status ok --short");
  `;
  assert.deepEqual(commandsFor(source), ["show", "log", "diff", "grep", "show"]);
});

test("Git aliases follow safe chains and fail closed for dynamic definitions and cycles", () => {
  const source = `
    import { execFileSync, execSync } from "node:child_process";
    execFileSync("git", ["-c", "alias.first=second", "-c", "alias.second=show", "first", "${PINNED_SHA}:x"]);
    execSync("git -c alias.first=second -c alias.second=status first --short");
    execSync("git --config-env=alias.dynamic=GIT_DYNAMIC_ALIAS dynamic ${PINNED_SHA}:x");
    execFileSync("git", ["-c", "alias.a=b", "-c", "alias.b=a", "a", "${PINNED_SHA}:x"]);
  `;
  assert.deepEqual(commandsFor(source), ["show", "dynamic-git-alias", "git-alias-cycle"]);
});

test("pre-subcommand double dash does not become the diff or grep pathspec divider", () => {
  const source = `
    import { execFileSync, execSync } from "node:child_process";
    execFileSync("git", ["--", "diff", "HEAD"]);
    execFileSync("git", ["--", "diff", "HEAD", "--", "x"]);
    execFileSync("git", ["--", "diff", "--cached", "--", "x"]);
    execFileSync("git", ["--", "grep", "needle", "HEAD"]);
    execFileSync("git", ["--", "grep", "needle", "HEAD", "--", "x"]);
    execFileSync("git", ["--", "grep", "needle", "--", "x"]);
    execSync("git -- diff HEAD -- x");
    execSync("git -- grep needle HEAD -- x");
    execSync("git -- diff --cached -- x");
    execSync("git -- grep needle -- x");
    execFileSync("git", ["--", "diff", revision, "--", "x"]);
    execFileSync("git", ["--", "grep", pattern, "HEAD", "--", "x"]);
    execSync("git --");
  `;
  assert.deepEqual(commandsFor(source), [
    "diff",
    "diff",
    "grep",
    "grep",
    "diff",
    "grep",
    "dynamic-git-arguments",
    "dynamic-git-arguments",
    "malformed-global-option",
  ]);
});

test("targeted mutations prove builtin, alias, and separator parser boundaries", async () => {
  assert.deepEqual(
    await commandsForMutation(
      "builtin-precedence",
      (source) => source.replace(
        "if (GIT_BUILTIN_COMMANDS.has(command) || !aliases.has(command)) {",
        "if (!aliases.has(command)) {",
      ),
      `import { execFileSync } from "node:child_process";
       execFileSync("git", ["-c", "alias.show=status", "show", "${PINNED_SHA}:x"]);`,
    ),
    [],
  );
  assert.deepEqual(
    await commandsForMutation(
      "command-string-alias",
      (source) => source.replace(
        "return classifyGitTokens(tokens.slice(index + 1));",
        "return classifyGitCommand(tokens[index + 1], tokens.slice(index + 2));",
      ),
      `import { execSync } from "node:child_process";
       execSync("git -c alias.s=show s ${PINNED_SHA}:x");`,
    ),
    [],
  );
  assert.deepEqual(
    await commandsForMutation(
      "pre-command-separator",
      (source) => source.replace(
        "const args = tokens.slice(index + 1);",
        "const args = tokens;",
      ),
      `import { execFileSync } from "node:child_process";
       execFileSync("git", ["--", "diff", "HEAD"]);
       execFileSync("git", ["--", "grep", "needle", "HEAD"]);`,
    ),
    [],
  );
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
    api: findings[0].api, command: findings[0].command, invocation: findings[0].invocation, path: findings[0].path,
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
    api: finding.api, command: finding.command, invocation: finding.invocation, path: finding.path,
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
    api: findings[0].api, command: findings[0].command, invocation: findings[0].invocation, path: findings[0].path,
    justification: "Only the first exact source location is approved.",
  };
  assert.throws(() => applyExactHistoryExceptions(findings, [approved]), /exact history exception/);
});

test("history exceptions ignore preceding-line edits but reject invocation near misses", () => {
  const source = `import { execFileSync } from "node:child_process";\nexecFileSync("git", ["show", "${PINNED_SHA}:x"]);`;
  const [finding] = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source);
  const approved = { api: finding.api, command: finding.command, invocation: finding.invocation, path: finding.path, justification: "exact stable invocation" };
  const shifted = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, `// preceding line\n${source}`);
  assert.deepEqual(applyExactHistoryExceptions(shifted, [approved]), []);
  const nearMiss = findForbiddenTestHistoryCommands(SYNTHETIC_PATH, source.replace(":x", ":y"));
  assert.throws(() => applyExactHistoryExceptions(nearMiss, [approved]), /exact history exception/);
});

test("scanner covers spec files and resolves the repository root from its module", () => {
  const fixtureRoot = mkdtempSync(join(process.cwd(), ".shallow-history-root-"));
  try {
    mkdirSync(join(fixtureRoot, "tests", "unit"), { recursive: true });
    mkdirSync(join(fixtureRoot, "tests", "spec"), { recursive: true });
    writeFileSync(join(fixtureRoot, "tests", "unit", "safe.test.ts"), "export {};\n");
    writeFileSync(join(fixtureRoot, "tests", "spec", "bad.spec.ts"), `import { execFileSync } from "node:child_process"; execFileSync("git", ["show", "${PINNED_SHA}:x"]);`);
    assert.equal(scanUnitTestsForPinnedHistory(fixtureRoot)[0].path, "tests/spec/bad.spec.ts");
    const previous = process.cwd();
    try {
      process.chdir(fixtureRoot);
      assert.deepEqual(scanUnitTestsForPinnedHistory(), []);
    } finally {
      process.chdir(previous);
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("shell strings fail closed around environment and compound history reads", () => {
  const source = `
    import { execSync } from "node:child_process";
    execSync("MODE=test git show ${PINNED_SHA}:x");
    execSync("env MODE=test git describe HEAD");
    execSync("cd fixture && git log -1");
    execSync("echo ok; git blame x");
    execSync("printf x | git name-rev HEAD");
    execSync("echo $(git shortlog HEAD)");
    execSync("git status --short");
    execSync("echo harmless");
  `;
  assert.deepEqual(commandsFor(source), [
    "show", "describe", "malformed-command-string", "malformed-command-string",
    "malformed-command-string", "malformed-command-string",
  ]);
});

test("createRequire aliases resolve only the real child-process module", () => {
  const source = `
    import { createRequire as makeRequire } from "node:module";
    import * as moduleApi from "node:module";
    const req = makeRequire(import.meta.url);
    const req2 = moduleApi.createRequire(import.meta.url);
    const { execSync: run } = req("node:child_process");
    req2("child_process").execFileSync("git", ["blame", "x"]);
    run("git describe HEAD");
    const harmless = req("node:path");
    function createRequire() { return () => ({ execSync() {} }); }
    createRequire()("node:child_process").execSync("git log HEAD");
    harmless.join("a", "b");
  `;
  assert.deepEqual(commandsFor(source), ["blame", "describe"]);
});

test("every additional history reader and deepening operation is rejected", () => {
  const commands = [
    "blame", "diff-tree", "describe", "shortlog", "reflog", "whatchanged",
    "format-patch", "show-branch", "name-rev",
  ];
  const argv = commands.map((command) =>
    `execFileSync("git", ["${command}", "HEAD"]);`,
  ).join("\n");
  const strings = commands.map((command) =>
    `execSync("git ${command} HEAD");`,
  ).join("\n");
  const source = `
    import { execFileSync, execSync } from "node:child_process";
    ${argv}
    ${strings}
    execFileSync("git", ["fetch", "--deepen=2", "origin"]);
    execFileSync("git", ["fetch", "--unshallow", "origin"]);
    execSync("git pull --depth 2 origin main");
    execFileSync("git", ["status", "--short"]);
    execFileSync("git", ["diff", "--cached", "--", "x"]);
    execFileSync("git", ["ls-files", "--", "x"]);
  `;
  assert.deepEqual(commandsFor(source), [
    ...commands, ...commands, "fetch", "fetch", "pull",
  ]);
});

test("constant dataflow, later aliases, and invocation wrappers cannot bypass classification", () => {
  const source = `
    import { execFileSync, execSync } from "node:child_process";
    const git = "git";
    const argv = ["show", "${PINNED_SHA}:x"];
    const command = "git blame x";
    let later;
    later = execSync;
    execFileSync(git, argv);
    later(command);
    execFileSync.call(null, "git", ["describe", "HEAD"]);
    Reflect.apply(execSync, null, ["git shortlog HEAD"]);
    execSync.apply(null, dynamicArguments);
  `;
  assert.deepEqual(commandsFor(source), [
    "show", "blame", "describe", "shortlog", "dynamic-child-process-invocation",
  ]);
});

test("mutated or ambiguous aliases and values fail closed", () => {
  const source = `
    import { execSync } from "node:child_process";
    let run = execSync;
    run = other;
    run("git show HEAD:x");
    let command = "git show HEAD:x";
    command = harmless;
    execSync(command);
  `;
  assert.deepEqual(commandsFor(source), [
    "dynamic-child-process-invocation", "dynamic-command-string",
  ]);
});

test("only a statically proved temporary-repository local HEAD lookup is safe", () => {
  const source = `
    import { execFileSync } from "node:child_process";
    import { mkdtempSync } from "node:fs";
    import { join } from "node:path";
    import { tmpdir } from "node:os";
    const fixture = join(mkdtempSync(join(tmpdir(), "head-")), "repo");
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: fixture, encoding: "utf8" });
    execFileSync("git", ["rev-parse", "HEAD~1"], { cwd: fixture, encoding: "utf8" });
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: process.cwd(), encoding: "utf8" });
    execFileSync("git", dynamicArgs, { cwd: fixture });
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: dynamicCwd });
  `;
  assert.deepEqual(commandsFor(source), [
    "rev-parse", "rev-parse", "dynamic-git-arguments", "rev-parse",
  ]);
});

test("targeted mutations prove the new shell, loader, family, dataflow, wrapper, and local-HEAD boundaries", async () => {
  const cases = [
    ["env-prefix", 'while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index += 1;', "while (false) index += 1;", 'import { execSync } from "node:child_process"; execSync("MODE=x git show HEAD:x");'],
    ["create-require", 'callee?.family === "module" && callee.api === "createRequire"', "false", 'import { createRequire } from "node:module"; const r=createRequire(import.meta.url); r("node:child_process").execSync("git show HEAD:x");'],
    ["history-family", '"archive", "blame",', '"archive",', 'import { execSync } from "node:child_process"; execSync("git blame x");'],
    ["constant-data", "if (scope && ts.isIdentifier(node)) {", "if (false && scope && ts.isIdentifier(node)) {", 'import { execFileSync } from "node:child_process"; const c="git"; execFileSync(c,["show","HEAD:x"]);'],
    ["call-wrapper", "if (ts.isPropertyAccessExpression(call.expression)) {\n    const wrapper", "if (false && ts.isPropertyAccessExpression(call.expression)) {\n    const wrapper", 'import { execSync } from "node:child_process"; execSync.call(null, "git show HEAD:x");'],
    ["local-head", 'stringValue(argv[1], scope) !== "HEAD"', 'stringValue(argv[1], scope) !== "HEAD~1"', 'import { execFileSync } from "node:child_process"; import { mkdtempSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os"; const d=join(mkdtempSync(join(tmpdir(),"x-")),"r"); execFileSync("git",["rev-parse","HEAD~1"],{cwd:d});'],
  ];
  for (const [name, before, after, source] of cases) {
    assert.deepEqual(await commandsForMutation(name, (text) => text.replace(before, after), source), [], name);
  }
});
