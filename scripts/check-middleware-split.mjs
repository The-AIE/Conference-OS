#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Verbatim check for the middleware split (The-AIE/Conference-OS#373).
 *
 * Compares top-level declarations in the merge-base `src/middleware.ts`
 * with the declarations now living in `src/middleware.ts` and
 * `src/lib/middleware/*.ts`. Each base declaration must appear exactly
 * once, with the same executable TypeScript tokens. Comments and formatting
 * are ignored. Imports and `export { ... }` re-exports are not declarations.
 * A declaration that is new, missing, duplicated, or edited is a failure.
 *
 * Also locks the top-level `if` and call statements (the Clerk init block
 * and `assertClerkProductionKeys()`). Those are not declarations, and a
 * split that rewrote them would still be a behavior change.
 *
 * Fail closed: a git error, a parse error, an empty declaration set, an
 * unnamed declaration, or a statement kind this script does not classify
 * exits 2. A real difference exits 1. Neither path exits 0.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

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
 */
export function normalizeDeclarationText(text) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    text,
  );
  const tokens = [];
  for (
    let token = scanner.scan();
    token !== ts.SyntaxKind.EndOfFileToken;
    token = scanner.scan()
  ) {
    tokens.push(scanner.getTokenText());
  }
  return tokens.join("\n");
}

/**
 * @param {string} fileName
 * @param {string} source
 * @returns {{ ok: true, declarations: { name: string, kind: string, text: string }[], anchored: { name: string, text: string }[] } | { ok: false, error: string }}
 */
export function parseTopLevel(fileName, source) {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  if (!sf.parseDiagnostics) {
    return {
      ok: false,
      error: `${fileName}: parser did not report diagnostics — cannot evaluate`,
    };
  }
  if (sf.parseDiagnostics.length > 0) {
    const first = sf.parseDiagnostics[0];
    const message =
      typeof first.messageText === "string"
        ? first.messageText
        : first.messageText.messageText;
    return { ok: false, error: `${fileName}: cannot parse (${message})` };
  }

  /** @type {{ name: string, kind: string, text: string }[]} */
  const declarations = [];
  /** @type {{ name: string, text: string }[]} */
  const anchored = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) {
      continue;
    }
    if (ts.isFunctionDeclaration(stmt)) {
      if (!stmt.name) {
        return { ok: false, error: `${fileName}: unnamed function declaration` };
      }
      declarations.push({
        name: stmt.name.text,
        kind: "function",
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      if (stmt.declarationList.declarations.length !== 1) {
        return {
          ok: false,
          error: `${fileName}: multi-declarator statement cannot be compared as one binding`,
        };
      }
      const decl = stmt.declarationList.declarations[0];
      if (!ts.isIdentifier(decl.name)) {
        return {
          ok: false,
          error: `${fileName}: non-identifier binding cannot be named`,
        };
      }
      const flags = stmt.declarationList.flags;
      const kind =
        flags & ts.NodeFlags.Const
          ? "const"
          : flags & ts.NodeFlags.Let
            ? "let"
            : "var";
      declarations.push({
        name: decl.name.text,
        kind,
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isTypeAliasDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "type",
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isInterfaceDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "interface",
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isClassDeclaration(stmt)) {
      if (!stmt.name) {
        return { ok: false, error: `${fileName}: unnamed class declaration` };
      }
      declarations.push({
        name: stmt.name.text,
        kind: "class",
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isEnumDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "enum",
        text: stmt.getText(sf),
      });
      continue;
    }
    if (ts.isExpressionStatement(stmt)) {
      const text = stmt.getText(sf);
      const call = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(text.trim());
      if (!call) {
        return {
          ok: false,
          error: `${fileName}: expression statement is not a plain call (${text.slice(0, 40)})`,
        };
      }
      anchored.push({ name: `call:${call[1]}`, text });
      continue;
    }
    if (ts.isIfStatement(stmt)) {
      const condition = stmt.expression.getText(sf).replace(/\s+/g, " ").trim();
      anchored.push({ name: `if:${condition}`, text: stmt.getText(sf) });
      continue;
    }
    return {
      ok: false,
      error: `${fileName}: unclassified statement ${ts.SyntaxKind[stmt.kind]}`,
    };
  }

  for (const decl of declarations) {
    if (!DECLARATION_KINDS.has(decl.kind)) {
      return { ok: false, error: `${fileName}: bad kind ${decl.kind}` };
    }
  }
  return { ok: true, declarations, anchored };
}

/**
 * @param {string} baseSource
 * @param {{ name: string, source: string }[]} afterFiles
 */
export function evaluateSources(baseSource, afterFiles) {
  const base = parseTopLevel("src/middleware.ts", baseSource);
  if (!base.ok) {
    return { status: "cannot-evaluate", error: base.error, baseCount: 0 };
  }
  if (base.declarations.length === 0) {
    return {
      status: "cannot-evaluate",
      error: "base src/middleware.ts has no top-level declarations",
      baseCount: 0,
    };
  }

  /** @type {{ name: string, kind: string, text: string }[]} */
  const afterDecls = [];
  /** @type {{ name: string, text: string }[]} */
  const afterAnchored = [];
  for (const file of afterFiles) {
    const parsed = parseTopLevel(file.name, file.source);
    if (!parsed.ok) {
      return {
        status: "cannot-evaluate",
        error: parsed.error,
        baseCount: base.declarations.length,
      };
    }
    afterDecls.push(...parsed.declarations);
    afterAnchored.push(...parsed.anchored);
  }
  if (afterDecls.length === 0) {
    return {
      status: "cannot-evaluate",
      error: "after tree has no top-level declarations",
      baseCount: base.declarations.length,
    };
  }

  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, { kind: string, text: string, count: number }>} */
  const afterByName = new Map();
  for (const decl of afterDecls) {
    const prev = afterByName.get(decl.name);
    if (!prev) {
      afterByName.set(decl.name, {
        kind: decl.kind,
        text: decl.text,
        count: 1,
      });
      continue;
    }
    prev.count += 1;
  }
  for (const [name, entry] of afterByName) {
    if (entry.count !== 1) {
      problems.push(`mismatch: ${name} appears ${entry.count} times`);
    }
  }

  /** @type {Set<string>} */
  const baseNames = new Set();
  for (const decl of base.declarations) {
    if (baseNames.has(decl.name)) {
      return {
        status: "cannot-evaluate",
        error: `base declaration ${decl.name} is already duplicated`,
        baseCount: base.declarations.length,
      };
    }
    baseNames.add(decl.name);
    const found = afterByName.get(decl.name);
    if (!found) {
      problems.push(`mismatch: ${decl.name} missing after split`);
      continue;
    }
    if (found.kind !== decl.kind) {
      problems.push(
        `mismatch: ${decl.name} kind ${decl.kind} became ${found.kind}`,
      );
    }
    const left = normalizeDeclarationText(decl.text);
    const right = normalizeDeclarationText(found.text);
    if (left !== right) {
      problems.push(`mismatch: ${decl.name} text differs`);
    }
  }
  for (const name of afterByName.keys()) {
    if (!baseNames.has(name)) {
      problems.push(`mismatch: ${name} is new`);
    }
  }

  const anchorProblems = diffAnchored(base.anchored, afterAnchored);
  if (anchorProblems.error) {
    return {
      status: "cannot-evaluate",
      error: anchorProblems.error,
      baseCount: base.declarations.length,
    };
  }
  problems.push(...anchorProblems.problems);

  return {
    status: problems.length === 0 ? "ok" : "mismatch",
    problems,
    baseCount: base.declarations.length,
    names: base.declarations.map((decl) => decl.name),
  };
}

/**
 * @param {{ name: string, text: string }[]} baseAnchored
 * @param {{ name: string, text: string }[]} afterAnchored
 */
function diffAnchored(baseAnchored, afterAnchored) {
  /** @type {Map<string, string>} */
  const baseMap = new Map();
  for (const stmt of baseAnchored) {
    if (baseMap.has(stmt.name)) {
      return {
        error: `base anchored statement ${stmt.name} is duplicated`,
        problems: [],
      };
    }
    baseMap.set(stmt.name, stmt.text);
  }
  /** @type {Map<string, string>} */
  const afterMap = new Map();
  for (const stmt of afterAnchored) {
    if (afterMap.has(stmt.name)) {
      return {
        error: `anchored statement ${stmt.name} appears more than once`,
        problems: [],
      };
    }
    afterMap.set(stmt.name, stmt.text);
  }
  /** @type {string[]} */
  const problems = [];
  for (const [name, text] of baseMap) {
    const found = afterMap.get(name);
    if (found === undefined) {
      problems.push(`mismatch: ${name} missing after split`);
      continue;
    }
    if (normalizeDeclarationText(text) !== normalizeDeclarationText(found)) {
      problems.push(`mismatch: ${name} text differs`);
    }
  }
  for (const name of afterMap.keys()) {
    if (!baseMap.has(name)) {
      problems.push(`mismatch: ${name} is new`);
    }
  }
  return { error: null, problems };
}

function git(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      cwd: process.cwd(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`git ${args.join(" ")} failed: ${message}`);
  }
}

