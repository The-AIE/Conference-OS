#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Verbatim-split check for src/lib/data-subject-rights (#368, R1).
 *
 * The "before" text is `git show <merge-base with origin/main>:src/lib/data-subject-rights.ts`.
 * Once that split commit is main, the merge-base no longer contains the monolith.
 * The before text is then the parent of the commit that deleted the file.
 * A missing parent blob, a git failure, or empty text still fails. It is never
 * the working tree. Every top-level function, const, class, type,
 * and interface is compared by name. Text must match after normalizing line
 * endings and trailing whitespace only. A missing, extra, duplicate, or
 * changed declaration fails. A parse error, a git failure, an empty before
 * file, or an unreadable after directory fails. Those states are not a match.
 *
 * New import statements and `export { ... } from '...'` re-exports are allowed.
 * A local `export { Name }` is allowed only when Name is declared in that same
 * file and was already a declaration in the base file. That is how a private
 * helper moves across modules without editing its declaration text. `export *`
 * and renamed exports fail closed: their names cannot be checked.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isMainModule } from "./lib/is-main.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

export const BEFORE_PATH = "src/lib/data-subject-rights.ts";
export const AFTER_DIR = "src/lib/data-subject-rights";

/**
 * @param {string} text
 * @returns {string}
 */
export function normalizeDeclarationText(text) {
  return String(text)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n");
}

/**
 * @param {import("typescript").Node} node
 * @returns {boolean}
 */
function hasExportModifier(node) {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods && mods.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);
}

/**
 * @param {import("typescript").SourceFile} sourceFile
 * @param {import("typescript").Node} node
 * @returns {string}
 */
function declarationText(sourceFile, node) {
  let start = node.getStart(sourceFile);
  const docs = "jsDoc" in node && Array.isArray(node.jsDoc) ? node.jsDoc : [];
  if (docs.length > 0) start = docs[0].getStart(sourceFile);
  return normalizeDeclarationText(sourceFile.text.slice(start, node.getEnd()));
}

/**
 * @param {import("typescript").SourceFile} sourceFile
 * @param {string} fileName
 */
function assertParsed(sourceFile, fileName) {
  const diagnostics = sourceFile.parseDiagnostics ?? [];
  if (diagnostics.length === 0) return;
  const message = diagnostics
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    )
    .join("; ");
  throw new Error(`parse error in ${fileName}: ${message}`);
}

/**
 * @param {import("typescript").ExportDeclaration} statement
 * @param {import("typescript").SourceFile} sourceFile
 * @param {string} fileName
 * @returns {{ kind: "reexport" } | { kind: "bridge", names: string[] }}
 */
function classifyExportList(statement, sourceFile, fileName) {
  if (!statement.exportClause) {
    throw new Error(
      `export * in ${fileName} has no names to compare; refusing to treat it as a match`,
    );
  }
  if (!ts.isNamedExports(statement.exportClause)) {
    throw new Error(
      `unsupported export clause in ${fileName}: ${statement.exportClause.getText(sourceFile)}`,
    );
  }
  const names = [];
  for (const element of statement.exportClause.elements) {
    if (element.propertyName) {
      throw new Error(
        `renamed export in ${fileName} (${element.getText(sourceFile)}) cannot be compared as the original declaration`,
      );
    }
    names.push(element.name.text);
  }
  if (names.length === 0) {
    throw new Error(`empty export list in ${fileName}`);
  }
  if (statement.moduleSpecifier) {
    if (!ts.isStringLiteral(statement.moduleSpecifier)) {
      throw new Error(`non-literal re-export specifier in ${fileName}`);
    }
    return { kind: "reexport" };
  }
  return { kind: "bridge", names };
}

/**
 * @param {string} text
 * @param {string} fileName
 * @returns {{
 *   declarations: Array<{ name: string, kind: string, text: string, exported: boolean, start: number, end: number }>,
 *   bridges: string[],
 *   bridgeErrors: string[],
 * }}
 */
