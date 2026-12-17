/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { analyzeSource, LIMITS } from "./shallow-test-history-guard.mjs";

const prelude = 'import { spawnSync } from "node:child_process";\n';
const call = (command = '"git"', argv = '["ls-files", "--cached"]') =>
  `${prelude}spawnSync(${command}, ${argv});`;
const accepts = (source, analyze = analyzeSource) =>
  assert.deepEqual(analyze(source), { ok: true, code: "OK" });
const refuses = (source, code, analyze = analyzeSource) => {
  const result = analyze(source);
  assert.equal(result.ok, false);
  if (code) assert.equal(result.code, code);
  assert.deepEqual(Object.keys(result), ["ok", "code"]);
  assert.match(result.code, /^[A-Z_]{2,32}$/);
};

test("exact literal API, module, executable and argv controls", () => {
  for (const api of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    for (const moduleName of ["child_process", "node:child_process"]) {
      for (const [exe, args] of [
        ["git", ["--version"]], ["node", ["--version"]],
        ["git", ["ls-files", "--cached"]],
        ["git", ["ls-files", "--others", "--exclude-standard"]],
      ]) accepts(`import { ${api} } from "${moduleName}"; ${api}(${JSON.stringify(exe)}, ${JSON.stringify(args)});`);
    }
  }
});

test("named imports preserve single and multiple specifiers across trivia", () => {
  for (const names of ['spawnSync', 'spawnSync,spawn', 'spawnSync, spawn, execFile, execFileSync', '/* first */ spawnSync /* between */, // separator\n spawn']) {
    for (const moduleName of ['child_process', 'node:child_process']) {
      accepts(`import {${names}} from "${moduleName}"; spawnSync("git", ["--version"]);`);
    }
  }
  accepts('import {spawnSync} from "child_process"; import {spawn} from "node:child_process"; spawn("node", ["--version"]);');
});
for (const [index, names] of [
  ',spawnSync', ',spawnSync,spawn', '/* first */ , /* name */ spawnSync',
  ',,spawnSync', 'spawnSync,,spawn', 'spawnSync, /* gap */ ,spawn',
  'spawnSync,', 'spawnSync,,', 'spawnSync,spawn,', 'spawnSync,spawn,,',
  '', ',', ',,', 'spawnSync spawn', 'spawnSync,spawn execFile',
  '"spawnSync"', 'spawnSync "," spawn', 'spawnSync, "spawn"',
  'spawnSync,spawnSync', 'spawnSync,spawn as run',
].entries()) {
  test(`named imports refuse malformed or unsupported specifiers / ${index + 1}`, () => {
    refuses(`import {${names}} from "node:child_process"; spawnSync("git", ["--version"]);`);
  });
}
const families = {
  executable: [
    '"unknown"',
    '"Git"',
    '"git.exe"',
    '"git.cmd"',
    '"/usr/bin/git"',
    '"./git"',
    '"C:\\\\bin\\\\git.exe"',
    '"node.exe"',
    '"env"',
    '"bash"',
    '"cmd.exe"',
    '"powershell"',
    '"git --version"',
    '" git"'
  ],
  argv: [
    '[]',
    '["show", "HEAD"]',
    '["log"]',
    '["cat-file", "-p", "HEAD"]',
    '["fetch"]',
    '["config", "--list"]',
    '["submodule", "status"]',
    '["hook", "run", "pre-commit"]',
    '["diff"]',
    '["status"]',
    '["ls-files", "--cached", "--stage"]',
    '["--version", "-c", "alias.x=show"]',
    '["-c", "alias.x=show", "--version"]',
    '["ls-files", "-c"]',
    '["--config-env=x=y", "--version"]',
    '["--git-dir=other", "--version"]',
    '["--", "--version"]',
    '["--version; echo data"]',
    '["--version", "|", "cat"]',
    '["--version\\n"]',
    '["\\\"--version\\\""]',
    '["$(id)"]',
    '["`id`"]'
  ],
  values: [
    'spawnSync(`git`, ["--version"]);',
    'spawnSync("g" + "it", ["--version"]);',
    'spawnSync("git", [`--version`]);',
    'spawnSync("git", ["--" + "version"]);',
    'spawnSync("git", args);',
    'spawnSync(exe, ["--version"]);',
    'spawnSync("git", [...args]);',
    'spawnSync(...args);',
    'spawnSync("git", ["--version"], {shell:true});'
  ],
  indirect: [
    '(spawnSync)("git", ["--version"]);',
    '(0, spawnSync)("git", ["--version"]);',
    'spawnSync.call(null, "git", ["--version"]);',
    'spawnSync.apply(null, args);',
    'spawnSync.bind(null)("git", ["--version"]);',
    'Reflect.apply(spawnSync, null, args);',
    'const alias = spawnSync;',
    'const {call: alias} = spawnSync;',
    'const holder = {spawnSync};',
    'export {spawnSync};',
    'spawnSync?.("git", ["--version"]);'
  ],
  nesting: [
    'function run(){spawnSync("git", ["--version"]);}',
    'const run = () => spawnSync("git", ["--version"]);',
    'wrapper(spawnSync("git", ["--version"]));',
    'const result = spawnSync("git", ["--version"]);',
    '{spawnSync("git", ["--version"]);}',
    'if (true) spawnSync("git", ["--version"]);'
  ],
  capability: [
    'obj.constructor;',
    'obj["constructor"];',
    '({}).constructor;',
    'const {constructor: make} = obj;',
    'Function("return 1");',
    'const make = Function;',
    'eval("data");',
    '(0,eval)("data");',
    'const run = eval;',
    'globalThis["eval"]("data");',
    'require("vm");',
    'import("node:vm");',
    'require("child_process").spawnSync("git", ["--version"]);',
    'module.require("child_process");',
    'process.mainModule;',
    'process.getBuiltinModule("child_process");',
    'const {env} = process;',
    'const alias = process;',
    'const alias = module;',
    'const {exports} = module;',
    'import.meta.resolve("node:vm");'
  ],
  imports: [
    'import * as cp from "node:child_process";',
    'import cp from "child_process";',
    'import {spawnSync as run} from "child_process";',
    'import {exec} from "child_process";',
    'import {spawnSync} from "node:vm";',
    'import {createRequire} from "node:module";',
    'import type {spawnSync} from "child_process"; spawnSync("git", ["--version"]);',
    'import {type spawnSync} from "child_process";',
    'import cp = require("child_process");',
    'export * from "child_process";'
  ],
};
for (const [family, fixtures] of Object.entries(families)) {
  fixtures.forEach((fixture, index) => {
    test(`refused family: ${family} / ${index + 1}`, () => refuses(family === "executable" ? call(fixture) : family === "argv" ? call('"git"', fixture) : family === "imports" ? fixture : prelude + fixture));
  });
}