function loadAfterFiles() {
  const files = [
    {
      name: "src/middleware.ts",
      source: readFileSync("src/middleware.ts", "utf8"),
    },
  ];
  const dir = "src/lib/middleware";
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return files;
    }
    throw new Error(`cannot read ${dir}: ${err instanceof Error ? err.message : err}`);
  }
  const tsFiles = entries.filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts")).sort();
  if (tsFiles.length === 0) {
    throw new Error(`${dir} exists but contains no TypeScript modules`);
  }
  for (const name of tsFiles) {
    const filePath = path.join(dir, name);
    files.push({ name: filePath, source: readFileSync(filePath, "utf8") });
  }
  return files;
}

function main() {
  let result;
  try {
    // --base <sha> pins the comparison (the committed repository test pins the
    // commit the split was cut from); without it, use the merge-base, which is
    // right only while a split PR is open.
    const baseFlag = process.argv.indexOf("--base");
    const baseSha =
      baseFlag !== -1
        ? String(process.argv[baseFlag + 1] ?? "").trim()
        : git(["merge-base", "HEAD", "origin/main"]).trim();
    if (!/^[0-9a-f]{40}$/.test(baseSha)) {
      throw new Error(`base sha is not a full sha: ${JSON.stringify(baseSha)}`);
    }
    const baseSource = git(["show", `${baseSha}:src/middleware.ts`]);
    if (!baseSource.trim()) {
      throw new Error("base src/middleware.ts blob is empty");
    }
    result = evaluateSources(baseSource, loadAfterFiles());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`CANNOT EVALUATE: ${message}`);
    process.exit(2);
  }

  console.log(`base-declarations: ${result.baseCount}`);
  if (result.status === "cannot-evaluate") {
    console.error(`CANNOT EVALUATE: ${result.error}`);
    process.exit(2);
  }
  if (result.names) {
    for (const name of result.names) console.log(name);
  }
  if (result.status === "mismatch") {
    for (const problem of result.problems) console.log(problem);
    process.exit(1);
  }
  console.log("ok");
}

if (isMainModule(import.meta.url)) {
  main();
}
