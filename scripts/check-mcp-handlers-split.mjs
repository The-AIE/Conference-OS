#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parser-based check for the MCP handler split.
 *
 * The caller passes `--base <40-character sha>`. The before text is always
 * `git show <that sha>:src/lib/mcp-tools/handlers.ts`. This script has no
 * merge-base path: after the split merges, a later merge-base is the split
 * itself and would turn main red (#372, #376).
 *
 * Every top-level function, const/let/var, type, interface, class, and enum
 * in the before file must appear exactly once in `handlers.ts` plus
 * `handlers/*.ts`, with identical TypeScript-printer output after removing
 * comments, except for the exact complete-declaration hash pairs below.
 * Imports and `export { Name }` lists are not declarations.
 * `export *` and renamed exports fail closed: their names cannot be checked.
 * The four literal #104 entries below permit the shared track extraction and
 * create_track surface. The extracted update body is derived from the pinned
 * declaration; its existing bounds and all other historical declarations still
 * compare against that blob. Only the selected shared declarations enter the graph.
 * The five #105 hash pairs permit only the complete atomic-rename declarations;
 * they add no declaration names or exports to the allowed surface.
 *
 * A git failure, a parse error, a missing diagnostic list, an empty before
 * file, an unnamed declaration, a multi-declarator statement, a binding
 * pattern, or a statement kind this script does not classify exits 2.
 * A real difference, an import cycle, or a module over 500 lines exits 1.
 * Neither path exits 0.
 *
 * The TypeScript printer removes comments before comparing declarations, so
 * explanatory rewrites preserve the executable comparison. Control comments,
 * including leading and trailing trivia, must retain their text and token attachment.
 * The CLI 500-line cap applies to files under `handlers/`, not to the barrel.
 * The final-state test in check-mcp-handlers-split.test.mjs additionally
 * requires the barrel to be declaration-free and at most 500 lines.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";
import { declarationSourceText, normalizeDeclarationText } from "./source-comment-directive-guard.mjs";
export { normalizeDeclarationText } from "./source-comment-directive-guard.mjs";

export const BARREL_PATH = "src/lib/mcp-tools/handlers.ts";
export const MODULE_DIR = "src/lib/mcp-tools/handlers";
export const MODULE_LINE_CAP = 500;

// #142 and #105: only these complete before/after declarations are accepted.
// Further cache, write, permission, or directive changes still fail closed.
const APPROVED_DECLARATION_EDITS = new Map([
  // #726: couple the existing field table to the client-safe shared type.
  ["SPEAKER_FIELDS", { before: "dd04cd5456345023940c02d7f49c8087042c0a77422ccfc830b94dab89e591e6", after: "e509bb204635f37564bd16c7c1089b9ef1902679a71368106070f6185374c9ea" }],
  // #726: forward the actual patch; scope, writes, audit and exports remain pinned.
  ["updateSpeaker", { before: "300cd86c62b5928537960b4072e6eebe7d6d498b8c9742fed2d5f24c7c0fb49c", after: "4dd25adb53163e4834f2c370407bd1d9c9e0bef4d69c88cd0f101b4415aa45ac" }],
  ["updateSession", { before: "605fc6807364a7582c4a180da3cc959c5f2284159366504cffbfb6c653dc0f07", after: "2a3c38dee26c3e7a90791c7a14954c0f0fb9aad8a18e0b1221a4dbb586120f1a" }],
  // #726: only pass the stored CTA to validation; scope, writes, concurrency and audit remain pinned.
  ["updateEventPageConfigTool", { before: "b39971979ad8f26b4a2c813ac04cc4aa49c19864f1ec35efdb141365fd62ff37", after: "b664262e135e80bd7ec1b8c57eb8699afe93e588efbf32834af023586aa43e08" }],
  // #483: only the event-scoped decision adapter; no new declarations or exports.
  ["setCfpStatus", { before: "369d9be957a38b947ae0e841675ebedd36e4737671b6277587e7f2469a3694a8", after: "51b8dd30bb0faae5a61080ec92698c8462162a06363509ecfa7df3c6c15fa0b2" }],
  // #224: exact shared invalidator success/failure result; paths and rename behavior stay pinned.
  ["revalidateTrackPages", { before: "afde8877c5cb11e2c64b64bc5f8e2793ce7c5d4c28b2cad64051b980bdb8ce05", after: "827a46f47f4c74ceb6cbf560361eaeb01b8316ec864292413a26706489c4e08e" }],
  ["updateEvent", { before: "559f771db1643bcad3abb3f4925d551554e6565538bac7a73b803b76c3ce3ebd", after: "516b08cb2d00f57f833b537beaf695963c434ee22dbbd0ec524778eb8e38e62c" }],
  ["UPDATE_TRACK_KEYS", { before: "936b127f672ccdf7957b11a4a1b4d0737003a7d0da88c16addcbb57e0dc5e3f3", after: "08b8f9a89acba4e1c9ea333fe231a373b69dcd1e6ebd04c8b883852211e55a2b" }],
  ["TrackPatch", { before: "ab497f7e0eed24cbd3496365c3ed742be1deade943803a689732e075e236f5f6", after: "a655728f2b68d0d96147bc91a013f0ab4c55c975dc85354a7288f32b14c1fca5" }],
  ["readTrackPatch", { before: "42ed7b382875f990bddf476dea482581a54844e902aebd5bbf1b8abae0f1f499", after: "4b55e3b4c1287cab91b909a5b6759d3efc4d0fa8195ac8640926bc16bf51a8f5" }],
  ["updateTrack", { before: "af0700f1b93ca84065908034c01c31997b28e2ac918c3360d13a09d94636e4ef", after: "21cae4eecf561b6006ed9fbaf9b98eac5a495c70114196bb5e78acfb8d07785f" }],
]);

const TRACKS_PATH = `${MODULE_DIR}/tracks.ts`;
const TRACK_VALIDATOR_PATH = "src/lib/track-management.ts";
// #104: additive/moved entries, never a replacement for the historical blob.
export const APPROVED_TRACK_ENTRIES = Object.freeze({
  TRACK_MARKETING_DESCRIPTION_MAX: TRACK_VALIDATOR_PATH,
  readTrackPresentation: TRACK_VALIDATOR_PATH,
  createTrack: TRACKS_PATH,
  MCP_TRACK_WRITE_TOOLS: TRACKS_PATH,
});
export const APPROVED_TRACK_EXPORTS = Object.freeze(["createTrack", "MCP_TRACK_WRITE_TOOLS"]);

/** Derive the exact extraction from the pinned update validator, not live code. */
function trackExtraction(baseSource) {
  const tree = ts.createSourceFile(BARREL_PATH, baseSource, ts.ScriptTarget.Latest, true);
  const patch = tree.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "readTrackPatch");
  if (!patch?.body) return null;
  const statements = patch.body.statements;
  const first = statements[2];
  const last = statements.at(-3);
  if (!first || !last) return null;
  const presentation = baseSource.slice(first.getFullStart(), last.end);
  const lengthCheck = "trimmed.length > TRACK_MARKETING_DESCRIPTION_MAX";
  if (!presentation.includes(lengthCheck)) return null;
  return {
    wrapper: normalizeDeclarationText(
      baseSource.slice(patch.getStart(tree), first.getFullStart()) +
      "\n  const patch = readTrackPresentation(params);" +
      baseSource.slice(last.end, patch.end),
    ),
    presentation: normalizeDeclarationText(
      'export function readTrackPresentation(params: Record<string, unknown>, lengthUnit: "utf16" | "codePoints" = "utf16"): TrackPatch {' +
      presentation.replace(lengthCheck, '(lengthUnit === "codePoints" ? [...trimmed].length : trimmed.length) > TRACK_MARKETING_DESCRIPTION_MAX') +
      "\n  return patch;\n}",
    ),
  };
}