test("benign process reads are only direct top-level const initializers", () => {
  for (const member of ["platform", "arch", "version"]) {
    accepts(`const value = process.${member};`);
    for (const source of [`process.${member};`, `let value = process.${member};`, `const value = {p: process.${member}};`, `const value = process["${member}"];`, `const process = {}; const value = process.${member};`, `process.${member} = "x";`, `const value = process.${member}.constructor;`]) refuses(source);
  }
  refuses("const value = process.env;");
});

test("CommonJS exports only permits a standalone top-level assignment", () => {
  accepts('module.exports = {answer: 42};');
  for (const source of ['const x = module.exports;', 'module["exports"] = {};', 'module.exports.x = 1;', 'module.exports += 1;', 'const x = (module.exports = {});', 'const module = {}; module.exports = {};', 'module.exports = spawnSync;', 'module.exports = process;', 'module.exports = require("vm");']) refuses(prelude + source);
});

test("type query exceptions cannot grant runtime bindings or qualified access", () => {
  accepts('type ProcessType = typeof process;');
  accepts(prelude + 'type SpawnType = typeof spawnSync;');
  for (const source of ['const x = typeof process;', 'type T = typeof process.mainModule;', 'type T = typeof process["mainModule"];', 'type T = {p: typeof process};', 'type T = typeof eval;', 'const process = {};', 'function f(process) {}', 'const spawnSync = value;', 'function f(spawnSync) {}', 'type spawnSync = string;']) refuses(prelude + source);
});

test("ordinary inert source controls and stable private diagnostics", () => {
  for (const source of ['', '// spawnSync("git", ["show"]);', 'const answer = 42;', 'const text = "eval constructor git show payload";', 'const values = [1, "two", true, null];', 'export const data = {answer: 42};', 'type Label = string;']) accepts(source);
  refuses('unknown("private subject payload");', "CALL");
  assert.deepEqual(analyzeSource('unknown("first subject");'), analyzeSource('unknown("second subject");'));
  refuses('const broken = ;', "PARSE");
  refuses(null, "SOURCE_LIMIT");
});

test("comment terminators never hide executable source; quoted punctuation stays data", () => {
  for (const end of ["\n", "\r", "\u2028", "\u2029"]) {
    refuses('// inert' + end + 'eval("data");');
    accepts('// inert' + end + 'const x = 1;');
  }
  for (const value of ["process", ";", "]", "}", "import", "module", "type"]) {
    accepts(`const value = "${value}";`);
    accepts(`const value = ["${value}"];`);
    refuses(prelude + `spawnSync("git", ["${value}"]);`);
  }
  refuses('/* unterminated', "PARSE");
  refuses('const x = "unterminated', "PARSE");
  refuses('const x = [1);', "PARSE");
});

