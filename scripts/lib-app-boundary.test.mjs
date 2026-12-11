/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";
import parser from "@typescript-eslint/parser";
import { libAppBoundaryConfig } from "./lib-app-boundary.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const ruleId = "domain-boundary/no-app-imports";
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [{
    ...libAppBoundaryConfig,
    basePath: root,
    languageOptions: { parser, parserOptions: { project: false, projectService: false } },
  }],
});

async function violations(source, filePath = "src/lib/example.ts") {
  const [result] = await eslint.lintText(source, { filePath: path.join(root, filePath) });
  assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
  return result.messages.filter(message => message.ruleId === ruleId);
}

test("rejects a direct src/lib to src/app edge", async () => {
  const messages = await violations('import { value } from "@/app/example";');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].severity, 2);
});

test("allows nearby library imports and app-prefix lookalikes", async () => {
  assert.deepEqual(await violations([
    'import { value } from "@/lib/inventory";',
    'export * from "../inventory";',
    'import type { Value } from "@/application/types";',
  ].join("\n")), []);
});