const DECLARATION_KINDS = new Set([
  "function",
  "const",
  "let",
  "var",
  "type",
  "interface",
  "class",
  "enum",
]);

/**
 * @param {string} text
 * @param {string} fileName
 * @returns {{ ok: true, lines: number } | { ok: false, error: string }}
 */
export function countLines(text, fileName) {
  if (typeof text !== "string" || text.length === 0) {
    return { ok: false, error: `${fileName} is empty; cannot evaluate the line cap` };
  }
  const newlines = text.split("\n").length - 1;
  const lines = text.endsWith("\n") ? newlines : newlines + 1;
  if (!Number.isInteger(lines) || lines < 1) {
    return { ok: false, error: `${fileName}: line count is not a positive integer` };
  }
  return { ok: true, lines };
}

/**
 * @param {import("typescript").Node} node
 */
function hasModifier(node, kind) {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods && mods.some((mod) => mod.kind === kind);
}

/**
 * @param {import("typescript").SourceFile} sourceFile
 * @param {import("typescript").Node} node
 */
function declarationText(sourceFile, node) {
  return normalizeDeclarationText(declarationSourceText(sourceFile, node));
}

/**
 * @param {import("typescript").ExportDeclaration} statement
 * @param {import("typescript").SourceFile} sourceFile
 * @param {string} fileName
 * @returns {{ ok: true, names: string[] } | { ok: false, error: string }}
 */
