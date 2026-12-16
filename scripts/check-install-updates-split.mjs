#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Verbatim check for the install-updates split (The-AIE/Conference-OS#385).
 *
 * Compares every top-level function, const, class, type, and interface in
 * `git show <pinned-sha>:src/lib/install-updates.ts` with the declarations
 * now living in `src/lib/install-updates.ts` and, once the split starts,
 * `src/lib/install-updates/*.ts`. Each base declaration must appear exactly
 * once. Text must match after normalizing line endings and trailing
 * whitespace only. Imports and `export { ... } from "..."` re-exports are
 * not declarations. A local `export { Name }` is a bridge for a private
 * helper whose declaration text stays unexported, not a new declaration.
 *
 * The caller passes the pinned sha. This script does not discover a base
 * commit. A git error, a missing diagnostic list, a parse error, an empty
 * declaration set, export *, a renamed export, or an unclassified statement
 * exits 2. A real difference exits 1. Neither path exits 0.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isMainModule } from "./lib/is-main.mjs";
import { validateExportSurface } from "./lib/split-surface-baseline.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

export const BARREL_FILE = "src/lib/install-updates.ts";
export const MODULE_DIR = "src/lib/install-updates";
export const LINE_CAP = 500;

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
 * Fail closed when the parser did not report a diagnostic list, and when
 * the list is non-empty. A missing list is not "parsed cleanly".
 *
 * @param {{ parseDiagnostics?: readonly { messageText?: unknown }[] } | null | undefined} sourceFile
 * @param {string} fileName
 */
