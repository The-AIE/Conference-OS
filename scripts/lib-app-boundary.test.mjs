/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";
import parser from "@typescript-eslint/parser";
import { libAppBoundaryConfig } from "./lib-app-boundary.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
mkdirSync(path.join(root, "tmp"), { recursive: true });
const ruleId = "domain-boundary/no-app-imports";
const overrideConfig = [{
  ...libAppBoundaryConfig,
  basePath: root,
  languageOptions: { parser, parserOptions: { project: false, projectService: false } },
}];
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig });
const eslintFromLib = new ESLint({ cwd: path.join(root, "src/lib"), overrideConfigFile: true, overrideConfig: [{ ...overrideConfig[0], files: ["**/*.{ts,tsx}"] }] });

async function violations(
  source,
  filePath = "src/lib/payments/ticket-invoice.ts",
  instance = eslint,
) {
  const [result] = await instance.lintText(source, {
    filePath: path.join(root, filePath),
  });
  assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
  return result.messages.filter(message => message.ruleId === ruleId);
}

test("all library source files obey the app boundary without exemptions", async () => {
  const start = performance.now();
  const results = await eslint.lintFiles(["src/lib"]);
  assert.ok(results.length > 800, "real library tree was linted");
  assert.equal(results.reduce((count, result) => count + result.fatalErrorCount, 0), 0);
  assert.deepEqual(results.flatMap(result => result.messages.filter(message => message.ruleId === ruleId)), []);
  assert.ok(performance.now() - start < 30_000, "boundary-only sweep must finish within 30 seconds");
});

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
  'type Value = import("@/app/example").Value;',
  'const value = require("../../app/example");',
  'import value = require("@/app/example");',
]) {
  test(`rejects boundary mutation: ${source}`, async () => {
    const messages = await violations(source);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
  });
}

for (const alias of ["@//app/example", "@///app/example"]) {
  for (const source of [
    `import { value } from "${alias}";`,
    `import type { Value } from "${alias}";`,
    `export * from "${alias}";`,
    `const value = import("${alias}");`,
    `const value = require("${alias}");`,
    `import value = require("${alias}");`,
  ]) {
    test(`rejects leading-slash alias mutation: ${source}`, async () => {
      const messages = await violations(source);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].severity, 2);
    });
  }
}

const rootedAppPath = path.join(root, "src/app/example");
for (const source of [
  `import "${path.join(root, "src/app")}";`,
  `import { value } from "${rootedAppPath}";`,
  `import type { Value } from "${rootedAppPath}";`,
  `export * from "${rootedAppPath}";`,
  `const value = import("${rootedAppPath}");`,
  `const value = require("${rootedAppPath}");`,
  `import value = require("${rootedAppPath}");`,
]) {
  test(`rejects rooted app-path mutation: ${source}`, async () => {
    const messages = await violations(source);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
  });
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
  test(`rejects non-literal/loader mutation: ${source}`, async () => {
    assert.equal((await violations(source)).length, 1);
  });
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
    test(`rejects wrapped specifier mutation: ${loader}(${expression})`, async () => {
      assert.equal((await violations(`${loader}(${expression});`)).length, 1);
    });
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
  test(`rejects bound loader mutation: ${source}`, async () => {
    assert.equal((await violations(source)).length, 1);
  });
}

test("wrapped and bound loaders are rejected in transitive dependencies", async () => {
  const fixture = mkdtempSync(path.join(root, "tmp/boundary-"));
  try {
    for (const source of [...boundLoaders, 'import(("@/app/example" as const)!);']) {
      writeFileSync(path.join(fixture, "component.ts"), source);
      assert.equal((await violations(`import "${fixture}/component";`)).length, 1, source);
    }
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

for (const source of [
  'import(name as string); require(name!); import("@/lib/missing" as const); require("@/application/example" satisfies string);',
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

test("symlinked worktrees and var/private-var paths agree with aliases", async () => {
  const fixture = mkdtempSync(path.join(root, "tmp/boundary-"));
  try {
    mkdirSync(path.join(fixture, "private/var"), { recursive: true });
    symlinkSync(path.join(fixture, "private/var"), path.join(fixture, "var"));
    symlinkSync(root, path.join(fixture, "private/var/worktree"));
    const linkedLint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [{ ...overrideConfig[0], files: ["**/*.ts"] }] });
    for (const prefix of ["var/worktree", "private/var/worktree"]) {
      for (const source of ['import "../../app/example";', 'import "@/app/example";']) {
        assert.equal((await violations(source, path.relative(root, path.join(fixture, prefix, "src/lib/payments/example.ts")), linkedLint)).length, 1);
      }
    }
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

test("rejects a lib to component to app mutation", async () => {
  const fixture = mkdtempSync(path.join(root, "tmp/boundary-"));
  try {
    writeFileSync(path.join(fixture, "component.ts"), 'export type { OurFileRouter } from "@/app/api/uploadthing/core";');
    assert.equal((await violations(`import "${fixture}/component";`)).length, 1);
    assert.equal((await violations('import "@/components/uploadthing";')).length, 1);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

test("transitive resolution follows TypeScript extension substitution and file symlinks", async () => {
  const fixture = mkdtempSync(path.join(root, "tmp/boundary-"));
  try {
    writeFileSync(path.join(fixture, "component.ts"), 'export * from "@/app/api/uploadthing/core";');
    symlinkSync(path.join(root, 'src/app/api/uploadthing/core.ts'), path.join(fixture, 'linked.ts'));
    for (const file of ['component.js', 'linked']) {
      assert.equal((await violations(`import "${fixture}/${file}";`)).length, 1);
    }
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

test("refreshes component edges between lint calls and follows dynamic file symlinks", async () => {
  const fixture = mkdtempSync(path.join(root, "tmp/boundary-"));
  try {
    const component = path.join(fixture, 'component.ts');
    writeFileSync(component, 'export const value = 1;');
    assert.deepEqual(await violations(`import "${component}";`), []);
    writeFileSync(component, 'export type { OurFileRouter } from "@/app/api/uploadthing/core";');
    assert.equal((await violations(`import "${component}";`)).length, 1);
    mkdirSync(path.join(fixture, 'dynamic'));
    symlinkSync(path.join(root, 'src/app/api/uploadthing/core.ts'), path.join(fixture, 'dynamic/linked.ts'));
    assert.equal((await violations('import(`' + fixture + '/dynamic/${name}`);')).length, 1);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});