function namedExportElements(statement, sourceFile, fileName) {
  if (!statement.exportClause) {
    return {
      ok: false,
      error: `${fileName}: export * has no names to compare; refusing to treat it as a match`,
    };
  }
  if (!ts.isNamedExports(statement.exportClause)) {
    return {
      ok: false,
      error: `${fileName}: unsupported export clause ${statement.exportClause.getText(sourceFile)}`,
    };
  }
  /** @type {string[]} */
  const names = [];
  for (const element of statement.exportClause.elements) {
    if (element.propertyName) {
      return {
        ok: false,
        error: `${fileName}: renamed export ${element.getText(sourceFile)} cannot be compared as the original declaration`,
      };
    }
    names.push(element.name.text);
  }
  if (names.length === 0) {
    return { ok: false, error: `${fileName}: empty export list` };
  }
  return { ok: true, names };
}

/**
 * @param {import("typescript").SourceFile} sourceFile
 * @param {string} fileName
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function assessParseDiagnostics(sourceFile, fileName) {
  const diagnostics = sourceFile.parseDiagnostics;
  if (!Array.isArray(diagnostics)) {
    return {
      ok: false,
      error: `${fileName}: parser did not report diagnostics — cannot evaluate`,
    };
  }
  if (diagnostics.length === 0) return { ok: true };
  const message = diagnostics
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
    .join("; ");
  return { ok: false, error: `${fileName}: cannot parse (${message})` };
}

/**
 * @param {string} fileName
 * @param {string} error
 */
function parseFailure(fileName, error) {
  return {
    ok: false,
    error,
    declarations: [],
    bridges: [],
    reexports: [],
    specifiers: [],
  };
}

/**
 * @param {string} fileName
 * @param {string} source
 */