export function parseTopLevel(text, fileName) {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error(`cannot parse ${fileName}: empty source`);
  }
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  assertParsed(sourceFile, fileName);

  /** @type {Array<{ name: string, kind: string, text: string, exported: boolean, start: number, end: number }>} */
  const declarations = [];
  /** @type {string[]} */
  const bridges = [];
  /** @type {string[]} */
  const bridgeErrors = [];
  const localNames = new Set();

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    if (ts.isExportDeclaration(statement)) {
      const classified = classifyExportList(statement, sourceFile, fileName);
      if (classified.kind === "bridge") bridges.push(...classified.names);
      continue;
    }
    if (
      ts.isExportAssignment(statement) ||
      (ts.isFunctionDeclaration(statement) && !statement.name) ||
      (ts.isClassDeclaration(statement) && !statement.name)
    ) {
      throw new Error(
        `unnamed or default export in ${fileName} is not a comparable declaration`,
      );
    }

    /** @type {Array<{ name: string, kind: string, node: import("typescript").Node }>} */
    let found = [];
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      found = [{ name: statement.name.text, kind: "function", node: statement }];
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      found = [{ name: statement.name.text, kind: "class", node: statement }];
    } else if (ts.isInterfaceDeclaration(statement)) {
      found = [{ name: statement.name.text, kind: "interface", node: statement }];
    } else if (ts.isTypeAliasDeclaration(statement)) {
      found = [{ name: statement.name.text, kind: "type", node: statement }];
    } else if (ts.isEnumDeclaration(statement)) {
      found = [{ name: statement.name.text, kind: "enum", node: statement }];
    } else if (ts.isVariableStatement(statement)) {
      const declarators = statement.declarationList.declarations;
      if (declarators.length !== 1) {
        throw new Error(
          `${fileName} has a multi-declarator statement (${declarators.length}); refusing to guess which name owns the text`,
        );
      }
      const declarator = declarators[0];
      if (!ts.isIdentifier(declarator.name)) {
        throw new Error(
          `${fileName} has a binding-pattern declarator; refusing to invent a name`,
        );
      }
      found = [{ name: declarator.name.text, kind: "var", node: statement }];
    } else {
      const snippet = statement.getText(sourceFile).slice(0, 80);
      throw new Error(
        `unexpected top-level statement in ${fileName} (${ts.SyntaxKind[statement.kind]}): ${snippet}`,
      );
    }

    for (const item of found) {
      if (localNames.has(item.name)) {
        throw new Error(`${fileName} declares ${item.name} more than once`);
      }
      localNames.add(item.name);
      let start = item.node.getStart(sourceFile);
      const docs =
        "jsDoc" in item.node && Array.isArray(item.node.jsDoc)
          ? item.node.jsDoc
          : [];
      if (docs.length > 0) start = docs[0].getStart(sourceFile);
      declarations.push({
        name: item.name,
        kind: item.kind,
        text: declarationText(sourceFile, item.node),
        exported: hasExportModifier(item.node),
        start,
        end: item.node.getEnd(),
      });
    }
  }

  for (const name of bridges) {
    if (!localNames.has(name)) {
      bridgeErrors.push(
        `${fileName} export list names ${name}, which is not declared in that file`,
      );
    }
  }

  return { declarations, bridges, bridgeErrors };
}

/**
 * @param {string} text
 * @param {string} fileName
 * @returns {{ all: string[], values: string[], types: string[] }}
 */
export function publicSurface(text, fileName) {
  const parsed = parseTopLevel(text, fileName);
  /** @type {string[]} */
  const all = [];
  /** @type {string[]} */
  const values = [];
  /** @type {string[]} */
  const types = [];
  for (const declaration of parsed.declarations) {
    if (!declaration.exported) continue;
    all.push(declaration.name);
    if (declaration.kind === "type" || declaration.kind === "interface") {
      types.push(declaration.name);
    } else {
      values.push(declaration.name);
    }
  }
  return { all, values, types };
}

/**
 * @param {string} beforeText
 * @param {string} afterText
 * @returns {string}
 */
function firstDifference(beforeText, afterText) {
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  const length = Math.max(beforeLines.length, afterLines.length);
  for (let index = 0; index < length; index += 1) {
    if (beforeLines[index] !== afterLines[index]) {
      return `line ${index + 1}\n  before: ${JSON.stringify(beforeLines[index] ?? "<missing line>")}\n  after:  ${JSON.stringify(afterLines[index] ?? "<missing line>")}`;
    }
  }
  return "texts differ with no visible line delta";
}

/**
 * @param {string} beforeText
 * @param {Array<{ name: string, text: string }>} afterFiles
 */
