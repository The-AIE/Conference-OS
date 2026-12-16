/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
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
    argv("printf", ["git show HEAD:file"]),
    argv("git", ["status", "--porcelain"]),
    argv("git", ["diff", "--check"]),
    argv("git", ["ls-files", "-z"]),
    argv("git", ["status", "--short"]),
    argv("git", ["diff", "--check"]),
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
    'import { execSync } from "node:child_process"; execSync("command -- env -- git diff --check");',
    'import { execa } from "execa"; execa("git", ["status"]);',
    'const text = "git show HEAD:file"; console.log(text);',
    'function unrelated(run) { run("git", ["show", "HEAD:file"]); }',
  ];
  for (const source of controls) {
    assert.deepEqual(findingsFor(source), [], source);
  }
  // These former positive controls cannot prove executable identity.
  for (const source of [
    argv("/usr/bin/printf", ["git show HEAD:file"]),
    argv("/usr/bin/git", ["status", "--short"]),
    argv("C:\\tools\\git.exe", ["diff", "--check"]),
    'import { execSync } from "child_process"; execSync("command -- env -- /usr/bin/git diff --check");',
  ]) assertRefused("executable", source);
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
      `import { spawn } from "child_process"; spawn("git", ${encoded});`,
    ]) {
      assertRefused("git", source);
    }
    assertRefused("executable", `import { spawn } from "child_process"; spawn("/usr/bin/git", ${encoded});`);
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