export function parseTopLevel(fileName, source) {
  if (typeof source !== "string" || source.length === 0) {
    return parseFailure(fileName, `${fileName}: empty source; cannot evaluate`);
  }
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics = assessParseDiagnostics(sourceFile, fileName);
  if (!diagnostics.ok) return parseFailure(fileName, diagnostics.error);

  /** @type {{ name: string, kind: string, text: string, exported: boolean }[]} */
  const declarations = [];
  /** @type {string[]} */
  const bridges = [];
  /** @type {{ name: string, from: string }[]} */
  const reexports = [];
  /** @type {string[]} */
  const exportNames = [];
  const seenExports = new Set();
  const noteExport = (name) => {
    if (seenExports.has(name)) {
      return `${fileName} exports ${name} more than once`;
    }
    seenExports.add(name);
    exportNames.push(name);
    return null;
  };

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    if (ts.isExportAssignment(statement) || hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
      return parseFailure(fileName, `${fileName}: default export is not a named declaration`);
    }
    if (ts.isExportDeclaration(statement)) {
      const named = namedExportElements(statement, sourceFile, fileName);
      if (!named.ok) return parseFailure(fileName, named.error);
      if (statement.moduleSpecifier) {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) {
          return parseFailure(fileName, `${fileName}: non-literal re-export specifier`);
        }
        for (const name of named.names) {
          reexports.push({ name, from: statement.moduleSpecifier.text });
          const duplicate = noteExport(name);
          if (duplicate) return parseFailure(fileName, duplicate);
        }
      } else {
        for (const name of named.names) {
          bridges.push(name);
          const duplicate = noteExport(name);
          if (duplicate) return parseFailure(fileName, duplicate);
        }
      }
      continue;
    }
    if (ts.isFunctionDeclaration(statement)) {
      if (!statement.name) {
        return parseFailure(fileName, `${fileName}: unnamed function declaration`);
      }
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(statement.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: statement.name.text,
        kind: "function",
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      if (statement.declarationList.declarations.length !== 1) {
        return parseFailure(
          fileName,
          `${fileName}: multi-declarator statement cannot be compared as one binding`,
        );
      }
      const decl = statement.declarationList.declarations[0];
      if (!ts.isIdentifier(decl.name)) {
        return parseFailure(fileName, `${fileName}: non-identifier binding cannot be named`);
      }
      const flags = statement.declarationList.flags;
      const kind =
        flags & ts.NodeFlags.Const ? "const" : flags & ts.NodeFlags.Let ? "let" : "var";
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(decl.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: decl.name.text,
        kind,
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    if (ts.isTypeAliasDeclaration(statement)) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(statement.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: statement.name.text,
        kind: "type",
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    if (ts.isInterfaceDeclaration(statement)) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(statement.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: statement.name.text,
        kind: "interface",
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    if (ts.isClassDeclaration(statement)) {
      if (!statement.name) {
        return parseFailure(fileName, `${fileName}: unnamed class declaration`);
      }
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(statement.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: statement.name.text,
        kind: "class",
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    if (ts.isEnumDeclaration(statement)) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported) {
        const duplicate = noteExport(statement.name.text);
        if (duplicate) return parseFailure(fileName, duplicate);
      }
      declarations.push({
        name: statement.name.text,
        kind: "enum",
        text: declarationText(sourceFile, statement),
        exported,
      });
      continue;
    }
    return parseFailure(
      fileName,
      `${fileName}: unclassified statement ${ts.SyntaxKind[statement.kind]}`,
    );
  }

  for (const decl of declarations) {
    if (!DECLARATION_KINDS.has(decl.kind)) {
      return parseFailure(fileName, `${fileName}: bad kind ${decl.kind}`);
    }
  }

  /** @type {string[]} */
  const specifiers = [];
  /** @type {string | null} */
  let specifierError = null;
  const visit = (node) => {
    if (specifierError) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        if (!ts.isStringLiteral(node.moduleSpecifier)) {
          specifierError = `${fileName}: non-literal module specifier`;
          return;
        }
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const expr = node.moduleReference.expression;
      if (!ts.isStringLiteral(expr)) {
        specifierError = `${fileName}: non-literal import =`;
        return;
      }
      specifiers.push(expr.text);
    } else if (ts.isCallExpression(node)) {
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const dynamicRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (dynamicImport || dynamicRequire) {
        const arg = node.arguments[0];
        const label = dynamicImport ? "import()" : "require()";
        if (!arg) {
          specifierError = `${fileName}: ${label} with no specifier; cannot evaluate the import graph`;
          return;
        }
        if (!ts.isStringLiteral(arg)) {
          specifierError = `${fileName}: non-literal ${label}; cannot evaluate the import graph`;
          return;
        }
        specifiers.push(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (specifierError) return parseFailure(fileName, specifierError);

  return { ok: true, declarations, bridges, reexports, specifiers, exportNames };
}

/**
 * Public names of one file, in source order. Does not follow re-exports.
 * A file with no public names fails: an empty list is not a checked surface.
 * @param {string} fileName
 * @param {string} source
 */
export function exportedNamesInOrder(fileName, source) {
  const parsed = parseTopLevel(fileName, source);
  if (!parsed.ok) return { ok: false, error: parsed.error, names: [] };
  if (parsed.exportNames.length === 0) {
    return { ok: false, error: `${fileName}: no public exports; cannot evaluate the export list`, names: [] };
  }
  return { ok: true, names: parsed.exportNames };
}

/**
 * @param {string} beforeText
 * @param {string} afterText
 */
function firstDifference(beforeText, afterText) {
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  const length = Math.max(beforeLines.length, afterLines.length);
  for (let index = 0; index < length; index += 1) {
    if (beforeLines[index] !== afterLines[index]) {
      return `line ${index + 1}: before ${JSON.stringify(beforeLines[index] ?? "<missing>")} after ${JSON.stringify(afterLines[index] ?? "<missing>")}`;
    }
  }
  return "texts differ with no visible line delta";
}

/**
 * @param {string} baseSource
 * @param {{ name: string, source: string }[]} afterFiles
 */
export function evaluateSources(baseSource, afterFiles) {
  if (!Array.isArray(afterFiles) || afterFiles.length === 0) {
    return { status: "cannot-evaluate", error: "no after files; cannot evaluate the split", baseCount: 0, problems: [], names: [] };
  }
  const base = parseTopLevel(BARREL_PATH, baseSource);
  if (!base.ok) {
    return { status: "cannot-evaluate", error: base.error, baseCount: 0, problems: [], names: [] };
  }
  if (base.declarations.length === 0) {
    return {
      status: "cannot-evaluate",
      error: "base handlers.ts has no top-level declarations",
      baseCount: 0,
      problems: [],
      names: [],
    };
  }
  /** @type {Set<string>} */
  const baseNames = new Set();
  for (const decl of base.declarations) {
    if (baseNames.has(decl.name)) {
      return {
        status: "cannot-evaluate",
        error: `base declaration ${decl.name} is already duplicated`,
        baseCount: base.declarations.length,
        problems: [],
        names: [],
      };
    }
    baseNames.add(decl.name);
  }

  /** @type {Map<string, { kind: string, text: string, count: number, file: string }>} */
  const afterByName = new Map();
  for (const file of afterFiles) {
    if (!file || typeof file.name !== "string" || typeof file.source !== "string") {
      return {
        status: "cannot-evaluate",
        error: "after file entry is missing a name or source",
        baseCount: base.declarations.length,
        problems: [],
        names: [],
      };
    }
    const parsed = parseTopLevel(file.name, file.source);
    if (!parsed.ok) {
      return {
        status: "cannot-evaluate",
        error: parsed.error,
        baseCount: base.declarations.length,
        problems: [],
        names: base.declarations.map((decl) => decl.name),
      };
    }
    for (const bridge of parsed.bridges) {
      if (!parsed.declarations.some((decl) => decl.name === bridge)) {
        return {
          status: "cannot-evaluate",
          error: `${file.name} export list names ${bridge}, which is not declared in that file`,
          baseCount: base.declarations.length,
          problems: [],
          names: base.declarations.map((decl) => decl.name),
        };
      }
    }
    for (const decl of parsed.declarations) {
      const prev = afterByName.get(decl.name);
      if (!prev) {
        afterByName.set(decl.name, { kind: decl.kind, text: decl.text, count: 1, file: file.name });
      } else {
        prev.count += 1;
      }
    }
  }

  /** @type {string[]} */
  const problems = [];
  const extraction = trackExtraction(baseSource);
  const presentation = afterByName.get("readTrackPresentation");
  const extracted = extraction && presentation?.count === 1 &&
    presentation.file === APPROVED_TRACK_ENTRIES.readTrackPresentation &&
    presentation.text === extraction.presentation;
  if (presentation && !extracted) problems.push("mismatch: readTrackPresentation is not the pinned validator extraction");
  for (const [name, entry] of afterByName) {
    if (entry.count !== 1) problems.push(`mismatch: ${name} appears ${entry.count} times`);
  }
  for (const decl of base.declarations) {
    const found = afterByName.get(decl.name);
    if (!found) {
      problems.push(`mismatch: ${decl.name} missing after split`);
      continue;
    }
    if (found.count !== 1) continue;
    if (found.kind !== decl.kind) {
      problems.push(`mismatch: ${decl.name} kind ${decl.kind} became ${found.kind}`);
    }
    const approved = APPROVED_DECLARATION_EDITS.get(decl.name);
    const exactEdit = approved &&
      createHash("sha256").update(decl.text).digest("hex") === approved.before &&
      createHash("sha256").update(found.text).digest("hex") === approved.after;
    const expectedText = decl.name === "readTrackPatch" && extracted && found.file === TRACKS_PATH
      ? extraction.wrapper : decl.text;
    if (found.text !== expectedText && !exactEdit) {
      problems.push(`mismatch: ${decl.name} text differs (${found.file}: ${firstDifference(decl.text, found.text)})`);
    }
  }
  for (const name of afterByName.keys()) {
    if (!baseNames.has(name) && afterByName.get(name).file !== APPROVED_TRACK_ENTRIES[name]) {
      problems.push(`mismatch: ${name} is new`);
    }
  }

  return {
    status: problems.length === 0 ? "ok" : "mismatch",
    problems,
    baseCount: base.declarations.length,
    names: base.declarations.map((decl) => decl.name),
  };
}

/**
 * @param {string} fromName
 * @param {string} specifier
 * @param {Set<string>} known
 */
function resolveAmong(fromName, specifier, known) {
  if (!specifier.startsWith(".")) return { kind: "external" };
  const fromDir = path.posix.dirname(fromName);
  let resolved = path.posix.normalize(path.posix.join(fromDir, specifier));
  resolved = resolved.replace(/\.(tsx|ts|jsx|mjs|cjs|js)$/, "");
  const candidates = [`${resolved}.ts`, `${resolved}.tsx`, `${resolved}/index.ts`];
  const hits = candidates.filter((candidate) => known.has(candidate));
  if (hits.length > 1) {
    return { kind: "error", error: `${fromName} specifier ${specifier} matches ${hits.join(", ")}` };
  }
  if (hits.length === 1) return { kind: "edge", target: hits[0] };
  const inside = resolved === "src/lib/mcp-tools/handlers" || resolved.startsWith(`${MODULE_DIR}/`);
  if (inside) {
    return {
      kind: "error",
      error: `${fromName} imports ${JSON.stringify(specifier)}, which does not resolve to a handler module`,
    };
  }
  return { kind: "external" };
}

/**
 * @param {{ name: string, source: string }[]} files
 */
export function importGraph(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, error: "no files; cannot evaluate the import graph", cycles: [], edges: new Map() };
  }
  const known = new Set(files.map((file) => file.name));
  /** @type {Map<string, string[]>} */
  const edges = new Map();
  for (const name of known) edges.set(name, []);
  for (const file of files) {
    const parsed = parseTopLevel(file.name, file.source);
    if (!parsed.ok) return { ok: false, error: parsed.error, cycles: [], edges };
    for (const specifier of parsed.specifiers) {
      const resolved = resolveAmong(file.name, specifier, known);
      if (resolved.kind === "external") continue;
      if (resolved.kind !== "edge") {
        return { ok: false, error: resolved.error, cycles: [], edges };
      }
      edges.get(file.name).push(resolved.target);
    }
  }
  for (const [name, list] of edges) edges.set(name, [...new Set(list)]);
  return { ok: true, edges, cycles: findCycles(edges) };
}

/**
 * @param {Map<string, string[]>} edges
 * @returns {string[]}
 */
export function findCycles(edges) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  /** @type {Map<string, number>} */
  const color = new Map();
  /** @type {string[]} */
  const cycles = [];
  /**
   * @param {string} node
   * @param {string[]} stack
   */
  const visit = (node, stack) => {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      const state = color.get(next) ?? WHITE;
      if (state === GRAY) {
        const start = stack.indexOf(next);
        cycles.push([...stack.slice(start), next].join(" -> "));
      } else if (state === WHITE) {
        visit(next, stack);
      }
    }
    stack.pop();
    color.set(node, BLACK);
  };
  for (const node of edges.keys()) {
    if ((color.get(node) ?? WHITE) === WHITE) visit(node, []);
  }
  return cycles;
}

/**
 * @param {{ name: string, source: string }[]} files
 */
export function checkLayout(files) {
  const graph = importGraph(files);
  if (!graph.ok) return { ok: false, error: graph.error, cycles: [], overCap: [], moduleCount: 0 };
  /** @type {{ name: string, lines: number }[]} */
  const overCap = [];
  let moduleCount = 0;
  for (const file of files) {
    if (!file.name.startsWith(`${MODULE_DIR}/`)) continue;
    moduleCount += 1;
    const counted = countLines(file.source, file.name);
    if (!counted.ok) return { ok: false, error: counted.error, cycles: [], overCap: [], moduleCount };
    if (counted.lines > MODULE_LINE_CAP) overCap.push({ name: file.name, lines: counted.lines });
  }
  return { ok: true, cycles: graph.cycles, overCap, moduleCount };
}

/**
 * Follow a public name to a local declaration. A re-export is not enough.
 * @param {string} fileName
 * @param {string} source
 * @param {string} exportName
 * @param {(fromName: string, specifier: string) => { ok: true, name: string, source: string } | { ok: false, error: string }} read
 * @param {string[]} stack
 */
export function resolveExportName(fileName, source, exportName, read, stack = []) {
  if (stack.includes(fileName)) {
    return { ok: false, error: `export cycle while resolving ${exportName}: ${stack.join(" -> ")} -> ${fileName}` };
  }
  const parsed = parseTopLevel(fileName, source);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const local = parsed.declarations.find((decl) => decl.name === exportName);
  if (local && (local.exported || parsed.bridges.includes(exportName))) return { ok: true, file: fileName };
  if (parsed.bridges.includes(exportName) && !local) {
    return { ok: false, error: `${fileName} bridges ${exportName} but does not declare it` };
  }
  const reexport = parsed.reexports.find((entry) => entry.name === exportName);
  if (!reexport) return { ok: false, error: `${fileName} does not export ${exportName}` };
  const next = read(fileName, reexport.from);
  if (!next.ok) return next;
  return resolveExportName(next.name, next.source, exportName, read, [...stack, fileName]);
}

/**
 * @param {{ name: string, source: string }[]} files
 */
export function readerFromFiles(files) {
  const byName = new Map(files.map((file) => [file.name, file.source]));
  const known = new Set(byName.keys());
  return (fromName, specifier) => {
    const resolved = resolveAmong(fromName, specifier, known);
    if (resolved.kind !== "edge") {
      return {
        ok: false,
        error:
          resolved.error ||
          `${fromName} cannot resolve ${JSON.stringify(specifier)} inside the handler graph`,
      };
    }
    const source = byName.get(resolved.target);
    if (typeof source !== "string") {
      return { ok: false, error: `missing ${resolved.target}` };
    }
    return { ok: true, name: resolved.target, source };
  };
}

/**
 * Every public name on the barrel must resolve to a local declaration.
 * A re-export clause alone is not enough.
 * @param {{ name: string, source: string }[]} files
 */
export function assertBarrelExportsResolve(files) {
  const barrel = files.find((file) => file.name === BARREL_PATH);
  if (!barrel) return { ok: false, error: "barrel is missing from the file set", names: [] };
  const surface = exportedNamesInOrder(barrel.name, barrel.source);
  if (!surface.ok) return { ok: false, error: surface.error, names: [] };
  const read = readerFromFiles(files);
  for (const name of surface.names) {
    const resolved = resolveExportName(barrel.name, barrel.source, name, read);
    if (!resolved.ok) return { ok: false, error: resolved.error, names: surface.names };
  }
  return { ok: true, names: surface.names };
}

/**
 * @param {string} sha
 * @param {(args: string[]) => { code: number, stdout?: string, stderr?: string, error?: string }} runner
 */
export function readPinnedBase(sha, runner) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`base sha is not a 40-character hex sha: ${JSON.stringify(sha)}`);
  }
  const spec = `${sha}:${BARREL_PATH}`;
  const result = runner(["show", spec]);
  if (!result || result.code !== 0) {
    const detail = (result && (result.stderr || result.error || result.stdout)) || "no result";
    throw new Error(`git show ${spec} failed: ${String(detail).trim()}`);
  }
  if (typeof result.stdout !== "string" || result.stdout.length === 0) {
    throw new Error(`git show ${spec} returned empty text`);
  }
  return result.stdout;
}

