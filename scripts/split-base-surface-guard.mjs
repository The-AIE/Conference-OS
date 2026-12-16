/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SURFACES = [
  { fixture: "tests/fixtures/split-base-surfaces/data-subject-rights.json", source: "src/lib/data-subject-rights.ts", kind: "exports", sha: "9b00d21f8ccb1622334d1146b2f8059b45c7f120" },
  { fixture: "tests/fixtures/split-base-surfaces/install-updates.json", source: "src/lib/install-updates.ts", kind: "exports", sha: "c0bb334addb01272f5a2cf6b48731c9d8080822a" },
  { fixture: "tests/fixtures/split-base-surfaces/middleware-imports.json", source: "src/middleware.ts", kind: "middleware", sha: "8c007250b21944e6010078c3d650d9173fd84ed2" },
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function pinnedFile(sha, file) {
  return git(["show", `${sha}:${file}`]);
}

function parsed(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const diagnostics = tree.parseDiagnostics ?? [];
  if (diagnostics.length) throw new Error(`cannot parse pinned ${file}`);
  return tree;
}

export function exportSurface(file, source) {
  const all = [], values = [], types = [];
  for (const statement of parsed(file, source).statements) {
    if (!statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    let names = [];
    if (statement.name && ts.isIdentifier(statement.name)) names = [statement.name.text];
    else if (ts.isVariableStatement(statement)) names = statement.declarationList.declarations.flatMap((declaration) => ts.isIdentifier(declaration.name) ? [declaration.name.text] : []);
    const typeOnly = ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement);
    all.push(...names);
    (typeOnly ? types : values).push(...names);
  }
  return { all, values, types };
}

export function importSpecifiers(file, source) {
  const found = new Set();
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.add(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) found.add(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(parsed(file, source));
  return [...found].sort();
}

export function verifySurface(surface, fixture, readPinned = pinnedFile, listPinned = (sha) => git(["ls-tree", "-r", "--name-only", sha, "src/lib/middleware"]).trim().split("\n").filter((name) => name.endsWith(".ts"))) {
  if (fixture.sha !== surface.sha) throw new Error(`${surface.fixture} SHA drifted`);
  if (surface.kind === "exports") {
    const derived = exportSurface(surface.source, readPinned(surface.sha, surface.source));
    for (const key of ["all", "values", "types"]) if (JSON.stringify(fixture[key]) !== JSON.stringify(derived[key])) throw new Error(`${surface.fixture} ${key} drifted from ${surface.sha}`);
    return;
  }
  const files = [surface.source, ...listPinned(surface.sha)];
  const derived = [...new Set(files.flatMap((file) => importSpecifiers(file, readPinned(surface.sha, file))))].sort();
  if (JSON.stringify(fixture.specifiers) !== JSON.stringify(derived)) throw new Error(`${surface.fixture} specifiers drifted from ${surface.sha}`);
}

export function verifySplitBaseSurfaces() {
  for (const surface of SURFACES) {
    const fixture = JSON.parse(readFileSync(path.join(ROOT, surface.fixture), "utf8"));
    verifySurface(surface, fixture);
  }
}

if (isMainModule(import.meta.url)) {
  verifySplitBaseSurfaces();
  console.log("Split-base surface guard passed.");
}