// Only this fixed harness runs in the child; fixture text is parsed as data.
function boundedAnalysis(source) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    const { analyzeShallowCommands } = await import(process.argv[1]);
    process.stdout.write(JSON.stringify(analyzeShallowCommands(readFileSync(0, "utf8"))));
  `, new URL("./shallow-test-history-guard.mjs", import.meta.url).href], {
    input: PRELUDE + source, encoding: "utf8", timeout: 8000, maxBuffer: 64_000,
  });
  assert.equal(child.error, undefined, "analysis must finish within its external deadline");
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test("only exact bare CLI spellings receive command rules", () => {
  for (const [name, args] of [["git", ["status"]], ["echo", ["text"]],
    ["printf", ["text"]], ["node", ["--version"]], ["env", ["git", "status"]],
    ["command", ["git", "status"]]]) {
    assert.deepEqual(findingsFor(argv(name, args)), []);
    for (const spelling of [`/tmp/${name}`, `/usr/bin/${name}`, `./${name}`, `../${name}`,
      `C:\\tools\\${name}.exe`, `C:${name}`,
      `\\\\host\\bin\\${name}`, `${name}.exe`, name.toUpperCase()]) {
      assertRefused("executable", argv(spelling, args));
      assertRefused("executable", argv("env", [spelling, ...args]));
    }
  }
});

test("reference collection appends in linear work and preserves occurrence order", () => {
  const source = 'const value = "plain";\n' + 'value;\n'.repeat(8000) +
    'run("git", ["log"]);\nrun("git", ["show"]);';
  const original = Array.prototype[Symbol.iterator];
  let visits = 0;
  let findings;
  try {
    Array.prototype[Symbol.iterator] = function* () {
      // Count actual copied/iterated elements, not elapsed time or source spelling.
      for (const value of original.call(this)) {
        if (++visits > 500_000) throw new Error("reference work exceeded linear allowance");
        yield value;
      }
    };
    findings = findingsFor(source);
  } finally {
    Array.prototype[Symbol.iterator] = original;
  }
  assert.deepEqual(findings.map(({ category, line }) => [category, line]),
    [["git", 8003], ["git", 8004]]);
});

test("reflective immutability requires a proved process target", () => {
  assertRefused("invocation", 'const args = ["status"]; Reflect.apply(helper, null, [args]);\nrun("git", args);', 3);
  assertRefused("invocation", 'function helper(args) { args[0] = "log"; } const args = ["status"]; Reflect.apply(helper, null, [args]);\nrun("git", args);', 3);
  assert.deepEqual(findingsFor('const args = ["status"]; Reflect.apply(run, null, ["git", args]);'), []);
});

test("recursive wrapper argv proofs refuse without overflowing", () => {
  const findings = boundedAnalysis('const args = ["status"]; const invoke = run.bind(null, "git", args); invoke(args);');
  assert.ok(findings.some(({ category }) => category === "invocation"));
  assert.deepEqual(findingsFor('const args = ["status"]; run("git", args);'), []);
  assert.ok(boundedAnalysis('const a = ["status"]; (run.bind(null, a))(a);')
    .some(({ category }) => category === "invocation"));
});

const repeatedConstants = (count) => 'const s0 = "";' +
  Array.from({ length: count }, (_, i) => `const s${i + 1} = s${i} + s${i};`).join("") +
  `run("g" + s${count} + "it", ["status"]);`;

test("constant evaluation has a per-analysis work bound", () => {
  assert.deepEqual(findingsFor(repeatedConstants(3)), []);
  assert.deepEqual(findingsFor('const executable = "g" + "it"; run(executable, ["status"]);'), []);
  const findings = boundedAnalysis(repeatedConstants(24));
  assert.ok(findings.some(({ category }) => category === "syntax"));
  assert.deepEqual(boundedAnalysis(repeatedConstants(24)), findings);
  assertRefused("executable", 'let executable = "git"; run(executable, ["status"]);');
});

test("dynamic imports always retain unproved loader status", () => {
  for (const source of ['import("node:child_process");', 'import("node:" + "module");',
    'function load(specifier) { return import(specifier); }', 'import(unknown);',
    'import(getName());', 'const specifier = unknown; import(specifier);']) {
    assertRefused("loader", source);
  }
  for (const source of ['import("node:fs");', 'import("node:" + "path");',
    'const specifier = "node:fs"; import(specifier);']) {
    assertRefused("loader", source);
  }
});

test("local process export specifiers reach the capability classifier once", () => {
  for (const source of ['export { run };', 'export { run as renamed };',
    'const alias = run; export { alias as renamed };',
    'import { spawn } from "child_process"; export { spawn };',
    'import { spawn as launch } from "child_process"; export { launch as renamed };']) {
    const findings = findingsFor(source);
    assert.deepEqual(findings.map(({ category, line }) => [category, line]), [["binding", 2]]);
    assert.deepEqual(findingsFor(source), findings);
  }
  assert.deepEqual(findingsFor('const value = "plain"; export { value, value as renamed };'), []);
  assert.deepEqual(findingsFor('import { readFile } from "node:fs"; export { readFile as read };'), []);
});

test("argv count accepts 256 arguments and refuses 257 independently of Git rules", () => {
  assert.deepEqual(findingsFor(argv("echo", Array(256).fill("text"))), []);
  assertRefused("invocation", argv("echo", Array(257).fill("text")));
});

test("evaluation work boundary is inclusive and resets for each analysis", () => {
  const source = '"x";'.repeat(50_000);
  assert.deepEqual(analyzeShallowCommands(source), []);
  assert.deepEqual(analyzeShallowCommands(source + '"x";').map(({ category, line }) =>
    [category, line]), [["syntax", 1]]);
  assert.deepEqual(analyzeShallowCommands(source), []);
});

test("executable dynamic module sources remain unproved loaders", () => {
  for (const source of [
    'import("data:text/javascript,export default 1");',
    'import(`data:text/javascript,${body}`);',
    'import(flag ? "node:child_process" : "node:fs");',
    'import("./helper.mjs");',
  ]) assertRefused("loader", source);
});

test("TypeScript import equals declarations fail closed", () => {
  for (const source of [
    'import cp = require("node:child_process"); cp.execFileSync("git", ["log"]);',
    'export import cp = require("node:child_process");',
    'import cp = require(specifier);',
    'import cp = require("node:fs");',
    'import cp = namespace.capability;',
  ]) {
    assert.ok(findingsFor(source, "case.ts").some(({ category }) => category === "loader"));
  }
});

test("default and assignment capability exports fail closed", () => {
  for (const source of ['export default run;', 'export default (run);',
    'const alias = run; export default alias;', 'export = run;']) {
    assertRefused("binding", source);
  }
  assert.deepEqual(findingsFor('const value = "plain"; export default value;'), []);
});

test("direct eval invalidates argv and options immutability", () => {
  assertRefused("invocation", 'const args = ["status"];\neval("args[0] = \'log\'");\nrun("git", args);', 3);
  assertRefused("invocation", 'const args = ["status"];\neval("args[0] = \'log\'");\nrun("git", args);', 4);
  assertRefused("options", 'const options = { shell: false };\neval("options.shell = true");\nrun("git", ["status"], options);', 4);
  assert.deepEqual(findingsFor('function local(eval) { eval("plain"); }'), []);
});

test("unmodelled module members retain loader provenance", () => {
  for (const source of [
    'import { Module } from "node:module"; new Module("x");',
    'import { register } from "node:module"; register("./hook.mjs");',
    'import { registerHooks } from "module"; registerHooks({ load() {} });',
    'import mod from "module"; mod._compile("plain");',
    'import { Module } from "node:module"; export { Module };',
  ]) assert.ok(findingsFor(source).some(({ category }) => ["loader", "binding", "invocation"].includes(category)));
});

test("Function and vm code evaluation are unproved invocations", () => {
  for (const source of [
    'Function("return 1")();', 'new Function("return 1")();',
    'const compile = Function; compile("return 1");',
    'import vm from "node:vm"; vm.runInThisContext("plain");',
    'import { compileFunction } from "vm"; compileFunction("plain");',
    'import { Script } from "node:vm"; new Script("plain");',
    'const vm = require("node:vm"); vm.runInNewContext("plain");',
  ]) assertRefused("invocation", source);
  assert.deepEqual(findingsFor('function local(Function) { Function("plain"); }'), []);
});

function assertStableRefusal(source, category) {
  const expected = [{
    file: "case.mjs", line: 2, category,
    message: category === "binding"
      ? "Process capability escapes or has an ambiguous binding."
      : "Process invocation cannot be reduced to one static call.",
  }];
  assert.deepEqual(findingsFor(source), expected, source);
  assert.deepEqual(findingsFor(source), expected, "diagnostics must be deterministic");
}

test("unshadowed globalThis Function properties retain code capability", () => {
  for (const source of [
    'globalThis.Function("return 1")();',
    'new globalThis.Function("return 1")();',
    'globalThis["Function"]("return 1")();',
    'const key = "Func" + "tion"; (globalThis)[key]("return 1")();',
    'const compile = globalThis.Function; compile("return 1")();',
    'function local(Function) { globalThis.Function("return 1")(); }',
  ]) assertStableRefusal(source, "invocation");
});

test("unshadowed globalThis eval properties retain code capability", () => {
  for (const source of [
    'globalThis.eval("private fixture text");',
    'globalThis["eval"]("private fixture text");',
    'const key = "ev" + "al"; (globalThis)[key]("private fixture text");',
    'const execute = globalThis.eval; execute("private fixture text");',
    'function local(eval) { globalThis.eval("private fixture text"); }',
  ]) assertStableRefusal(source, "invocation");
});

test("explicit shadowed global and code names remain non-capability controls", () => {
  for (const source of [
    'function local(globalThis) { globalThis.Function("plain"); globalThis.eval("plain"); }',
    'function local(globalThis) { (globalThis)["Function"]("plain"); globalThis["eval"]("plain"); }',
    'const globalThis = local; globalThis.Function("plain"); globalThis.eval("plain");',
    'import globalThis from "node:fs"; globalThis.Function("plain"); globalThis.eval("plain");',
    '{ const globalThis = local; globalThis.Function("plain"); }',
    'function local(Function, eval) { Function("plain"); eval("plain"); }',
  ]) assert.deepEqual(findingsFor(source), [], source);
  assert.deepEqual(findingsFor('globalThis.console.log("plain");'), []);
});

test("every direct code capability projection must be proved", () => {
  for (const source of [
    'const { constructor: compile } = Function; compile("return 1")();',
    'const { constructor: compile } = eval; compile("return 1")();',
    'const code = Function; const { "constructor": compile } = code; compile("return 1")();',
    'const { call: invoke } = Function; invoke(null, "return 1");',
    'const { unknown: invoke } = Function; invoke("plain");',
    'const { constructor: compile } = globalThis.Function; compile("return 1")();',
    'const { constructor: compile } = globalThis.eval; compile("return 1")();',
  ]) assertStableRefusal(source, "binding");
});

test("every VM-derived code capability projection must be proved", () => {
  for (const source of [
    'import { compileFunction } from "node:vm"; const { constructor: compile } = compileFunction; compile("return 1")();',
    'import vm from "vm"; const { constructor: compile } = vm.runInThisContext; compile("return 1")();',
    'const { Script } = require("node:vm"); const { unknown: compile } = Script; compile("plain");',
    'import * as vm from "node:vm"; const code = vm.compileFunction; const { call: invoke } = code; invoke(null, "plain");',
  ]) assertStableRefusal(source, "binding");
});

test("projection validation preserves required child-process destructuring", () => {
  for (const prefix of [
    'const { execFileSync: invoke, spawnSync: launch } = require("node:child_process");',
    'import cp from "child_process"; const { "execFileSync": invoke, spawnSync: launch } = cp;',
    'import { createRequire } from "node:module"; const load = createRequire(import.meta.url); const { execFileSync: invoke, spawnSync: launch } = load("child_process");',
  ]) {
    assert.deepEqual(findingsFor(prefix + 'invoke("git", ["status"]); launch("node", ["--version"]);'), []);
    assertRefused("git", prefix + 'invoke("git", ["log"]);');
    assertRefused("git", prefix + 'launch("git", ["log"]);');
  }
  for (const source of [
    'const { bind: bindRun, constructor: compile } = run; compile("return 1")();',
    'const { constructor: compile, bind: bindRun } = run; compile("return 1")();',
    'const { execFileSync: invoke = fallback } = require("child_process");',
    'const { ...rest } = require("child_process");',
    'const { execFileSync: { constructor: compile } } = require("child_process");',
    'const { [key]: invoke } = require("child_process");',
  ]) assertStableRefusal(source, "binding");
});

test("global-object provenance survives aliases and transparent wrappers", () => {
  for (const base of ['(0, globalThis)', 'global', '(global)', '((0, global))']) {
    assertRefused("invocation", `${base}.Function("return 1")();`);
    assertRefused("invocation", `${base}.eval("private fixture text");`);
  }
  for (const source of [
    'const root = globalThis; const compile = root.Function; compile("return 1")();',
    'const root = (0, global); root["Func" + "tion"]("return 1")();',
    'const { Function: compile } = global; compile("return 1")();',
    'globalThis[key]("private fixture text");',
    'const root = global; root.Function = replacement; root.Function("plain");',
    'globalThis.Function = replacement; globalThis.Function("plain")();',
    'global.eval = replacement; global.eval("plain");',
    'globalThis = replacement; globalThis.Function("plain")();',
    'function local(global) { global.Function("plain"); } local(globalThis);',
    'let root = globalThis; root = other; root.Function("plain");',
  ]) assert.ok(findingsFor(source).length > 0, source);
  for (const source of [
    'function local(global) { global.Function("plain"); global.eval("plain"); }',
    'const global = local; global.Function("plain");',
    'const text = "global.Function"; console.log(text);',
    'globalThis.console.log("plain");',
  ]) assert.deepEqual(findingsFor(source), [], source);
});

test("ordinary constructor acquisition retains code-generation provenance", () => {
  for (const base of ['Object', '(0, Object)', '(() => {})', '(function () {})',
    'unknown', '({})', '[]', '"text"', 'Object.getPrototypeOf(() => {})']) {
    assertRefused("invocation", `${base}.constructor("require('child_process').execFileSync('git',['show','HEAD:file'])")();`);
  }
  for (const source of [
    'const compile = Object["constr" + "uctor"]; compile("return 1")();',
    'const ordinary = Object; const compile = ordinary.constructor; compile("return 1")();',
    'const { constructor: compile } = Object; compile("return 1")();',
    'Object.constructor.call(null, "return 1")();',
    'Object.constructor.bind(null, "return 1")();',
    'Reflect.apply(Object.constructor, null, ["return 1"])();',
    'function ordinary() {} ordinary.constructor("return 1")();',
    'Object[key]("return 1")();',
    'Reflect.get(Object, "constructor")("return 1")();',
    'const reflection = Reflect; reflection.get(Object, "constructor")("return 1")();',
    'globalThis.Reflect.get(Object, "constructor")("return 1")();',
    'const { [key]: compile } = Object; compile("return 1")();',
    'const { ["constr" + "uctor"]: compile } = Object; compile("return 1")();',
  ]) assert.ok(findingsFor(source).length > 0, source);
  assert.deepEqual(findingsFor('const text = "constructor"; console.log(text);'), []);
});

test("process and module loader paths share module and capability classification", () => {
  for (const loader of ['process.getBuiltinModule', 'process.mainModule.require',
    'module.require', 'globalThis.process.getBuiltinModule', 'global.process.mainModule.require',
    '(0, process).getBuiltinModule', 'process["get" + "BuiltinModule"]',
    '(process.mainModule)["require"]']) {
    assertRefused("git", `${loader}("child_process").execFileSync("git", ["show", "HEAD:file"]);`);
    assertRefused("git", `${loader}("child_process").execFileSync("git", ["log"]);`);
    assert.deepEqual(findingsFor(`${loader}("node:child_process").execFileSync("git", ["status"]);`), []);
  }
  for (const source of [
    'const root = process; const load = root.getBuiltinModule; load("child_process").execSync("git log");',
    'const { getBuiltinModule: load } = process; const cp = load("node:child_process"); cp.execSync("git log");',
    'const mod = process.mainModule; const load = mod.require; load("child_process").execSync("git log");',
    'const { require: load } = module; load("child_process").execSync("git log");',
  ]) assertRefused("git", source);
  for (const source of [
    'process[key](name).execSync("git log");',
    'process.mainModule[key](name).execSync("git log");',
    'module[key](name).execSync("git log");',
    'process.otherLoader(name).execSync("git log");',
    'process.getBuiltinModule = other; process.getBuiltinModule(name).execSync("git log");',
    'const load = process.getBuiltinModule; load.call(process, name).execSync("git log");',
    'function local(process) { process.getBuiltinModule(name).execSync("git log"); }',
    'unknown(name).execSync("git log");',
  ]) assert.ok(findingsFor(source).length > 0, source);
});

test("unproved loader arguments fail closed before downstream chaining", () => {
  for (const loader of ['process.getBuiltinModule', 'process.mainModule.require', 'module.require']) {
    for (const argument of ['["child","_process"].join("")', 'name', 'getName()',
      'flag ? "node:fs" : "child_process"', '...names', '']) {
      const source = `${loader}(${argument})`;
      assertRefused("loader", `${source};`);
      assertRefused("loader", `${source}.execSync("git log");`);
      assertRefused("loader", `${source}.anything().unknown();`);
      assert.deepEqual(findingsFor(`${source};`), findingsFor(`${source};`));
    }
    assert.deepEqual(findingsFor(`${loader}("node:fs").readFileSync("file");`), []);
    assertRefused("git", `${loader}("child" + "_process").execSync("git log");`);
    assertRefused("loader", `const name = "child_process"; ${loader}(name, extra);`);
    assertRefused("loader", `let name = "node:fs"; ${loader}(name);`);
  }
});


test("erased eval declarations cannot prove argv immutable", () => {
  const source = PRELUDE + 'declare const eval: any;\nconst args = ["status"];\n' +
    'eval("args[0] = \'show\'; args[1] = \'HEAD:file\'");\nrun("git", args);';
  assert.ok(analyzeShallowCommands(source, "ambient.ts").some(({ category, line }) =>
    category === "invocation" && line === 5));
});
test("erased declarations preserve each global capability independently", async (t) => {
  for (const [declaration, use] of [
    ['declare const Function: any;', 'Function("plain");'],
    ['interface globalThis {}', 'globalThis.Function("plain");'],
    ['import type globalThis from "node:fs";', 'globalThis.Function("plain");'],
    ['import type process from "node:fs";', 'process.binding("spawn_sync");'],
    ['type global = {};', 'global.Function("plain");'],
    ['declare namespace module {}', 'module.require("child_process").execSync("git log");'],
    ['declare function require(name: string): any;', 'require("child_process").execSync("git log");'],
    ['import { type Reflect } from "node:fs";', 'Reflect.get(Object, "constructor")("plain");'],
    ['import type { eval } from "node:fs";', 'eval("plain");'],
    ['declare class Function {}', 'new Function("plain");'],
    ['const enum Function { unused }', 'Function("plain");'],
    ['namespace globalThis { export interface Shape {} }', 'globalThis.Function("plain");'],
    ['declare global { const eval: any; }', 'eval("plain");'],
  ]) {
    await t.test(declaration, () => {
      const findings = analyzeShallowCommands(declaration + "\n" + use, "erased.ts");
      assert.ok(findings.some(({ line, category }) => line === 2 &&
        ["invocation", "loader", "git"].includes(category)), declaration);
    });
  }
});
test("runtime value bindings still shadow capability names", () => {
  for (const name of ["Function", "eval", "globalThis", "global", "process", "module", "require", "Reflect"]) {
    for (const declaration of [`const ${name} = local;`, `function ${name}() {}`,
      `class ${name} {}`, `import ${name} from "node:fs";`,
      `namespace ${name} { export const value = 1; }`, `enum ${name} { value }`]) {
      assert.deepEqual(analyzeShallowCommands(declaration + ` ${name}("plain");`, "runtime.ts"), []);
    }
    assert.deepEqual(analyzeShallowCommands(`function local(${name}) { ${name}("plain"); }`, "runtime.ts"), []);
    assert.deepEqual(analyzeShallowCommands(`const local = function ${name}() { ${name}("plain"); };`, "runtime.ts"), []);
    assert.deepEqual(analyzeShallowCommands(`const local = class ${name} { method() { ${name}("plain"); } };`, "runtime.ts"), []);
  }
  assert.deepEqual(findingsFor('const eval = local; const args = ["status"]; eval("plain"); run("git", args);'), []);
});
test("with scope invalidates the complete invocation", () => {
  const prefix = 'const { execFileSync: run } = require("node:child_process");\n';
  const declarations = 'const args = ["status"]; const options = { shell: false }; const executable = "git";\n';
  for (const body of [
    'with ({ args: ["show", "HEAD:file"] }) { run("git", args); }',
    'with ({ options: { shell: true } }) { run("git", ["status"], options); }',
    'with ({ executable: "unknown" }) { run(executable, ["status"]); }',
    'with ({ run: other }) { run("git", ["status"]); }',
    'with (other) { function nested() { run("git", args); } }',
    'with (other) { new run("git", args); }',
    'with (other) { run`plain`; }',
    'with (other) { const run = local; run("plain"); }',
  ]) assert.ok(analyzeShallowCommands(prefix + declarations + body, "dynamic.js")
    .some(({ category, line }) => category === "invocation" && line === 3), body);
  assert.deepEqual(analyzeShallowCommands(prefix + declarations + 'run(executable, args, options);', "dynamic.js"), []);
  assert.ok(analyzeShallowCommands(prefix + 'const args = ["show", "HEAD:file"]; run("git", args);', "dynamic.js")
    .some(({ category }) => category === "git"));
});
test("with references cannot prove outer argv or options immutable", () => {
  for (const [declaration, use, category] of [
    ['const args = ["status"];', 'run("git", args)', "invocation"],
    ['const options = { shell: false };', 'run("git", ["status"], options)', "options"],
  ]) {
    const source = PRELUDE + declaration + `\nwith (other) { ${use}; }\n${use};`;
    assert.ok(analyzeShallowCommands(source, "dynamic.js").some((finding) =>
      finding.line === 4 && finding.category === category));
  }
});
test("Worker construction from static loaders is unproved", () => {
  const payload = JSON.stringify("require('child_process').execFileSync('git',['show','HEAD:file'])");
  for (const source of [
    `import { createRequire } from "node:module"; const require = createRequire(import.meta.url); new (require("node:worker_threads").Worker)(${payload}, { eval: true });`,
    `import { Worker } from "node:worker_threads"; new Worker(${payload}, { eval: true });`,
  ]) assert.ok(analyzeShallowCommands(source).some(({ category }) => category === "loader"));
});
test("static cluster imports cannot hide fork capability", () => {
  assert.ok(analyzeShallowCommands('import cluster from "node:cluster"; cluster.fork();')
    .some(({ category }) => category === "loader"));
});
test("getBuiltinModule cluster cannot hide fork capability", () => {
  assert.ok(analyzeShallowCommands('process.getBuiltinModule("node:cluster").fork();')
    .some(({ category }) => category === "loader"));
});
test("node process modules retain binding and loader capabilities", () => {
  for (const base of ['process.getBuiltinModule("node:process")', 'require("process")', 'p']) {
    const prefix = base === 'p' ? 'import p from "node:process";\n' : '';
    assert.ok(analyzeShallowCommands(prefix + base + '.binding("spawn_sync");')
      .some(({ category }) => category === "loader"));
    assert.ok(analyzeShallowCommands(prefix + base + '.getBuiltinModule("child_process").execSync("git log");')
      .some(({ category }) => category === "git"));
    assert.deepEqual(analyzeShallowCommands(prefix + base + '.getBuiltinModule("child_process").execSync("git status");'), []);
  }
});
test("only explicitly safe modules can produce harmless loader results", () => {
  for (const name of ["node:worker_threads", "worker_threads", "node:cluster", "cluster", "local-helper", "./helper.mjs", "node:unknown"]) {
    for (const source of [`import unused from "${name}";`, `import "${name}";`, `export * from "${name}";`,
      ...['require', 'load', 'process.getBuiltinModule', 'module.require', 'process.mainModule.require']
        .flatMap((loader) => [`${loader}("${name}");`, `new (${loader}("${name}").Worker)("plain");`])]) {
      const prefix = source.includes('load(') ? 'import { createRequire } from "node:module"; const load = createRequire(import.meta.url);' : '';
      assert.ok(analyzeShallowCommands(prefix + source).some(({ category }) => category === "loader"), source);
    }
  }
  for (const name of ["fs", "node:fs"]) {
    for (const source of [`import fs from "${name}"; fs.readFileSync("file");`, `import "${name}";`,
      ...['require', 'process.getBuiltinModule', 'module.require', 'process.mainModule.require']
        .map((loader) => `${loader}("${name}").readFileSync("file");`)]) {
      assert.deepEqual(analyzeShallowCommands(source), [], source);
    }
  }
  assert.deepEqual(analyzeShallowCommands('import type erased from "unknown";', "erased.ts"), []);
});

test("evaluation depth exhaustion cannot erase a callee capability", () => {
  const wrap = (count) => '(0, '.repeat(count) + 'run' + ')'.repeat(count);
  assert.deepEqual(findingsFor(`${wrap(64)}("git", ["status"]);`), []);
  assertRefused("git", `${wrap(64)}("git", ["show", "HEAD:file"]);`);
  for (const count of [65, 66, 80]) {
    const source = `${wrap(count)}("git", ["show", "HEAD:file"]);`;
    const findings = findingsFor(source);
    assert.ok(findings.some(({ category }) => category === "invocation"), `depth ${count}`);
    assert.deepEqual(findingsFor(source), findings);
  }
});

test("static inspector imports cannot hide Runtime.evaluate", () => {
  const source = `import inspector from "node:inspector"; const session = new inspector.Session(); session.connect(); session.post("Runtime.evaluate", { expression: "require('child_process').execFileSync('git',['show','HEAD:file'])" });`;
  assert.ok(analyzeShallowCommands(source).some(({ category }) => category === "loader"));
});

test("with references retain refusal when capabilities escape before invocation", () => {
  for (const source of [
    'let compile; with (other) { compile = Function; } compile("return 1")();',
    'let invoke; with (other) { invoke = run; } invoke("git", ["show", "HEAD:file"]);',
    'let compile; with (other) { compile = globalThis.Function; } compile("return 1")();',
  ]) {
    assert.ok(findingsFor(source).some(({ category }) =>
      ["binding", "invocation"].includes(category)), source);
  }
  assert.deepEqual(findingsFor('with (other) { const value = "plain"; 42; }'), []);
});