test('recognized declarations cannot hide invalid or duplicate runtime bindings', () => {
  for (const source of ['const await=1;', 'const return=1;', 'const arguments=1;', 'const x=01;', 'const x=1; const x=2;']) refuses(source);
  accepts('const a=0; const b=123; const value={a:[1,2,], b:true};');
});

const tokenBoundary = Array.from({length: 585}, (_, index) => `const p${index}=process.arch;`).join("") + ";";
const nodeBoundary = 'const x = [' + Array(LIMITS.nodes - 2).fill('1').join(',') + '];';
const workBoundary = ' '.repeat(64400) + ';'.repeat(1024);
test("fixed source, token, string, nesting, syntax-node, argv and work boundaries", () => {
  accepts(" ".repeat(LIMITS.source));
  refuses(" ".repeat(LIMITS.source + 1), "SOURCE_LIMIT");
  accepts(`const x = "${"a".repeat(LIMITS.string)}";`);
  refuses(`const x = "${"a".repeat(LIMITS.string + 1)}";`, "STRING_LIMIT");
  refuses(";".repeat(LIMITS.tokens + 1), "TOKEN_LIMIT");
  accepts(tokenBoundary);
  refuses(tokenBoundary + ';', "TOKEN_LIMIT");
  refuses("[".repeat(LIMITS.depth + 1) + "]".repeat(LIMITS.depth + 1), "DEPTH_LIMIT");
  refuses(call('"git"', JSON.stringify(Array(LIMITS.argv + 1).fill("x"))), "ARGV_LIMIT");
  accepts('const x = ' + '['.repeat(LIMITS.depth) + '1' + ']'.repeat(LIMITS.depth) + ';');
  refuses('const x = [' + Array(LIMITS.nodes).fill('1').join(',') + '];', "NODE_LIMIT");
  accepts(nodeBoundary);
  refuses(nodeBoundary.replace('1]', '1,1]'), "NODE_LIMIT");
  accepts(workBoundary);
  refuses(workBoundary + ' ', "WORK_LIMIT");
});

// Only trusted analyzer implementation is loaded as code. All adversarial
// subjects above/below are arguments to analyzeSource and are never executed.
// Mutation replacements target exact implementation seams, not fixture text.
const implementation = readFileSync(new URL('./shallow-test-history-guard.mjs', import.meta.url), 'utf8');
async function mutated(before, after) {
  assert.equal(implementation.split(before).length, 2, "mutation seam must be unique");
  const modified = implementation.replace(before, after);
  const analyzerModule = await import('data:text/javascript;base64,' + Buffer.from(modified).toString('base64'));
  return analyzerModule.analyzeSource;
}
const wideningMutations = [
  ['import leading separator', 'expect("import"); expect("{");', 'expect("import"); expect("{"); if (peek(",")) expect(",");', 'import {,spawnSync} from "node:child_process"; spawnSync("git", ["--version"]);'],
  ['import missing separator', 'if (!peek(",")) break;', 'if (peek("}")) break; if (!peek(",")) continue;', 'import {spawnSync spawn} from "node:child_process"; spawnSync("git", ["--version"]);'],
  ['import repeated separator', 'expect(",");\n        } while (true);', 'do { expect(","); } while (peek(","));\n        } while (true);', 'import {spawnSync,,spawn} from "node:child_process"; spawnSync("git", ["--version"]);'],
  ['process member', '["platform", "arch", "version"]', '["platform", "arch", "version", "env"]', 'const x=process.env;'],
  ['process declaration', 'declaration.value !== "const"', 'false', 'let x=process.arch;'],
  ['process export', 'exported || declaration.value', 'false || declaration.value', 'export const x=process.arch;'],
  ['CommonJS property', 'expect("exports")', 'expect("constructor")', 'module.constructor={};'],
  ['CommonJS operator', 'expect("exports"); expect("=");', 'expect("exports");', 'module.exports {};'],
  ['type query capability', 'name.value === "process"', 'name.value === "eval"', 'type T=typeof eval;'],
  ['type query runtime shadow', 'RESERVED.has(token.value)', 'false', 'const process={}; const x=process.arch;'],
  ['type-only import', 'expect("import"); expect("{");', 'expect("import"); expect("type"); expect("{");', 'import type {spawnSync} from "child_process"; spawnSync("git", ["--version"]);'],
  ['alias import', 'imported.add(api.value);', 'imported.add(api.value); if (peek("as")) { expect("as"); imported.add(take().value); }', 'import {spawnSync as run} from "child_process"; run("git", ["--version"]);'],
  ['dynamic loader module', '["child_process", "node:child_process"].includes(specifier.value)', 'true', 'import {spawnSync} from "loader"; spawnSync("git", ["--version"]);'],
  ['unsupported API', 'new Set(["spawn",', 'new Set(["exec", "spawn",', 'import {exec} from "child_process"; exec("git", ["--version"]);'],
  ['literal executable', 'executable.kind !== "string"', 'false', call('git')],
  ['ordinary constructor', 'RESERVED.has(key.value)', 'false', 'const x={constructor: 1};'],
  ['computed process member', 'expect("process"); expect("."); const member = take();', 'expect("process"); expect("["); const member = take(); expect("]");', 'const x=process[arch];'],
  ['line comment boundary', '!["\\n", "\\r", "\\u2028", "\\u2029"].includes(source[i])', 'source[i] !== "\\n"', '// inert\reval("data");'],
  ['command allowlist', '!COMMANDS.some', 'false && !COMMANDS.some', call('"unknown"')],
];
// A removed literal-value check lets unproved capabilities become values.
for (const value of ['process', 'module', 'spawnSync', 'Function', 'eval', 'vm', 'Reflect']) {
  wideningMutations.push([`capability value ${value}`, 'if (token.kind !== "punct" || !["[", "{"].includes(token.value)) refuse("SYNTAX");', 'if (token.kind !== "punct" || !["[", "{"].includes(token.value)) continue;', prelude + `const alias={p:${value}};`]);
}
for (const [name, before, after, source] of wideningMutations) {
  test(`semantic mutation: ${name}`, async () => {
    refuses(source);
    const analyze = await mutated(before, after);
    // The unchanged refusal assertion must be killed by this one mutation.
    assert.throws(() => refuses(source, undefined, analyze), assert.AssertionError);
    accepts(source, analyze);
  });
}