export function compareDeclarations(beforeText, afterFiles) {
  if (!Array.isArray(afterFiles) || afterFiles.length === 0) {
    throw new Error("no after files; cannot evaluate the split");
  }
  const before = parseTopLevel(beforeText, BEFORE_PATH);
  if (before.declarations.length === 0) {
    throw new Error("before file has no top-level declarations; cannot evaluate");
  }
  if (before.bridges.length > 0 || before.bridgeErrors.length > 0) {
    throw new Error(
      "before file has a local export list; this checker expects inline exports only in the base file",
    );
  }

  /** @type {Map<string, { name: string, kind: string, text: string, exported: boolean }>} */
  const beforeByName = new Map();
  for (const declaration of before.declarations) {
    if (beforeByName.has(declaration.name)) {
      throw new Error(`before file declares ${declaration.name} more than once`);
    }
    beforeByName.set(declaration.name, declaration);
  }

  /** @type {Map<string, { text: string, file: string }>} */
  const afterByName = new Map();
  /** @type {string[]} */
  const duplicates = [];
  /** @type {string[]} */
  const bridges = [];
  /** @type {string[]} */
  const bridgeErrors = [...before.bridgeErrors];

  for (const file of afterFiles) {
    if (!file || typeof file.name !== "string" || typeof file.text !== "string") {
      throw new Error("after file entry is missing a name or text");
    }
    const parsed = parseTopLevel(file.text, file.name);
    bridgeErrors.push(...parsed.bridgeErrors);
    for (const name of parsed.bridges) {
      bridges.push(`${file.name}:${name}`);
      if (!beforeByName.has(name)) {
        bridgeErrors.push(
          `${file.name} re-publishes ${name}, which is not a base-file declaration`,
        );
      }
    }
    for (const declaration of parsed.declarations) {
      if (afterByName.has(declaration.name)) duplicates.push(declaration.name);
      else afterByName.set(declaration.name, { text: declaration.text, file: file.name });
    }
  }

  /** @type {string[]} */
  const missing = [];
  /** @type {string[]} */
  const extra = [];
  /** @type {Array<{ name: string, detail: string }>} */
  const changed = [];

  for (const name of duplicates) {
    changed.push({ name, detail: "appears more than once after the split" });
  }

  for (const [name, declaration] of beforeByName) {
    const after = afterByName.get(name);
    if (!after) {
      missing.push(name);
      continue;
    }
    if (duplicates.includes(name)) continue;
    if (after.text !== declaration.text) {
      changed.push({
        name,
        detail: `${after.file}: ${firstDifference(declaration.text, after.text)}`,
      });
    }
  }

  for (const name of afterByName.keys()) {
    if (!beforeByName.has(name)) extra.push(name);
  }

  missing.sort();
  extra.sort();
  changed.sort((left, right) => left.name.localeCompare(right.name));
  bridgeErrors.sort();

  return {
    ok:
      missing.length === 0 &&
      extra.length === 0 &&
      changed.length === 0 &&
      bridgeErrors.length === 0,
    missing,
    extra,
    changed,
    bridgeErrors,
    bridges: [...new Set(bridges)].sort(),
    declarationCount: beforeByName.size,
  };
}

/**
 * @param {{ code: number, stdout: string, stderr: string, error?: string }} result
 * @param {string} what
 */
function assertGitOk(result, what) {
  if (!result || result.code !== 0) {
    const detail = (result && (result.stderr || result.error || result.stdout)) || "";
    throw new Error(`${what} failed (code ${result ? result.code : "missing"}): ${detail.trim()}`);
  }
}

/**
 * @param {string} repoDir
 * @param {string[]} args
 */
export function runGit(repoDir, args) {
  const result = spawnSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    code: result.status === null ? 1 : result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error ? String(result.error.message || result.error) : "",
  };
}

/**
 * @param {string} repoDir
 * @param {(repoDir: string, args: string[]) => { code: number, stdout: string, stderr: string, error?: string }} [runner]
 * @returns {{ sha: string, text: string }}
 */
