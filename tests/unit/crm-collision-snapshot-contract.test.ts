/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const path = "src/lib/crm/collision-snapshot.ts";
function uncheckedBuilders(source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) ||
        (ts.isCallExpression(node) && node.expression.getText(file) === "Object.fromEntries")) {
      problems.push(node.getText(file));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return problems;
}

it("keeps snapshot selection and predicates compiler checked without dictionary or cast builders", () => {
  expect(uncheckedBuilders(readFileSync(path, "utf8"))).toEqual([]);
  expect(uncheckedBuilders("const where = Object.fromEntries(entries);")).toHaveLength(1);
  expect(uncheckedBuilders("const where = value as Prisma.CrmContactCollisionWhereInput;")).toHaveLength(1);
  expect(uncheckedBuilders("const where = <Prisma.CrmContactCollisionWhereInput>value;")).toHaveLength(1);
});

const helpers = new Set([
  "CRM_COLLISION_SNAPSHOT_SELECT", "crmCollisionSnapshotFingerprint", "crmCollisionSnapshotWhere",
  "checkCrmCollisionSnapshotFreshness", "validateCrmCollisionReviewToken", "CrmCollisionSnapshot",
]);
function authorityProblems(name: string, source: string): string[] {
  if (resolve(name) === resolve(path)) return [];
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const aliases = new Set(helpers);
  const imports = new Map<string, string>();
  const canonical = (specifier: string) =>
    (specifier === "@/lib/crm/collision-snapshot" || specifier === "./collision-snapshot") &&
    resolve(specifier.startsWith("@/") ? "src/" + specifier.slice(2) : dirname(name) + "/" + specifier) === resolve(path.slice(0, -3));
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const field of bindings.elements) {
          imports.set(field.name.text, specifier);
          if (helpers.has((field.propertyName ?? field.name).text)) {
            aliases.add(field.name.text);
            if (!canonical(specifier)) problems.push("alternate import");
          }
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, specifier);
        if (specifier.includes("collision-snapshot")) problems.push("non-explicit import");
      }
      if (specifier.includes("collision-snapshot") && !canonical(specifier)) problems.push("alternate module");
    }
  }
  function visit(node: ts.Node) {
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier?.getText(file).includes("collision-snapshot")) problems.push("re-export");
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const field of node.exportClause.elements) {
          if (aliases.has((field.propertyName ?? field.name).text)) problems.push("helper re-export");
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) && helpers.has(node.name.text)) {
      if (!canonical(imports.get(node.expression.getText(file)) ?? "")) problems.push("alternate namespace import");
    }
    if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isFunctionDeclaration(node) && node.name && helpers.has(node.name.text)) problems.push("duplicate authority");
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (aliases.has(declaration.name.getText(file)) || (declaration.initializer && aliases.has(declaration.initializer.getText(file)))) problems.push("exported helper alias");
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return problems;
}
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(name) : /\.[cm]?[jt]sx?$/.test(name) ? [name] : [];
  });
}
it("keeps collision-snapshot the only export and import authority for snapshot helpers", () => {
  for (const name of sourceFiles("src")) {
    expect(authorityProblems(name, readFileSync(name, "utf8")), name).toEqual([]);
  }
});
it("rejects re-exports and alternate imports from nested CRM and app modules", () => {
  for (const name of ["src/lib/crm/nested/barrel.ts", "src/app/review/page.tsx"]) {
    for (const source of [
      'export * from "@/lib/crm/collision-snapshot";',
      'export { crmCollisionSnapshotFingerprint as renamed } from "@/lib/crm/collision-snapshot";',
      'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; export { token };',
      'import { crmCollisionSnapshotFingerprint } from "@/lib/crm/local-core";',
      'import { crmCollisionSnapshotFingerprint } from "./collision-snapshot";',
      'import * as core from "@/lib/crm/local-core"; core.crmCollisionSnapshotFingerprint(row);',
      'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; export const another = token;',
    ]) expect(authorityProblems(name, source).length).toBeGreaterThan(0);
    expect(authorityProblems(name, 'import { crmCollisionSnapshotFingerprint } from "@/lib/crm/collision-snapshot";')).toEqual([]);
  }
});
const guidanceRequirements = [
  /stored collision details change[^.]*refresh the queue before deciding again/i,
  /opaque freshness fingerprint/i,
  /stored incoming event ID is kept on the server/i,
  /before the freshness-token update[^.]*reload the queue before accepting, rejecting, or skipping/i,
  /older review tokens are refused even when the collision details have not changed/i,
  /v2[^.]*exact scalar values[^.]*null[^.]*empty strings[^.]*list order[^.]*duplicate list values/i,
];
function missingGuidance(text: string) {
  const normalized = text.replace(/\s+/g, " ");
  return guidanceRequirements.filter(requirement => !requirement.test(normalized));
}
it("pins the complete collision reload guidance", () => {
  const guide = readFileSync("docs/user/crm-partners-support-how-to.md", "utf8");
  expect(missingGuidance(guide)).toEqual([]);
  expect(missingGuidance(guide.replace(/\s+/g, "\n"))).toEqual([]);
  expect(missingGuidance("Unrelated editorial introduction. " + guide)).toEqual([]);
  for (const phrase of ["Older review tokens are refused", "exact scalar values", "duplicate list values"]) {
    expect(missingGuidance(guide.replace(phrase, "removed")).length).toBeGreaterThan(0);
  }
});

it("rejects additions and omissions in every field consumer at compile time", () => {
  const original = readFileSync(path, "utf8");
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: ".", paths: { "@/*": ["src/*"], "@prisma/client": ["src/shims/prisma-client.ts"] }, esModuleInterop: true,
  };
  function errors(source: string) {
    const host = ts.createCompilerHost(options);
    const read = host.readFile;
    host.readFile = file => file.endsWith(path) ? source : read(file);
    const program = ts.createProgram([path], options, host);
    return program.getSemanticDiagnostics(program.getSourceFile(path)).map(d => ts.flattenDiagnosticMessageText(d.messageText, " "));
  }
  expect(errors(original)).toEqual([]);
  for (const [before, after] of [
    ["incomingEmail: true,", "incomingEmail: true, id: true,"],
    ["incomingEmail: true,", ""],
    ["incomingEmail: snapshot.incomingEmail,", "incomingEmail: snapshot.incomingEmail, id: snapshot.incomingEmail,"],
    ["incomingEmail: snapshot.incomingEmail,", ""],
    ["incomingEmail: z.string(),", "incomingEmail: z.string(), id: z.string(),"],
    ["incomingEmail: z.string(),", ""],
  ]) {
    expect(original.includes(before)).toBe(true);
    expect(errors(original.replace(before, after)).length, before + " -> " + after).toBeGreaterThan(0);
  }
}, 120_000);