/**
 * @param {string} [root]
 */
export function loadWorkspaceFiles(root = process.cwd()) {
  const barrelFull = path.join(root, BARREL_PATH);
  let barrelSource;
  try {
    barrelSource = readFileSync(barrelFull, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${BARREL_PATH}: ${message}`);
  }
  if (barrelSource.length === 0) throw new Error(`${BARREL_PATH} is empty; cannot evaluate`);
  /** @type {{ name: string, source: string }[]} */
  const files = [{ name: BARREL_PATH, source: barrelSource }];
  const dir = path.join(root, MODULE_DIR);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return files;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${MODULE_DIR}: ${message}`);
  }
  /** @type {string[]} */
  const names = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      throw new Error(`hidden entry ${entry.name} in ${MODULE_DIR}; refusing to ignore it`);
    }
    if (!entry.isFile()) {
      throw new Error(`${entry.name} in ${MODULE_DIR} is not a file; refusing to ignore nested declarations`);
    }
    if (entry.name.endsWith(".d.ts") || !entry.name.endsWith(".ts")) {
      throw new Error(`unexpected file ${entry.name} in ${MODULE_DIR}; refusing to ignore it`);
    }
    names.push(entry.name);
  }
  names.sort();
  for (const name of names) {
    const rel = `${MODULE_DIR}/${name}`;
    let text;
    try {
      text = readFileSync(path.join(root, rel), "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot read ${rel}: ${message}`);
    }
    if (text.length === 0) throw new Error(`${rel} is empty; cannot evaluate`);
    files.push({ name: rel, source: text });
  }
  // Read only the two approved shared entries and the existing pinned bound.
  // The latter still has to match its historical declaration byte-for-byte
  // after normalization; this is not an allowance for another new name.
  const sharedSource = readFileSync(path.join(root, TRACK_VALIDATOR_PATH), "utf8");
  const shared = parseTopLevel(TRACK_VALIDATOR_PATH, sharedSource);
  if (!shared.ok) throw new Error(shared.error);
  const selected = shared.declarations.filter((decl) =>
    APPROVED_TRACK_ENTRIES[decl.name] === TRACK_VALIDATOR_PATH || decl.name === "TRACK_ORDER_INDEX_MAX",
  );
  // Preserve original text (including directive comments) for all comparisons.
  const tree = ts.createSourceFile(TRACK_VALIDATOR_PATH, sharedSource, ts.ScriptTarget.Latest, true);
  const selectedNames = new Set(selected.map((decl) => decl.name));
  const source = tree.statements.filter((node) => {
    const name = ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.name : node.name;
    return name && ts.isIdentifier(name) && selectedNames.has(name.text);
  }).map((node) => declarationSourceText(tree, node)).join("\n");
  files.push({ name: TRACK_VALIDATOR_PATH, source });
  return files;
}