for (const [name, source] of [
  ['source', ' '.repeat(LIMITS.source + 1)],
  ['tokens', tokenBoundary + ';'],
  ['nodes', nodeBoundary.replace('1]', '1,1]')],
  ['depth', 'const x=' + '['.repeat(LIMITS.depth + 1) + '1' + ']'.repeat(LIMITS.depth + 1) + ';'],
  ['string', `const x="${'a'.repeat(LIMITS.string + 1)}";`],
  ['work', workBoundary + ' '],
]) {
  test(`semantic resource mutation: ${name}`, async () => {
    refuses(source);
    const analyze = await mutated(`${name}: ${LIMITS[name]}`, `${name}: ${LIMITS[name] + 1}`);
    assert.throws(() => refuses(source, undefined, analyze), assert.AssertionError);
    accepts(source, analyze);
  });
}
test('semantic resource mutation: argv boundary', async () => {
  const source = call('"git"', '["ls-files", "--others", "--exclude-standard"]');
  accepts(source);
  const analyze = await mutated('args.length >= LIMITS.argv', 'args.length >= LIMITS.argv - 1');
  assert.throws(() => accepts(source, analyze), assert.AssertionError);
  refuses(source, 'ARGV_LIMIT', analyze);
});

// Each command-family row is independently forbidden even if all other rows
// remain unchanged. Extending the production table must kill its own assertion.
for (const [index, row] of [
  ['unknown', ['unknown', '--version']], ['windows', ['git.exe', '--version']],
  ['path', ['/usr/bin/git', '--version']], ['shell', ['bash', '-c', 'echo inert']],
  ['shell boundary', ['git', '--version; echo inert']], ['quote boundary', ['git', "'--version'"]],
  ['history', ['git', 'log']], ['objects', ['git', 'cat-file', '-p', 'HEAD']],
  ['network', ['git', 'fetch']], ['config', ['git', 'config', '--list']],
  ['submodule', ['git', 'submodule', 'status']], ['hook', ['git', 'hook', 'run', 'pre-commit']],
  ['option prefix', ['git', '-c', 'alias.x=show', '--version']],
  ['option suffix', ['git', '--version', '-c', 'alias.x=show']],
  ['option abbreviation', ['git', 'ls-files', '-c']],
]) {
  test(`semantic allowlist mutation: ${index}`, async () => {
    const source = call(JSON.stringify(row[0]), JSON.stringify(row.slice(1)));
    refuses(source);
    const analyze = await mutated('const COMMANDS = [', `const COMMANDS = [${JSON.stringify(row)},`);
    assert.throws(() => refuses(source, undefined, analyze), assert.AssertionError);
    accepts(source, analyze);
  });
}

test('classification is repeatable and no proof or exhausted budget leaks between inputs', () => {
  for (let i = 0; i < 20; i++) {
    accepts(call());
    refuses('spawnSync("git", ["--version"]);');
    refuses(' '.repeat(LIMITS.source + 1), 'SOURCE_LIMIT');
    accepts(call());
  }
  assert.equal(Object.isFrozen(LIMITS), true);
  assert.throws(() => { LIMITS.work = Infinity; }, TypeError);
});
