/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import ts from "typescript";

export function syntaxDiagnostics(file, source) {
  const result = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { noEmit: true, target: ts.ScriptTarget.Latest },
  });
  return result.diagnostics;
}

function parsed(file, source, diagnostics = syntaxDiagnostics) {
  if (typeof source !== "string" || source.length === 0) throw new Error(`cannot parse ${file}: empty source`);
  const found = diagnostics(file, source);
  if (!Array.isArray(found)) throw new Error(`${file}: diagnostic plumbing unavailable`);
  if (found.length) {
    const message = found.map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n")).join("; ");
    throw new Error(`cannot parse ${file}: ${message}`);
  }
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function declarationNames(statement, file) {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)) {
    if (!statement.name) throw new Error(`unsupported unnamed declaration in ${file}`);
    return [statement.name.text];
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => {
      if (!ts.isIdentifier(declaration.name)) throw new Error(`unsupported binding pattern in ${file}`);
      return declaration.name.text;
    });
  }
  return null;
}

function declarationKind(statement) {
  return ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) ? "type" : "value";
}

export function publicSurface(file, source, diagnostics = syntaxDiagnostics) {
  const tree = parsed(file, source, diagnostics);
  const declarations = new Map();
  for (const statement of tree.statements) {
    const names = declarationNames(statement, file);
    if (names) for (const name of names) {
      const kind = declarationKind(statement);
      if (declarations.has(name) && declarations.get(name) !== kind) throw new Error(`${file} declares ${name} as both a value and type`);
      declarations.set(name, kind);
    }
  }

  const all = [], values = [], types = [], seen = new Map();
  const add = (name, kind) => {
    if (seen.has(name)) {
      if (seen.get(name) !== kind) throw new Error(`${file} exports ${name} as both a value and type`);
      return;
    }
    seen.set(name, kind); all.push(name); (kind === "type" ? types : values).push(name);
  };
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) throw new Error(`unsupported export syntax in ${file}`);
      if (statement.exportClause.elements.length === 0) throw new Error(`empty export list in ${file}`);
      for (const element of statement.exportClause.elements) {
        const local = (element.propertyName ?? element.name).text;
        const kind = element.isTypeOnly || statement.isTypeOnly ? "type" : statement.moduleSpecifier ? "value" : declarations.get(local);
        if (!kind) throw new Error(`${file} exports undeclared ${local}`);
        add(element.name.text, kind);
      }
      continue;
    }
    const names = declarationNames(statement, file);
    if (!names) throw new Error(`unsupported top-level syntax in ${file}`);
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) throw new Error(`unsupported default export in ${file}`);
    for (const name of names) add(name, declarationKind(statement));
  }
  if (all.length === 0) throw new Error(`${file} has no exports; cannot evaluate`);
  return { all, values, types };
}

export function importSpecifiers(file, source, diagnostics = syntaxDiagnostics) {
  const found = new Set();
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.add(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
         (ts.isIdentifier(node.expression) && node.expression.text === "require"))) found.add(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(parsed(file, source, diagnostics));
  return [...found].sort();
}
