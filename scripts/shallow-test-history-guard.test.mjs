/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import { analyzeShallowCommands } from "./shallow-test-history-guard.mjs";

const PRELUDE = 'import { execFileSync as run } from "node:child_process";\n';
const argv = (executable, args, options = "") =>
  `run(${JSON.stringify(executable)}, ${JSON.stringify(args)}${options ? `, ${options}` : ""});`;

function findingsFor(source, file = "case.mjs") {
  return analyzeShallowCommands(PRELUDE + source, file);
}

function assertRefused(category, source, line = 2) {
  const findings = findingsFor(source);
  assert.ok(
    findings.some((finding) =>
      finding.category === category && finding.line === line
    ),
    `${category} at line ${line}: ${source}\n${JSON.stringify(findings)}`,
  );
  for (const finding of findings) {
    assert.equal(finding.file, "case.mjs");
    assert.equal(typeof finding.message, "string");
    assert.ok(finding.message.length > 0 && finding.message.length <= 128);
  }
}

test("exported guard accepts only statically proved command controls", () => {
  const controls = [
    argv("node", ["--version"]),
    argv("echo", ["git", "show", "HEAD:file"]),
    argv("/usr/bin/printf", ["git show HEAD:file"]),
    argv("git", ["status", "--porcelain"]),
    argv("git", ["diff", "--check"]),
    argv("git", ["ls-files", "-z"]),
    argv("/usr/bin/git", ["status", "--short"]),
    argv("C:\\tools\\git.exe", ["diff", "--check"]),
    argv("command", ["--", "git", "status"]),
    argv("env", ["--", "git", "status"]),
    argv("git", ["-c", "alias.status=show HEAD:file", "status"]),
    argv("git", ["-c", "ALIAS.unused=!ignored", "status"]),
    argv("git", ["status"], '{ shell: false, encoding: "utf8" }'),
    'const executable = "g" + "it"; const args = ["sta" + "tus"]; run(executable, args);',
    'const verb = "status"; run(`git`, [`${verb}`]);',
    'const invoke = run; invoke("git", ["status"]);',
    'const invoke = run.bind(null, "git"); invoke(["status"]);',
    'run.call(null, "git", ["status"]);',
    'run.apply(null, ["git", ["status"]]);',
    'Reflect.apply(run, null, ["git", ["status"]]);',
    'const { execFileSync: invoke } = require("node:child_process"); invoke("git", ["status"]);',
    'import cp from "child_process"; cp["execFileSync"]("git", ["status"]);',
    'import { createRequire as make } from "node:module"; const load = make(import.meta.url); const cp = load("node:child_process"); cp.execFileSync("git", ["status"]);',
    'import * as mod from "module"; const load = mod.createRequire(import.meta.url); const { execFileSync: invoke } = load("child_process"); invoke("git", ["status"]);',
    'import { execSync } from "node:child_process"; execSync("git status --short");',
    'import { execSync } from "node:child_process"; execSync("command -- env -- /usr/bin/git diff --check");',
    'import { execa } from "execa"; execa("git", ["status"]);',
    'const text = "git show HEAD:file"; console.log(text);',
    'function unrelated(run) { run("git", ["show", "HEAD:file"]); }',
  ];
  for (const source of controls) {
    assert.deepEqual(findingsFor(source), [], source);
  }
});

test("shell-enabled argv APIs fail closed while non-shell forms stay usable", () => {
  for (const [moduleName, names] of [
    ["node:child_process", ["execFile", "execFileSync", "spawn", "spawnSync"]],
    ["execa", ["execa", "execaSync"]],
  ]) {
    for (const name of names) {
      const prefix = `import { ${name} as invoke } from "${moduleName}";\n`;
      assert.deepEqual(
        analyzeShallowCommands(
          prefix + 'invoke("git", ["status"], { shell: false });',
          "api.mjs",
        ),
        [],
      );
      const findings = analyzeShallowCommands(
        prefix + 'invoke("git", ["status"], { shell: true });',
        "api.mjs",
      );
      assert.deepEqual(
        findings.map(({ category, line }) => [category, line]),
        [["options", 2]],
      );
    }
  }
});