/**
 * @param {string[]} args
 */
function gitRunner(args) {
  try {
    const stdout = execFileSync("git", args, {
      encoding: "utf8",
      cwd: process.cwd(),
      maxBuffer: 32 * 1024 * 1024,
    });
    return { code: 0, stdout };
  } catch (error) {
    const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    const message = error instanceof Error ? error.message : String(error);
    return { code: 1, stdout: "", stderr: stderr || message, error: message };
  }
}

function main() {
  let result;
  /** @type {{ ok: true, cycles: string[], overCap: { name: string, lines: number }[], moduleCount: number } | { ok: false, error: string }} */
  let layout;
  try {
    const baseFlag = process.argv.indexOf("--base");
    if (baseFlag === -1 || process.argv[baseFlag + 1] === undefined) {
      throw new Error("missing --base <40-character sha>; refusing to guess a base");
    }
    const baseSource = readPinnedBase(process.argv[baseFlag + 1], gitRunner);
    const afterFiles = loadWorkspaceFiles();
    result = evaluateSources(baseSource, afterFiles);
    if (result.status === "ok") {
      layout = checkLayout(afterFiles);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`CANNOT EVALUATE: ${message}`);
    process.exit(2);
  }

  console.log(`base-declarations: ${result.baseCount}`);
  if (result.status === "cannot-evaluate") {
    console.error(`CANNOT EVALUATE: ${result.error}`);
    process.exit(2);
  }
  for (const name of result.names) console.log(name);
  if (result.status === "mismatch") {
    for (const problem of result.problems) console.log(problem);
    process.exit(1);
  }
  if (!layout.ok) {
    console.error(`CANNOT EVALUATE: ${layout.error}`);
    process.exit(2);
  }
  console.log(`handler-modules: ${layout.moduleCount}`);
  if (layout.cycles.length > 0) {
    for (const cycle of layout.cycles) console.log(`cycle: ${cycle}`);
    process.exit(1);
  }
  if (layout.overCap.length > 0) {
    for (const file of layout.overCap) {
      console.log(`line-cap: ${file.name} has ${file.lines} lines (max ${MODULE_LINE_CAP})`);
    }
    process.exit(1);
  }
  console.log("ok");
}

if (isMainModule(import.meta.url)) {
  main();
}
