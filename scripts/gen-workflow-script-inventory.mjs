/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Derives scripts/pr-risk-workflow-scripts.json, the list of scripts/ files a
 * workflow runs, from the workflow files, package.json and the imports they
 * reach. The list is data the risk classifier reads; this file only writes it.
 *
 *   node scripts/gen-workflow-script-inventory.mjs           rewrite the list
 *   node scripts/gen-workflow-script-inventory.mjs --check   exit 1 if it is out of step
 *
 * CI runs every scripts/*.test.mjs, so a new script test, and whatever it
 * imports, belongs on the list. Run this after adding or removing a script.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getMainModuleStatus } from "./lib/is-main.mjs";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WORKFLOW_DIRECTORY = ".github/workflows";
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
export function deriveWorkflowInvokedScripts({ workflows, read, list = () => [], packageScripts = {} }) {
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

export function readRepositoryFile(file) {
  const absolute = path.join(repoRoot, file);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return null;
  return readFileSync(absolute, "utf8");
}

export function repositoryScriptFiles() {
  // Untracked files count too, so a script added a moment ago is listed before
  // it is staged. Ignored files never are.
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "scripts"],
    { cwd: repoRoot, encoding: "utf8" }
  )
    .split("\n")
    .filter(Boolean);
}

export function repositoryPackageScripts() {
  return JSON.parse(readRepositoryFile("package.json") ?? "{}").scripts ?? {};
}

export function workflowFileNames() {
  return readdirSync(path.join(repoRoot, WORKFLOW_DIRECTORY))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
}

export function repositoryWorkflows() {
  return new Map(
    workflowFileNames().map((name) => [
      name,
      readRepositoryFile(`${WORKFLOW_DIRECTORY}/${name}`),
    ])
  );
}

export const INVENTORY_PATH = "scripts/pr-risk-workflow-scripts.json";

export function deriveRepositoryInventory() {
  return deriveWorkflowInvokedScripts({
    workflows: repositoryWorkflows(),
    read: readRepositoryFile,
    list: repositoryScriptFiles,
    packageScripts: repositoryPackageScripts(),
  });
}

// missing: derived but not listed. stale: listed but no longer derived.
export function inventoryDrift(listed, derived) {
  const listedSet = new Set(listed);
  const derivedSet = new Set(derived);
  return {
    missing: derived.filter((file) => !listedSet.has(file)),
    stale: listed.filter((file) => !derivedSet.has(file)),
  };
}

export function formatInventory(derived) {
  return `${JSON.stringify(derived, null, 2)}\n`;
}

if (getMainModuleStatus(import.meta.url) === "main") {
  const derived = deriveRepositoryInventory();
  const current = JSON.parse(readRepositoryFile(INVENTORY_PATH) ?? "[]");
  const { missing, stale } = inventoryDrift(current, derived);
  if (process.argv.includes("--check")) {
    if (missing.length === 0 && stale.length === 0) {
      console.log(`[workflow-scripts] OK: ${derived.length} entries`);
    } else {
      for (const file of missing) console.error(`[workflow-scripts] missing: ${file}`);
      for (const file of stale) console.error(`[workflow-scripts] stale: ${file}`);
      console.error("[workflow-scripts] run: npm run gen:workflow-scripts");
      process.exitCode = 1;
    }
  } else {
    writeFileSync(path.join(repoRoot, INVENTORY_PATH), formatInventory(derived));
    console.log(
      `[workflow-scripts] wrote ${derived.length} entries (${missing.length} added, ${stale.length} removed)`
    );
  }
}