export function readBeforeFromGit(repoDir, runner = runGit) {
  const base = runner(repoDir, ["merge-base", "HEAD", "origin/main"]);
  assertGitOk(base, "git merge-base HEAD origin/main");
  const sha = base.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`merge-base did not return a full sha: ${JSON.stringify(sha)}`);
  }
  const spec = `${sha}:${BEFORE_PATH}`;
  const shown = runner(repoDir, ["show", spec]);
  if (shown.code === 0) {
    if (shown.stdout.length === 0) {
      throw new Error(`git show ${spec} returned empty text`);
    }
    return { sha, text: shown.stdout };
  }
  // The split is main. merge-base no longer has the monolith. Read the
  // parent of the commit that deleted it. Any failure here still throws.
  const deleted = runner(repoDir, [
    "log",
    "-1",
    "--diff-filter=D",
    "--format=%H",
    sha,
    "--",
    BEFORE_PATH,
  ]);
  assertGitOk(deleted, `git log --diff-filter=D ${BEFORE_PATH}`);
  const deletedSha = deleted.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(deletedSha)) {
    assertGitOk(shown, `git show ${spec}`);
    throw new Error(`git show ${spec} returned empty text`);
  }
  const parent = runner(repoDir, ["rev-parse", `${deletedSha}^`]);
  assertGitOk(parent, `git rev-parse ${deletedSha}^`);
  const parentSha = parent.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(parentSha)) {
    throw new Error(`parent of ${deletedSha} is not a full sha: ${JSON.stringify(parentSha)}`);
  }
  const parentSpec = `${parentSha}:${BEFORE_PATH}`;
  const parentShown = runner(repoDir, ["show", parentSpec]);
  assertGitOk(parentShown, `git show ${parentSpec}`);
  if (parentShown.stdout.length === 0) {
    throw new Error(`git show ${parentSpec} returned empty text`);
  }
  return { sha: parentSha, text: parentShown.stdout };
}

/**
 * @param {string} directory
 * @returns {Array<{ name: string, text: string }>}
 */
export function readAfterDirectory(directory) {
  let entries;
  try {
    entries = readdirSync(directory);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read after directory ${directory}: ${message}`);
  }
  /** @type {Array<{ name: string, text: string }>} */
  const files = [];
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const fullPath = path.join(directory, name);
    let info;
    try {
      info = statSync(fullPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot stat ${fullPath}: ${message}`);
    }
    if (info.isDirectory()) {
      throw new Error(
        `unexpected subdirectory ${name} in ${directory}; refusing to ignore nested declarations`,
      );
    }
    if (!name.endsWith(".ts")) {
      throw new Error(`unexpected file ${name} in ${directory}; refusing to ignore it`);
    }
    let text;
    try {
      text = readFileSync(fullPath, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot read ${fullPath}: ${message}`);
    }
    if (text.length === 0) {
      throw new Error(`${fullPath} is empty; cannot evaluate`);
    }
    files.push({ name, text });
  }
  if (files.length === 0) {
    throw new Error(`no TypeScript files in ${directory}; cannot evaluate the split`);
  }
  files.sort((left, right) => left.name.localeCompare(right.name));
  return files;
}

/**
 * @param {ReturnType<typeof compareDeclarations>} result
 * @param {string} sha
 * @returns {string}
 */
export function formatReport(result, sha) {
  const lines = [
    `base: ${sha}`,
    `declarations: ${result.declarationCount}`,
    `missing: ${result.missing.length ? result.missing.join(", ") : "(none)"}`,
    `extra: ${result.extra.length ? result.extra.join(", ") : "(none)"}`,
    `changed: ${result.changed.length ? result.changed.map((item) => item.name).join(", ") : "(none)"}`,
  ];
  for (const item of result.changed) {
    lines.push(`  ${item.name}: ${item.detail}`);
  }
  lines.push(
    `bridge-errors: ${result.bridgeErrors.length ? result.bridgeErrors.join(" | ") : "(none)"}`,
  );
  lines.push(
    `bridges: ${result.bridges.length ? result.bridges.join(", ") : "(none)"}`,
  );
  lines.push(result.ok ? "OK" : "NOT OK");
  return lines.join("\n");
}

function main() {
  try {
    const repoDir = process.cwd();
    const before = readBeforeFromGit(repoDir);
    const after = readAfterDirectory(path.join(repoDir, AFTER_DIR));
    const result = compareDeclarations(before.text, after);
    console.log(formatReport(result, before.sha));
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) main();