export function rejectUnparsed(sourceFile, fileName) {
  if (!sourceFile || !Array.isArray(sourceFile.parseDiagnostics)) {
    throw new Error(
      `${fileName}: parser did not report diagnostics — cannot evaluate`,
    );
  }
  if (sourceFile.parseDiagnostics.length === 0) return;
  const message = sourceFile.parseDiagnostics
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    )
    .join("; ");
  throw new Error(`${fileName}: cannot parse (${message})`);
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
  /** @type {string[]} */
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
 *   declarations: Array<{ name: string, kind: string, text: string, exported: boolean }>,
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
  rejectUnparsed(sourceFile, fileName);

  /** @type {Array<{ name: string, kind: string, text: string, exported: boolean }>} */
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
      declarations.push({
        name: item.name,
        kind: item.kind,
        text: declarationText(sourceFile, item.node),
        exported: hasExportModifier(item.node),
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
 * Re-derives the pinned monolith in the export-provenance tests. The CLI
 * declaration comparison uses parseTopLevel directly, not this function.
 * Inline public names of a base file. A local export list or export * throws:
 * those names would otherwise disappear from the frozen list.
 *
 * @param {string} text
 * @param {string} fileName
 * @returns {{ all: string[], values: string[], types: string[] }}
 */
export function publicSurface(text, fileName) {
  const parsed = parseTopLevel(text, fileName);
  if (parsed.bridges.length > 0 || parsed.bridgeErrors.length > 0) {
    throw new Error(
      `${fileName} has a local export list; refusing to treat inline exports as the full public surface`,
    );
  }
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
  if (all.length === 0) {
    throw new Error(`${fileName} has no inline exports; cannot evaluate the public surface`);
  }
  return validateExportSurface({ all, values, types }, fileName);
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
  const before = parseTopLevel(beforeText, BARREL_FILE);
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
  const bridgeErrors = [];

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
    names: [...beforeByName.keys()],
  };
}

/**
 * @param {{ code: number, stdout: string, stderr: string, error?: string }} result
 * @param {string} what
 */
function assertGitOk(result, what) {
  if (!result || result.code !== 0) {
    const detail = (result && (result.stderr || result.error || result.stdout)) || "";
    throw new Error(
      `${what} failed (code ${result ? result.code : "missing"}): ${detail.trim()}`,
    );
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
 * @param {string} sha
 * @returns {string}
 */
export function assertPinnedSha(sha) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(
      `pinned base sha must be 40 hex characters, got ${JSON.stringify(sha)}`,
    );
  }
  return sha;
}

/**
 * Read the pre-split file at a caller-supplied sha. Does not discover a base.
 *
 * @param {string} repoDir
 * @param {string} pinnedSha
 * @param {(repoDir: string, args: string[]) => { code: number, stdout: string, stderr: string, error?: string }} [runner]
 * @returns {{ sha: string, text: string }}
 */
export function readBeforeFromGit(repoDir, pinnedSha, runner = runGit) {
  const sha = assertPinnedSha(pinnedSha);
  const spec = `${sha}:${BARREL_FILE}`;
  const shown = runner(repoDir, ["show", spec]);
  assertGitOk(shown, `git show ${spec}`);
  if (shown.stdout.length === 0) {
    throw new Error(`git show ${spec} returned empty text`);
  }
  return { sha, text: shown.stdout };
}

/**
 * @param {string} repoDir
 * @returns {Array<{ name: string, text: string }>}
 */
export function loadAfterFiles(repoDir) {
  const barrelPath = path.join(repoDir, BARREL_FILE);
  let barrelText;
  try {
    barrelText = readFileSync(barrelPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${BARREL_FILE}: ${message}`);
  }
  if (barrelText.length === 0) {
    throw new Error(`${BARREL_FILE} is empty; cannot evaluate`);
  }
  /** @type {Array<{ name: string, text: string }>} */
  const files = [{ name: BARREL_FILE, text: barrelText }];

  const directory = path.join(repoDir, MODULE_DIR);
  let entries;
  try {
    entries = readdirSync(directory);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return files;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${MODULE_DIR}: ${message}`);
  }

  if (entries.includes("index.ts")) {
    throw new Error(
      `${MODULE_DIR}/index.ts competes with ${BARREL_FILE} as the module entry; refusing to evaluate`,
    );
  }

  /** @type {Array<{ name: string, text: string }>} */
  const modules = [];
  for (const name of entries) {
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
        `unexpected subdirectory ${name} in ${MODULE_DIR}; refusing to ignore nested declarations`,
      );
    }
    if (!info.isFile()) {
      throw new Error(`unexpected entry ${name} in ${MODULE_DIR}; refusing to ignore it`);
    }
    if (!name.endsWith(".ts") || name.endsWith(".d.ts")) {
      throw new Error(`unexpected file ${name} in ${MODULE_DIR}; refusing to ignore it`);
    }
    let text;
    try {
      text = readFileSync(fullPath, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot read ${fullPath}: ${message}`);
    }
    if (text.length === 0) {
      throw new Error(`${MODULE_DIR}/${name} is empty; cannot evaluate`);
    }
    modules.push({ name: `${MODULE_DIR}/${name}`, text });
  }
  if (modules.length === 0) {
    throw new Error(`${MODULE_DIR} exists but has no modules; cannot evaluate`);
  }
  modules.sort((left, right) => left.name.localeCompare(right.name));
  files.push(...modules);
  return files;
}

/**
 * @param {string} text
 * @param {string} fileName
 * @returns {number}
 */
export function moduleLineCount(text, fileName) {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error(`${fileName} is empty; cannot evaluate the line cap`);
  }
  const newlines = text.split("\n").length - 1;
  // A missing trailing newline still holds a last line.
  return text.endsWith("\n") ? newlines : newlines + 1;
}

/**
 * @param {string} text
 * @param {string} fileName
 * @returns {string[]}
 */
export function literalSpecifiers(text, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  rejectUnparsed(sourceFile, fileName);
  /** @type {string[]} */
  const specs = [];
  /**
   * @param {import("typescript").Node | undefined} node
   * @param {string} kind
   */
  const take = (node, kind) => {
    if (!node || !ts.isStringLiteral(node)) {
      throw new Error(
        `${fileName} has a non-literal ${kind}; cannot evaluate the import graph`,
      );
    }
    specs.push(node.text);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (ts.isExportDeclaration(node) && !node.exportClause) {
        throw new Error(
          `export * in ${fileName} hides names; cannot evaluate the import graph`,
        );
      }
      if (node.moduleSpecifier) take(node.moduleSpecifier, "module specifier");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      take(node.moduleReference.expression, "import =");
    } else if (ts.isCallExpression(node)) {
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const dynamicRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (dynamicImport || dynamicRequire) {
        const arg = node.arguments[0];
        if (!arg) {
          throw new Error(
            `${fileName} has ${dynamicImport ? "import()" : "require()"} with no specifier; cannot evaluate the import graph`,
          );
        }
        take(arg, dynamicImport ? "import()" : "require()");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specs;
}

/**
 * @param {string} fromId
 * @param {string} specifier
 * @returns {string | null}
 */
export function resolveInstallUpdateSpecifier(fromId, specifier) {
  if (typeof fromId !== "string" || typeof specifier !== "string") {
    throw new Error("cannot resolve an import without a file id and a specifier");
  }
  if (specifier === "@/lib/install-updates" || specifier === "@/lib/install-updates/index") {
    return BARREL_FILE;
  }
  if (specifier.startsWith("@/lib/install-updates/")) {
    let relative = specifier.slice("@/lib/install-updates/".length);
    relative = relative.replace(/\.(tsx|ts|jsx|mjs|cjs|js)$/, "");
    if (relative.endsWith("/index")) relative = relative.slice(0, -"/index".length);
    if (relative === "" || relative === "index") return BARREL_FILE;
    return `${MODULE_DIR}/${relative}.ts`;
  }
  if (!specifier.startsWith(".")) return null;

  const explicitFile = /\.(tsx|ts|jsx|mjs|cjs|js)$/.test(specifier);
  const fromDir = fromId === BARREL_FILE ? "src/lib" : path.posix.dirname(fromId);
  let joined = path.posix.normalize(path.posix.join(fromDir, specifier));
  joined = joined.replace(/\.(tsx|ts|jsx|mjs|cjs|js)$/, "");
  if (joined.endsWith("/index")) joined = joined.slice(0, -"/index".length);
  if (joined === MODULE_DIR) {
    // `./install-updates.ts` names the barrel file. A bare `./install-updates`
    // is the file or a directory index, and this checker will not guess.
    if (explicitFile) return BARREL_FILE;
    throw new Error(
      `${fromId} imports ${JSON.stringify(specifier)}, which is ambiguous between ${BARREL_FILE} and a directory index; cannot evaluate the import graph`,
    );
  }
  if (joined.startsWith(`${MODULE_DIR}/`)) return `${joined}.ts`;
  return null;
}

/**
 * @param {Array<{ id: string, text: string }>} files
 * @returns {Array<[string, string]>}
 */
export function collectImportEdges(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("no files; cannot evaluate the import graph");
  }
  const ids = new Set();
  for (const file of files) {
    if (!file || typeof file.id !== "string" || typeof file.text !== "string") {
      throw new Error("import-graph file is missing an id or text");
    }
    if (ids.has(file.id)) throw new Error(`import-graph file ${file.id} is listed twice`);
    ids.add(file.id);
  }
  /** @type {Array<[string, string]>} */
  const edges = [];
  for (const file of files) {
    for (const specifier of literalSpecifiers(file.text, file.id)) {
      const target = resolveInstallUpdateSpecifier(file.id, specifier);
      if (target === null) continue;
      if (!ids.has(target)) {
        throw new Error(
          `${file.id} imports ${JSON.stringify(specifier)} (${target}), which is not in the module set; cannot evaluate the import graph`,
        );
      }
      edges.push([file.id, target]);
    }
  }
  return edges;
}

/**
 * @param {Array<[string, string]>} edges
 * @returns {string[] | null}
 */
export function findImportCycle(edges) {
  if (!Array.isArray(edges)) {
    throw new Error("import edges are not a list; cannot evaluate the import graph");
  }
  /** @type {Map<string, string[]>} */
  const adjacent = new Map();
  for (const edge of edges) {
    if (!Array.isArray(edge) || edge.length !== 2) {
      throw new Error("import edge is malformed; cannot evaluate the import graph");
    }
    const [from, to] = edge;
    if (typeof from !== "string" || typeof to !== "string" || from.length === 0 || to.length === 0) {
      throw new Error("import edge has an empty endpoint; cannot evaluate the import graph");
    }
    if (!adjacent.has(from)) adjacent.set(from, []);
    if (!adjacent.has(to)) adjacent.set(to, []);
    adjacent.get(from).push(to);
  }
  /** @type {Map<string, number>} */
  const color = new Map();
  /** @type {string[]} */
  const stack = [];
  /**
   * @param {string} node
   * @returns {string[] | null}
   */
  const visit = (node) => {
    color.set(node, 1);
    stack.push(node);
    for (const next of adjacent.get(node) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const start = stack.indexOf(next);
        if (start < 0) {
          throw new Error("cycle walk lost its stack; cannot evaluate the import graph");
        }
        return stack.slice(start).concat(next);
      }
      if (state === 0) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(node, 2);
    return null;
  };
  for (const node of adjacent.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return null;
}

/**
 * @param {ReturnType<typeof compareDeclarations>} result
 * @param {string} sha
 * @returns {string}
 */
export function formatReport(result, sha) {
  const lines = [`base-declarations: ${result.declarationCount}`, `base: ${sha}`];
  if (result.names) {
    for (const name of result.names) lines.push(name);
  }
  if (!result.ok) {
    if (result.missing.length) lines.push(`missing: ${result.missing.join(", ")}`);
    if (result.extra.length) lines.push(`extra: ${result.extra.join(", ")}`);
    for (const item of result.changed) {
      lines.push(`mismatch: ${item.name} ${item.detail}`);
    }
    if (result.bridgeErrors.length) {
      lines.push(`bridge-errors: ${result.bridgeErrors.join(" | ")}`);
    }
    lines.push("NOT OK");
    return lines.join("\n");
  }
  lines.push("ok");
  return lines.join("\n");
}

/**
 * @param {string[]} argv
 * @returns {string}
 */
export function pinnedShaFromArgv(argv) {
  const index = argv.indexOf("--base");
  if (index === -1) {
    throw new Error("pinned base sha is required (--base <40-char sha>)");
  }
  return assertPinnedSha(argv[index + 1]);
}

function main() {
  try {
    const sha = pinnedShaFromArgv(process.argv);
    const repoDir = process.cwd();
    const before = readBeforeFromGit(repoDir, sha);
    const after = loadAfterFiles(repoDir);
    const result = compareDeclarations(before.text, after);
    console.log(formatReport(result, before.sha));
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`CANNOT EVALUATE: ${message}`);
    process.exit(2);
  }
}

if (isMainModule(import.meta.url)) main();
