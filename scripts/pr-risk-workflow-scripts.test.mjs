/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classifyPullRequestRisk } from "./pr-risk-classifier.mjs";
import { WORKFLOW_INVOKED_SCRIPTS } from "./pr-risk-workflow-scripts.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW_DIRECTORY = ".github/workflows";
// A scripts/ path, also when a workflow reaches it through a checkout
// subdirectory (trusted-verifiers/scripts/x.mjs names scripts/x.mjs).
const SCRIPT_PATH =
  /(?<![A-Za-z0-9_.-])(scripts\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|sh|py))/g;
const RELATIVE_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']+)["']/gm;
const MODULE_FILE = /\.(?:mjs|cjs|js|ts)$/;
const MODULE_SUFFIXES = ["", ".mjs", ".js", ".ts"];

// The derivation, over any file source so the rules can be tested on a
// synthetic tree. `workflows` maps a workflow file name to its text; `read`
// returns a repository file's text, or null when the path is not a file.
function deriveWorkflowInvokedScripts({ workflows, read }) {
  const found = new Set();
  const queue = [];
  const add = (file) => {
    if (!file.startsWith("scripts/") || found.has(file)) return;
    if (read(file) === null) return;
    found.add(file);
    queue.push(file);
  };
  const addNamed = (text) => {
    for (const match of text.matchAll(SCRIPT_PATH)) add(match[1]);
  };

  for (const text of workflows.values()) addNamed(text);
  while (queue.length > 0) {
    const file = queue.shift();
    const text = read(file);
    if (!MODULE_FILE.test(file)) {
      addNamed(text);
      continue;
    }
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const base = path.posix.normalize(
        path.posix.join(path.posix.dirname(file), match[1])
      );
      const resolved = MODULE_SUFFIXES.map((suffix) => base + suffix).find(
        (candidate) => read(candidate) !== null
      );
      if (resolved) add(resolved);
    }
  }
  return [...found].sort();
}

function readRepositoryFile(file) {
  const absolute = path.join(repoRoot, file);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return null;
  return readFileSync(absolute, "utf8");
}

function workflowFileNames() {
  return readdirSync(path.join(repoRoot, WORKFLOW_DIRECTORY))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
}

function repositoryWorkflows() {
  return new Map(
    workflowFileNames().map((name) => [
      name,
      readRepositoryFile(`${WORKFLOW_DIRECTORY}/${name}`),
    ])
  );
}

test("the derivation follows workflow references, imports, and shell references", () => {
  const tree = new Map([
    ["scripts/gate.mjs", 'import { helper } from "./lib/helper.mjs";\n'],
    ["scripts/lib/helper.mjs", 'const next = await import("../deep.mjs");\n'],
    ["scripts/deep.mjs", 'import { app } from "../src/app.ts";\n'],
    ["scripts/run.sh", "node scripts/from-shell.mjs\n"],
    ["scripts/from-shell.mjs", "export {};\n"],
    ["scripts/extensionless.mjs", 'import "./bare";\n'],
    ["scripts/bare.mjs", "export {};\n"],
    ["scripts/nobody-runs-this.mjs", "export {};\n"],
    ["src/app.ts", "export const app = 1;\n"],
  ]);
  const workflows = new Map([
    ["gate.yml", "run: node scripts/gate.mjs && bash ./scripts/run.sh\n"],
    [
      "trusted.yml",
      "run: node trusted/scripts/extensionless.mjs scripts/not-on-disk.mjs\n",
    ],
    ["filter.yml", "paths:\n  - 'myscripts/gate.mjs'\n  - src/app.ts\n"],
  ]);

  assert.deepEqual(
    deriveWorkflowInvokedScripts({
      workflows,
      read: (file) => tree.get(file) ?? null,
    }),
    [
      "scripts/bare.mjs",
      "scripts/deep.mjs",
      "scripts/extensionless.mjs",
      "scripts/from-shell.mjs",
      "scripts/gate.mjs",
      "scripts/lib/helper.mjs",
      "scripts/run.sh",
    ]
  );
});

test("the workflow-invoked script list is what the workflow files derive", () => {
  const derived = deriveWorkflowInvokedScripts({
    workflows: repositoryWorkflows(),
    read: readRepositoryFile,
  });
  const listed = new Set(WORKFLOW_INVOKED_SCRIPTS);
  const missing = derived.filter((file) => !listed.has(file));
  const stale = WORKFLOW_INVOKED_SCRIPTS.filter(
    (file) => !derived.includes(file)
  );

  assert.deepEqual(
    { missing, stale },
    { missing: [], stale: [] },
    "scripts/pr-risk-workflow-scripts.mjs is out of step with the workflow files: add the missing entries and remove the stale ones"
  );
  assert.deepEqual([...WORKFLOW_INVOKED_SCRIPTS], derived);
  assert.ok(derived.length > 0);
});

test("every workflow file on disk is Tier C on its own", () => {
  const names = workflowFileNames();
  assert.ok(names.length > 0);
  for (const name of names) {
    const file = `${WORKFLOW_DIRECTORY}/${name}`;
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.risk, "tier-c", file);
    assert.deepEqual(result.tierCFiles, [file], file);
    assert.equal(result.ownerGated, true, file);
  }
});

test("every workflow-invoked script is Tier C on its own", () => {
  for (const file of WORKFLOW_INVOKED_SCRIPTS) {
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.risk, "tier-c", file);
    assert.deepEqual(result.tierCFiles, [file], file);
    assert.equal(result.ownerGated, true, file);
  }
});

test("workflows and their scripts are delegated; the Owner list keeps the stronger gate", () => {
  for (const file of [
    ".github/workflows/ci.yml",
    ".github/workflows/a-workflow-not-written-yet.yml",
    ".github/actions/example/action.yml",
    "scripts/lib/is-main.mjs",
    "scripts/pr-risk-workflow-scripts.mjs",
    "scripts/pr-risk-workflow-scripts.test.mjs",
  ]) {
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.tierCReason, "delegated", file);
    assert.equal(result.delegated, true, file);
    assert.equal(result.ownerRequired, false, file);
  }

  for (const file of [
    ".github/workflows/merge-on-green.yml",
    ".github/workflows/pr-review-evidence.yml",
    "scripts/merge-on-green.mjs",
    "scripts/pr-review-evidence.mjs",
    "scripts/pr-risk-classifier.mjs",
  ]) {
    const result = classifyPullRequestRisk([file]);
    assert.equal(result.tierCReason, "sensitive", file);
    assert.equal(result.ownerRequired, true, file);
    assert.equal(result.delegated, false, file);
  }

  const mixed = classifyPullRequestRisk([
    ".github/workflows/ci.yml",
    "scripts/merge-on-green.mjs",
  ]);
  assert.equal(mixed.tierCReason, "sensitive");
  assert.deepEqual(mixed.tierCDelegatedFiles, [".github/workflows/ci.yml"]);
  assert.deepEqual(mixed.tierCSensitiveFiles, ["scripts/merge-on-green.mjs"]);
});

test("a script no workflow runs, and a path that only looks like a workflow, stay routine", () => {
  for (const file of [
    "scripts/a-script-no-workflow-runs.mjs",
    "docs/.github/workflows/example.yml",
    "docs/github/workflows.md",
  ]) {
    assert.equal(classifyPullRequestRisk([file]).risk, "routine", file);
  }
});
