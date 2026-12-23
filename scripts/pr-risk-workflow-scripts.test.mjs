/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classifyPullRequestRisk } from "./pr-risk-classifier.mjs";
const WORKFLOW_INVOKED_SCRIPTS = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "pr-risk-workflow-scripts.json"),
    "utf8"
  )
);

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

// Workflow globs such as scripts/*.test.mjs expand to every matching file.
const SCRIPT_GLOB =
  /(?<![A-Za-z0-9_.\-])(scripts\/[A-Za-z0-9_./*?-]*[*?][A-Za-z0-9_./*?-]*\.(?:mjs|cjs|js|ts|sh|py))/g;
const NPM_RUN = /\bnpm\s+(?:run|run-script)\s+([\w:.-]+)/g;
const NPM_SHORTHAND = /\bnpm\s+(test|start|restart|stop)(?![\w:.-])/g;
const NPM_INSTALL = /\bnpm\s+(?:ci|install|i)(?![\w-])([^\n]*)/g;
// A repository file outside scripts/ that a workflow runs directly or through an
// npm script, such as prisma/seed.ts. It is walked for imports but never listed.
const ENTRY_FILE_PATH =
  /(?<![A-Za-z0-9_.\/-])(?:\.\/)?((?!scripts\/)[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+\.(?:mjs|cjs|js|ts|mts|cts|sh|py))/g;
// The tsconfig.json path alias "@/*" maps to "./src/*".
const ALIAS_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["']@\/([^"']+)["']/gm;

function globToRegExp(pattern) {
  let out = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i += 1;
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^$(){}|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

// workflows maps a workflow file name to its text; read returns a repository
// file's text, or null when the path is not a file; list returns every
// repository file under scripts/; packageScripts is package.json "scripts".
function deriveWorkflowInvokedScripts({ workflows, read, list = () => [], packageScripts = {} }) {
  // Only scripts/ files are listed. Files outside scripts/ that a workflow runs,
  // directly or through an npm script, are walked so the scripts/ files they
  // import are listed too.
  const found = new Set();
  const walked = new Set();
  const queue = [];
  const add = (file) => {
    if (walked.has(file)) return;
    if (read(file) === null) return;
    walked.add(file);
    queue.push(file);
    if (file.startsWith("scripts/")) found.add(file);
  };
  const resolveModule = (base) =>
    MODULE_SUFFIXES.map((suffix) => base + suffix).find(
      (candidate) => read(candidate) !== null
    );
  const addNamed = (text) => {
    for (const match of text.matchAll(SCRIPT_PATH)) add(match[1]);
    for (const match of text.matchAll(SCRIPT_GLOB)) {
      const pattern = globToRegExp(match[1]);
      for (const file of list()) if (pattern.test(file)) add(file);
    }
    for (const match of text.matchAll(ENTRY_FILE_PATH)) add(match[1]);
  };
  const seenCommands = new Set();
  const runPackageScript = (name) => {
    if (seenCommands.has(name)) return;
    seenCommands.add(name);
    for (const hook of ["pre" + name, name, "post" + name]) {
      const command = packageScripts[hook];
      if (typeof command !== "string") continue;
      addNamed(command);
      for (const match of command.matchAll(NPM_RUN)) runPackageScript(match[1]);
    }
  };
  const addPackageCommands = (text) => {
    for (const match of text.matchAll(NPM_RUN)) runPackageScript(match[1]);
    for (const match of text.matchAll(NPM_SHORTHAND)) runPackageScript(match[1]);
    for (const match of text.matchAll(NPM_INSTALL)) {
      if (/--ignore-scripts\b/.test(match[1])) continue;
      for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
        const command = packageScripts[hook];
        if (typeof command !== "string") continue;
        addNamed(command);
        for (const match of command.matchAll(NPM_RUN)) runPackageScript(match[1]);
      }
    }
  };

  for (const text of workflows.values()) {
    addNamed(text);
    addPackageCommands(text);
  }
  while (queue.length > 0) {
    const file = queue.shift();
    const text = read(file);
    if (!MODULE_FILE.test(file)) {
      addNamed(text);
      addPackageCommands(text);
      continue;
    }
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const resolved = resolveModule(
        path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]))
      );
      if (resolved) add(resolved);
    }
    for (const match of text.matchAll(ALIAS_IMPORT)) {
      const resolved = resolveModule(path.posix.normalize(path.posix.join("src", match[1])));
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

function repositoryScriptFiles() {
  return execFileSync("git", ["ls-files", "scripts"], { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

function repositoryPackageScripts() {
  return JSON.parse(readRepositoryFile("package.json") ?? "{}").scripts ?? {};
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
    list: repositoryScriptFiles,
    packageScripts: repositoryPackageScripts(),
  });
  const listed = new Set(WORKFLOW_INVOKED_SCRIPTS);
  const missing = derived.filter((file) => !listed.has(file));
  const stale = WORKFLOW_INVOKED_SCRIPTS.filter(
    (file) => !derived.includes(file)
  );

  assert.deepEqual(
    { missing, stale },
    { missing: [], stale: [] },
    "scripts/pr-risk-workflow-scripts.json is out of step with the workflow files: add the missing entries and remove the stale ones"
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
    "scripts/pr-risk-workflow-scripts.json",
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

test("workflow globs expand to every matching scripts/ file before imports are followed", () => {
  const tree = new Map([
    ["scripts/a.test.mjs", 'import "./a-helper.mjs";\n'],
    ["scripts/a-helper.mjs", "export {};\n"],
    ["scripts/b.test.mjs", "export {};\n"],
    ["scripts/lib/c.test.mjs", "export {};\n"],
    ["scripts/not-a-test.mjs", "export {};\n"],
  ]);
  assert.deepEqual(
    deriveWorkflowInvokedScripts({
      workflows: new Map([["ci.yml", "run: node --test scripts/*.test.mjs\n"]]),
      read: (file) => tree.get(file) ?? null,
      list: () => [...tree.keys()],
    }),
    ["scripts/a-helper.mjs", "scripts/a.test.mjs", "scripts/b.test.mjs"]
  );
  const derived = deriveWorkflowInvokedScripts({
    workflows: repositoryWorkflows(),
    read: readRepositoryFile,
    list: repositoryScriptFiles,
    packageScripts: repositoryPackageScripts(),
  });
  const globbed = repositoryScriptFiles().filter((file) =>
    /^scripts\/[^/]+\.test\.mjs$/.test(file)
  );
  assert.ok(globbed.length > 0);
  assert.deepEqual(globbed.filter((file) => !derived.includes(file)), []);
});

test("npm commands in workflows resolve through package.json, including lifecycle hooks", () => {
  const tree = new Map([
    ["scripts/lint-guard.mjs", "export {};\n"],
    ["scripts/nav.mjs", "export {};\n"],
    ["scripts/pre-build.mjs", "export {};\n"],
    ["scripts/hooks.sh", "echo\n"],
    ["scripts/inner.mjs", "export {};\n"],
    ["scripts/ignored.mjs", "export {};\n"],
  ]);
  const packageScripts = {
    lint: "eslint . && node scripts/lint-guard.mjs",
    "gen:nav:check": "node scripts/nav.mjs --check",
    prebuild: "node scripts/pre-build.mjs && npm run inner",
    inner: "node scripts/inner.mjs",
    build: "next build",
    postinstall: "bash scripts/hooks.sh",
  };
  const derive = (text) =>
    deriveWorkflowInvokedScripts({
      workflows: new Map([["ci.yml", text]]),
      read: (file) => tree.get(file) ?? null,
      list: () => [...tree.keys()],
      packageScripts,
    });
  assert.deepEqual(derive("run: npm run lint\nrun: npm run gen:nav:check\n"), [
    "scripts/lint-guard.mjs",
    "scripts/nav.mjs",
  ]);
  assert.deepEqual(derive("run: npm run build\n"), [
    "scripts/inner.mjs",
    "scripts/pre-build.mjs",
  ]);
  assert.deepEqual(derive("run: npm ci\n"), ["scripts/hooks.sh"]);
  assert.deepEqual(derive("run: npm ci --ignore-scripts\n"), []);

  const derived = deriveWorkflowInvokedScripts({
    workflows: repositoryWorkflows(),
    read: readRepositoryFile,
    list: repositoryScriptFiles,
    packageScripts: repositoryPackageScripts(),
  });
  for (const file of [
    "scripts/check-server-action-guards.mjs",
    "scripts/gen-organizer-nav.mjs",
  ]) {
    assert.ok(derived.includes(file), file);
  }
});

test("npm run seed reaches scripts imported by prisma/seed.ts", () => {
  const tree = new Map([
    ["prisma/seed.ts", 'import { makeSeedBatch } from "../scripts/seed-batch";\nimport { x } from "@/lib/seed-helper";\n'],
    ["scripts/seed-batch.ts", "export {};\n"],
    ["src/lib/seed-helper.ts", 'export { y } from "../../scripts/aliased-helper.mjs";\n'],
    ["scripts/aliased-helper.mjs", "export {};\n"],
    ["scripts/nobody-runs-this.mjs", "export {};\n"],
  ]);
  assert.deepEqual(
    deriveWorkflowInvokedScripts({
      workflows: new Map([["ci.yml", "run: npm run seed\n"]]),
      read: (file) => tree.get(file) ?? null,
      list: () => [...tree.keys()].filter((file) => file.startsWith("scripts/")),
      packageScripts: { seed: "tsx prisma/seed.ts" },
    }),
    ["scripts/aliased-helper.mjs", "scripts/seed-batch.ts"]
  );
});

test("scripts/seed-batch.ts, loaded by npm run seed through prisma/seed.ts, is Tier C delegated", () => {
  const derived = deriveWorkflowInvokedScripts({
    workflows: repositoryWorkflows(),
    read: readRepositoryFile,
    list: repositoryScriptFiles,
    packageScripts: repositoryPackageScripts(),
  });
  assert.ok(derived.includes("scripts/seed-batch.ts"));
  assert.ok(WORKFLOW_INVOKED_SCRIPTS.includes("scripts/seed-batch.ts"));
  const result = classifyPullRequestRisk(["scripts/seed-batch.ts"]);
  assert.equal(result.risk, "tier-c");
  assert.equal(result.tierCReason, "delegated");
  assert.equal(result.delegated, true);
});

test("the inventory is static JSON data, not an executable module", () => {
  assert.equal(existsSync(path.join(repoRoot, "scripts/pr-risk-workflow-scripts.mjs")), false);
  const text = readRepositoryFile("scripts/pr-risk-workflow-scripts.json");
  assert.ok(Array.isArray(JSON.parse(text)));
  const classifier = readRepositoryFile("scripts/pr-risk-classifier.mjs");
  assert.doesNotMatch(classifier, /from\s+["']\.\/pr-risk-workflow-scripts/);
  assert.match(classifier, /JSON\.parse\(/);
});
