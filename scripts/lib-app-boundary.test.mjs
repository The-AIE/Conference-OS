/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";

const root = fileURLToPath(new URL("../", import.meta.url));
const ruleId = "domain-boundary/no-app-imports";
const overrideConfig = [{
  files: ["**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}"],
  languageOptions: { parserOptions: { project: false, projectService: false } },
  rules: {
    "@typescript-eslint/await-thenable": "off",
    "@typescript-eslint/no-floating-promises": "off",
    "@typescript-eslint/no-misused-promises": "off",
  },
}];
const eslint = new ESLint({ cwd: root, overrideConfig });
const eslintFromLib = new ESLint({
  cwd: path.join(root, "src/lib"),
  overrideConfig,
});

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
  const failures = [];
  for (const file of readdirSync(path.join(root, "src/lib"), { recursive: true })) {
    if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) continue;
    const filename = path.join("src/lib", file);
    for (const message of await violations(readFileSync(path.join(root, filename), "utf8"), filename)) {
      failures.push(`${filename}:${message.line}: ${message.message}`);
    }
  }
  assert.deepEqual(failures, []);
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
