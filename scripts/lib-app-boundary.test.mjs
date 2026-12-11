/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";
import parser from "@typescript-eslint/parser";
import { libAppBoundaryConfig } from "./lib-app-boundary.mjs";
import { isGuardSensorFile } from "./agent-quality-sensors-lib.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const ruleId = "domain-boundary/no-app-imports";
const overrideConfig = [{
  ...libAppBoundaryConfig,
  basePath: root,
  languageOptions: { parser, parserOptions: { project: false, projectService: false } },
}];
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig });
const eslintFromLib = new ESLint({ cwd: path.join(root, "src/lib"), overrideConfigFile: true, overrideConfig: [{ ...overrideConfig[0], files: ["**/*.{ts,tsx}"] }] });
function boundaryFixture(t) {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cos-boundary-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  return fixture;
}
async function violations(source, filePath = "src/lib/payments/ticket-invoice.ts", instance = eslint) {
  const [result] = await instance.lintText(source, { filePath: path.join(root, filePath) });
  assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
  return result.messages.filter(message => message.ruleId === ruleId);
}
test("all library source files obey the app boundary without exemptions", async () => {
  assert.ok(isGuardSensorFile("scripts/lib-app-boundary.mjs"), "boundary enforcement must be an executable mutation subject");
  const start = performance.now();
  const results = await eslint.lintFiles(["src/lib"]);
  assert.ok(results.some(result => result.filePath === path.join(root, 'src/lib/inventory/index.ts')), 'real inventory entry was linted');
  assert.equal((await violations('import "@/app/api/uploadthing/route";')).length, 1);
  assert.equal(results.reduce((count, result) => count + result.fatalErrorCount, 0), 0);
  assert.deepEqual(results.flatMap(result => result.messages.filter(message => message.ruleId === ruleId)), []);
  console.info(`boundary sweep: ${results.length} files, ${Math.round(performance.now() - start)}ms`);
});
function rejects(title, source) {
  test(title, async () => {
    const messages = await violations(source);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
  });
}
for (const source of [
  'import "@/app";',
  'import { value } from "@/app/example";',
  'import type { Value } from "@/app/example";',
  'import { value } from "../../app/example";',
  'import { value } from "../../../src/app/example";',
  'import { value } from "@/lib/../app/example";',
  'export { value } from "@/app/example";',
  'export * from "../../app/example";',
  'const value = import("@/app/example");',
  'const value = import(`../../app/example`);',
  "import(`./${'../../app/example'}`);",
  "import(`${'@'}/${'app'}/example`);",
  "require(flag + '@/app/example');",
  "require(prefix + '../../app/example');",
  "require('@/app/example' + flag);",
  "(0, require)('@/app/example');",
  "require.call(null, '@/app/example');",
  "require.apply(null, ['@/app/example']);",
  "require.bind(null)('@/app/example');",
  "require.bind(null, '@/app/example')();",
  "const load = require.bind(null); load('@/app/example');",
  'type Value = import("@/app/example").Value;',
  'const value = require("../../app/example");',
  'import value = require("@/app/example");',
]) {
  rejects(`rejects boundary mutation: ${source}`, source);
}
const importForms = value => [
  ...['import { value } from', 'import type { Value } from', 'export * from'].map(prefix => `${prefix} "${value}";`),
  ...['const value = import', 'const value = require', 'import value = require'].map(prefix => `${prefix}("${value}");`),
];
for (const alias of ["@//app/example", "@///app/example"]) {
  for (const source of importForms(alias)) {
    rejects(`rejects leading-slash alias mutation: ${source}`, source);
  }
}
for (const source of [`import "${path.join(root, "src/app")}";`, ...importForms(path.join(root, "src/app/example"))]) {
  rejects(`rejects rooted app-path mutation: ${source}`, source);
}
test("uses the repository root when ESLint runs from src/lib", async () => {
  const messages = await violations(
    'import { value } from "../../app/example";',
    "src/lib/payments/ticket-invoice.ts",
    eslintFromLib,
  );
  assert.equal(messages.length, 1);
  assert.equal(messages[0].severity, 2);
});
test("nearby library imports and app-prefix lookalikes stay allowed", async () => {
  assert.deepEqual(await violations([
    'import { value } from "@/lib/inventory";',
    'export * from "../inventory";',
    'const other = import("../../lib/inventory");',
    'import type { Value } from "@/application/types";',
    '// import { value } from "@/app/example";',
  ].join("\n")), []);
});
test("the rule is scoped to lib, including existing override paths", async () => {
  const source = 'import { value } from "@/app/example";';
  assert.deepEqual(await violations(source, "src/components/example.tsx"), []);
  assert.equal((await violations(source, "src/lib/event-permission.ts")).length, 1);
});
for (const source of [
  'const value = import(`@/app/${name}`);',
  'const value = import(`../../app/${name}`);',
  "const value = require('@/app/' + name);",
  "const value = require.resolve('@/app/example');",
  "const value = createRequire(import.meta.url)('@/app/example');",
]) {
  rejects(`rejects non-literal/loader mutation: ${source}`, source);
}
test("non-app dynamic imports remain allowed", async () => {
  assert.deepEqual(await violations("import(`@/lib/${name}`); require('./' + name); import(name);"), []);
});
for (const expression of [
  '"@/app/example" as string', '"@/app/example" as const',
  '"@/app/example" satisfies string', '"@/app/example"!',
  '<string>"@/app/example"', '(("@/app/example" as const) satisfies string)!',
  '("@/app/" as string) + name', '(`@/app/${name}` satisfies string)!',
]) {
  for (const loader of ['import', 'require', 'require.resolve']) {
    rejects(`rejects wrapped specifier mutation: ${loader}(${expression})`, `${loader}(${expression});`);
  }
}
const boundLoaders = [
  'declare const require: (id: string) => unknown; (require)("@/app/example");',
  'declare function require(id: string): unknown; require("@/app/example");',
  'import type { require } from "unrelated"; (require)("@/app/example");',
  'declare function createRequire(url: string): (id: string) => unknown; const req = createRequire(import.meta.url); req("@/app/example");',
  'type require = unknown; require("@/app/example");',
  '(require)("@/app/example");',
  '(require).resolve("@/app/example");',
  '((require).resolve)("@/app/example");',
  'const req = createRequire(import.meta.url); req("@/app/example");',
  'import { createRequire } from "node:module"; const req = createRequire(import.meta.url); req("@/app/example");',
  'import { createRequire as make } from "module"; const req = (make)(import.meta.url); (req).resolve("@/app/example");',
  'import * as mod from "node:module"; const req = mod.createRequire(import.meta.url); (req)("@/app/example");',
  'import mod from "module"; const req = mod.createRequire(import.meta.url); req("@/app/example");',
  'const { createRequire: make } = require("node:module"); const req = make(import.meta.url); req("@/app/example");',
  'require("node:module").createRequire(import.meta.url)("@/app/example");',
  'import { createRequire } from "module"; const req = createRequire(import.meta.url); { const req = unrelated; req("@/app/allowed"); } req("@/app/example");',
  'import { createRequire } from "module"; { const req = createRequire(import.meta.url); function nested() { req("@/app/example"); } }',
  'import { createRequire } from "module"; function run() { var req = createRequire(import.meta.url); req("@/app/example"); }',
];
for (const source of boundLoaders) {
  rejects(`rejects bound loader mutation: ${source}`, source);
}
test("wrapped and bound loaders are rejected in transitive dependencies", async (t) => {
  const fixture = boundaryFixture(t);
    for (const source of [...boundLoaders, 'import(("@/app/example" as const)!);']) {
      writeFileSync(path.join(fixture, "component.ts"), source);
      assert.equal((await violations(`import "${fixture}/component";`)).length, 1, source);
    }
});
for (const source of [
  'import(name as string); require(name!); import("@/lib/missing" as const); require("@/application/example" satisfies string);',
  "function run(require) { (0, require)('@/app/example'); require.call(null, '@/app/example'); require.apply(null, ['@/app/example']); require.bind(null)('@/app/example'); }",
  'function run(require) { (require)("@/app/example"); (require).resolve("@/app/example"); }',
  '(require)("@/app/example"); function require() {}',
  '{ (require)("@/app/example"); const require = unrelated; }',
  'function run() { (require)("@/app/example"); if (flag) { var require = unrelated; } }',
  'try {} catch (require) { require("@/app/example"); }',
  'for (const require of functions) { require("@/app/example"); }',
  'const run = function require() { require("@/app/example"); };',
  'function run(createRequire) { const req = createRequire(import.meta.url); req("@/app/example"); }',
  'function createRequire() { return unrelated; } createRequire(import.meta.url)("@/app/example");',
  'import { createRequire } from "unrelated"; const req = createRequire(import.meta.url); req("@/app/example");',
  'const obj = { createRequire: unrelated }; obj.createRequire(import.meta.url)("@/app/example");',
  'import * as mod from "module"; function run(mod) { mod.createRequire(import.meta.url)("@/app/example"); }',
  'import { createRequire } from "module"; const req = createRequire(import.meta.url); function run(req) { req("@/app/example"); }',
  'import { createRequire } from "module"; { const req = createRequire(import.meta.url); } const req = unrelated; req("@/app/example");',
  'const req = createRequire(import.meta.url); req("@/lib/missing"); req(name); req("@/application/example");',
]) {
  test(`allows shadowed or unrelated loader control: ${source}`, async () => {
    assert.deepEqual(await violations(source), []);
  });
}
test("symlinked worktrees and var/private-var paths agree with aliases", async (t) => {
  const fixture = boundaryFixture(t);
    mkdirSync(path.join(fixture, "private/var"), { recursive: true });
    symlinkSync(path.join(fixture, "private/var"), path.join(fixture, "var"));
    symlinkSync(root, path.join(fixture, "private/var/worktree"));
    const linkedLint = new ESLint({ cwd: fixture, overrideConfigFile: true, overrideConfig: [{ ...overrideConfig[0], basePath: fixture, files: ["**/*.ts"] }] });
    for (const prefix of ["var/worktree", "private/var/worktree"]) {
      for (const source of ['import "../../app/example";', 'import "@/app/example";']) {
        assert.equal((await violations(source, path.relative(root, path.join(fixture, prefix, "src/lib/payments/example.ts")), linkedLint)).length, 1);
      }
    }
});
test("rejects a lib to component to app mutation", async (t) => {
  const fixture = boundaryFixture(t);
    writeFileSync(path.join(fixture, "component.ts"), 'export type { OurFileRouter } from "@/app/api/uploadthing/route";');
    assert.equal((await violations(`import "${fixture}/component";`)).length, 1);
    assert.deepEqual(await violations('import "@/lib/uploadthing";'), []);
});
test("transitive resolution follows TypeScript extension substitution and file symlinks", async (t) => {
  const fixture = boundaryFixture(t);
    writeFileSync(path.join(fixture, "component.ts"), 'export * from "@/app/api/uploadthing/route";');
    symlinkSync(path.join(root, 'src/app/api/uploadthing/route.ts'), path.join(fixture, 'linked.ts'));
    for (const file of ['component.js', 'linked']) {
      assert.equal((await violations(`import "${fixture}/${file}";`)).length, 1);
    }
});
test("refreshes component edges between lint calls and follows dynamic file symlinks", async (t) => {
  const fixture = boundaryFixture(t);
    const component = path.join(fixture, 'component.ts');
    writeFileSync(component, 'export const value = 1;');
    assert.deepEqual(await violations(`import "${component}";`), []);
    writeFileSync(component, 'export type { OurFileRouter } from "@/app/api/uploadthing/route";');
    assert.equal((await violations(`import "${component}";`)).length, 1);
    mkdirSync(path.join(fixture, 'dynamic'));
    symlinkSync(path.join(root, 'src/app/api/uploadthing/route.ts'), path.join(fixture, 'dynamic/linked.ts'));
    assert.equal((await violations('import(`' + fixture + '/dynamic/${name}`);')).length, 1);
});
for (const source of ['import(`@/ap${rest}`);', 'require("../../ap" + rest);']) {
  rejects(`rejects mid-segment prefix mutation: ${source}`, source);
}
test('diagnostics retain direct, multi-hop and cyclic dependency trails', async (t) => {
  const fixture = boundaryFixture(t);
    writeFileSync(path.join(fixture, 'a.ts'), 'import "./b";');
    writeFileSync(path.join(fixture, 'b.ts'), 'import "./a"; import "@/app/example";');
    for (const [source, chain] of [
      ['import "@/app/example";', 'src/lib/payments/ticket-invoice.ts -> src/app/example'],
      [`import "${fixture}/a";`, 'src/lib/payments/ticket-invoice.ts -> <external>/a.ts -> <external>/b.ts -> src/app/example'],
    ]) {
      const [message] = await violations(source);
      assert.ok(message.message.includes(chain), message.message);
      assert.ok(!message.message.includes(root) && !message.message.includes(fixture));
    }
});
test('external fixtures and root symlink are invisible to repository discovery and cleanup is cycle-safe', () => {
  mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const sentinel = mkdtempSync(path.join(root, 'tmp/boundary-sentinel-'));
  const fixture = mkdtempSync(path.join(tmpdir(), 'cos-boundary-'));
  const bin = path.join(fixture, 'bin'); mkdirSync(bin);
  symlinkSync(process.env.PATH.split(path.delimiter).map(dir => path.join(dir, 'git')).find(existsSync), path.join(bin, 'git'));
  const env = { ...process.env, PATH: bin };
  symlinkSync(root, path.join(fixture, 'checkout'));
  symlinkSync(fixture, path.join(fixture, 'cycle'));
  writeFileSync(path.join(fixture, 'forbidden.ts'), 'import "@/app/example";');
  try {
    assert.throws(() => execFileSync('rg', ['--version'], { env }), { code: 'ENOENT' });
    execFileSync(process.execPath, ['--test', '--test-name-pattern=^uses the repository root', 'scripts/lib-app-boundary.test.mjs'], { cwd: root, env });
    assert.ok(existsSync(sentinel), 'import-time cleanup must preserve unrelated boundary directories');
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, env, encoding: 'utf8' });
    assert.ok(files.split('\n').includes('src/lib/inventory/index.ts'));
    assert.ok(!files.includes(path.basename(fixture)));
    const discovered = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: path.join(fixture, 'checkout'), env, encoding: 'utf8' });
    assert.equal(discovered, files);
  } finally { rmSync(fixture, { recursive: true, force: true }); rmSync(sentinel, { recursive: true, force: true }); }
  assert.ok(!existsSync(fixture));
  assert.ok(existsSync(path.join(root, 'package.json')));
});
test('I/O races fail closed without crashing the lint run', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cos-boundary-'));
  const original = fs.readdirSync;
  try {
    fs.readdirSync = (file, ...args) => {
      if (String(file).startsWith(fixture)) throw Object.assign(new Error('disappeared'), { code: 'ENOENT' });
      return original(file, ...args);
    };
    syncBuiltinESMExports();
    const messages = await violations(`import(\`${fixture}/\${name}\`);`);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].messageId, 'unreadable');
    assert.match(messages[0].message, /ENOENT.*<external>/);
    assert.ok(!messages[0].message.includes(fixture));
  } finally {
    fs.readdirSync = original; syncBuiltinESMExports();
    rmSync(fixture, { recursive: true, force: true });
  }
});