test("diagnostics pin category and source line across uncertain command classes", () => {
  const cases = [
    ["options", argv("git", ["status"], "options")],
    ["options", argv("git", ["status"], "{ env: {} }")],
    ["options", argv("git", ["status"], "{ uid: 0 }")],
    ["options", argv("git", ["status"], "{ gid: 0 }")],
    ["options", argv("git", ["status"], '{ cwd: "elsewhere" }')],
    ["options", argv("git", ["status"], "{ ...options, shell: false }")],
    ["git", argv("git", ["rev-parse", "HEAD"])],
    ["git", argv("git", ["rev-parse", "HEAD"], '{ cwd: "child" }')],
    ["git", argv("git", ["-C", "child", "rev-parse", "HEAD"])],
    ["git", argv("git", ["-c", "include.path=aliases", "shortcut"])],
    ["git", argv("git", ["STATUS"])],
    ["git", argv("git", ["shortcut"])],
    ["git", argv("git", ["--config-env=alias.shortcut=CONFIG", "shortcut"])],
    ["options", argv("git", ["shortcut"], '{ env: { GIT_CONFIG_COUNT: "1" } }')],
    ["executable", argv("env", ["GIT_DIR=elsewhere", "git", "status"])],
    ["executable", argv("env", ["-i", "git", "status"])],
    ["executable", 'run(executable, ["status"]);'],
    ["executable", argv("/bin/sh", ["-c", "git status"])],
    ["executable", argv("node", ["-e", "process.exit()"] )],
    ["executable", argv("unknown-launcher", ["git", "status"])],
    ["shell", 'import { execSync } from "child_process"; execSync("git status; node --version");'],
    ["shell", 'import { execSync } from "child_process"; execSync("git $(echo status)");'],
    ["shell", 'import { execSync } from "child_process"; execSync("git \'status\'");'],
    ["shell", 'import { execSync } from "child_process"; execSync("git status > output");'],
    ["binding", 'let invoke = run; invoke("git", ["status"]);'],
    ["binding", 'let invoke; invoke = run; invoke("git", ["status"]);'],
    ["binding", 'const holder = { invoke: run }; holder.invoke("git", ["status"]);'],
    ["binding", "useCallback(run);"],
    ["binding", "function factory() { return run; }"],
    ["binding", "export const invoke = run;"],
    ["invocation", "run.apply(null, unknown);"],
    ["invocation", "run.call(null, ...unknown);"],
    ["invocation", "Reflect.apply(run, null, unknown);"],
    ["invocation", 'run.bind(null, ...unknown)("git", ["status"]);'],
    ["invocation", 'run[method]("git", ["status"]);'],
    ["invocation", 'new run("git", ["status"]);'],
    ["invocation", 'run?.("git", ["status"]);'],
    ["loader", 'const cp = unknownLoader("node:child_process"); cp.execFileSync("git", ["status"]);'],
    ["loader", 'import { createRequire } from "module"; const load = createRequire(base); load("child_process");'],
    ["loader", "const name = getName(); const cp = require(name);"],
    ["loader", 'const cp = await import("node:child_process");'],
    ["executable", 'const executable = prefix + "git"; run(executable, ["status"]);'],
    ["invocation", 'const verb = getVerb(); run("git", [`${verb}`]);'],
    ["invocation", 'const args = ["status"]; args.push("HEAD"); run("git", args);'],
    ["invocation", 'const args = ["status"]; mutate(args); run("git", args);'],
    ["invocation", 'const args = ["status"]; const alias = args; alias[0] = "show"; run("git", args);'],
    ["options", 'const options = { shell: false }; options.shell = true; run("git", ["status"], options);'],
  ];
  for (const [category, source] of cases) assertRefused(category, source);
});

test("Git history and acquisition families are refused through supported wrappers", () => {
  const commands = [
    ["show", "HEAD:file"],
    ["cat-file", "-p", "HEAD"],
    ["log"],
    ["rev-list", "--all"],
    ["ls-tree", "HEAD"],
    ["blame", "file"],
    ["annotate", "file"],
    ["reflog"],
    ["show-ref"],
    ["for-each-ref"],
    ["fetch", "--depth=2"],
    ["fetch", "--deepen", "2"],
    ["fetch", "--unshallow"],
    ["pull", "--depth", "2"],
    ["pull", "--deepen=2"],
    ["pull", "--unshallow"],
  ];
  for (const args of commands) {
    const encoded = JSON.stringify(args);
    for (const source of [
      argv("git", args),
      `run.call(null, "git", ${encoded});`,
      `run.apply(null, ["git", ${encoded}]);`,
      `Reflect.apply(run, null, ["git", ${encoded}]);`,
      `const invoke = run.bind(null, "git"); invoke(${encoded});`,
      `import { execa } from "execa"; execa("git", ${encoded});`,
      `import { spawn } from "child_process"; spawn("/usr/bin/git", ${encoded});`,
    ]) {
      assertRefused("git", source);
    }
  }
});

test("one bounded shell grammar rejects malformed or compound input", () => {
  for (const command of [
    "git status && true",
    "git status | cat",
    "git `echo status`",
    "git status # comment",
    "git \\\nstatus",
    'git "status',
    "git status\0",
    "git\tstatus",
  ]) {
    const source =
      `import { execSync } from "child_process";\nexecSync(${JSON.stringify(command)});`;
    assert.deepEqual(
      analyzeShallowCommands(source, "shell.mjs").map(({ category, line }) => [category, line]),
      [["shell", 2]],
      command,
    );
  }
  assert.deepEqual(
    analyzeShallowCommands("const value = ;").map(({ category, line }) => [category, line]),
    [["syntax", 1]],
  );
});

test("bounded analysis fails closed without evaluating adversarial source", () => {
  globalThis.__shallowGuardExecuted = false;
  const source = [
    'import { execFileSync } from "node:child_process";',
    "globalThis.__shallowGuardExecuted = true;",
    'execFileSync("git", ["show", "HEAD:file"]);',
  ].join("\n");
  assert.ok(analyzeShallowCommands(source, "inert.mjs").length > 0);
  assert.equal(globalThis.__shallowGuardExecuted, false);
  delete globalThis.__shallowGuardExecuted;

  assert.deepEqual(
    analyzeShallowCommands(" ".repeat(512_001)).map(({ category, line }) => [category, line]),
    [["syntax", 1]],
  );
  assert.ok(findingsFor(`run("git", [${'"status",'.repeat(300)}]);`).length > 0);
});
