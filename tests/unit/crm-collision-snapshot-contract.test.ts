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
  "safeParseCrmCollisionSnapshot", "CRM_COLLISION_SNAPSHOT_SELECT", "crmCollisionSnapshotFingerprint", "crmCollisionSnapshotWhere",
  "checkCrmCollisionSnapshotFreshness", "validateCrmCollisionReviewToken", "CrmCollisionSnapshot", "CrmCollisionReviewToken", "SNAPSHOT_VERSION", "CRM_COLLISION_UNUSABLE",
]);
function scanAuthorities(sources: Map<string, string>) {
  const options: ts.CompilerOptions = {
    noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: ".", paths: { "@/*": ["src/*"] },
  };
  const files = new Map([...sources].map(([name, source]) => [resolve(name), source]));
  const directories = new Set<string>();
  for (const name of files.keys()) {
    for (let directory = dirname(name); !directories.has(directory); directory = dirname(directory)) directories.add(directory);
  }
  const host = ts.createCompilerHost(options);
  host.fileExists = name => files.has(resolve(name));
  host.directoryExists = name => directories.has(resolve(name));
  host.readFile = name => files.get(resolve(name));
  const program = ts.createProgram([...files.keys()], options, host);
  const checker = program.getTypeChecker();
  const result = new Map<string, string[]>();
  const canonical = (symbol: ts.Symbol | undefined) => symbol?.declarations?.some(
    declaration => resolve(declaration.getSourceFile().fileName) === resolve(path),
  ) ?? false;
  function unwrap(expression: ts.Expression): ts.Expression {
    while (true) {
      if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
          ts.isTypeAssertionExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)) {
        expression = expression.expression;
      } else if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken) {
        expression = expression.right;
      } else return expression;
    }
  }
  function expressionSymbol(expression: ts.Expression): ts.Symbol | undefined {
    const node = unwrap(expression);
    if (ts.isElementAccessExpression(node)) {
      const key = checker.getTypeAtLocation(node.argumentExpression);
      if (key.isStringLiteral()) return checker.getPropertyOfType(checker.getTypeAtLocation(node.expression), key.value);
    }
    return checker.getSymbolAtLocation(node);
  }
  function helper(symbol: ts.Symbol | undefined, canonicalOnly = false, seen = new Set<ts.Symbol>()): boolean {
    if (!symbol || seen.has(symbol)) return false;
    seen.add(symbol);
    if (helpers.has(symbol.name) && (!canonicalOnly || canonical(symbol))) return true;
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)) {
        const imported = (declaration.propertyName ?? declaration.name).text;
        if (!canonicalOnly && (helpers.has(declaration.name.text) || helpers.has(imported))) return true;
        const parent = declaration.parent.parent;
        const moduleSpecifier = ts.isExportDeclaration(parent) ? parent.moduleSpecifier :
          ts.isImportClause(parent) && ts.isImportDeclaration(parent.parent) ? parent.parent.moduleSpecifier : undefined;
        if (moduleSpecifier) {
          const moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
          if (moduleSymbol && helper(checker.getExportsOfModule(moduleSymbol).find(exported => exported.name === imported), canonicalOnly, seen)) return true;
        } else if (ts.isExportSpecifier(declaration) && helper(checker.getExportSpecifierLocalTargetSymbol(declaration), canonicalOnly, seen)) return true;
      }
    }
    if (symbol.flags & ts.SymbolFlags.Alias) return helper(checker.getAliasedSymbol(symbol), canonicalOnly, seen);
    return symbol.declarations?.some(declaration =>
      ts.isVariableDeclaration(declaration) && !!declaration.initializer &&
      helper(expressionSymbol(declaration.initializer), canonicalOnly, seen),
    ) ?? false;
  }
  for (const file of program.getSourceFiles()) {
    const problems: string[] = [];
    result.set(resolve(file.fileName), problems);
    if (resolve(file.fileName) === resolve(path)) continue;
    const moduleSymbol = checker.getSymbolAtLocation(file);
    // Resolve exported bindings, including star exports and aliases, through the checker.
    if (moduleSymbol && checker.getExportsOfModule(moduleSymbol).some(symbol => helper(symbol))) problems.push("helper export");
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node)) {
        const moduleSymbol = checker.getSymbolAtLocation(node.moduleSpecifier);
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const field of bindings.elements) {
            if ((helpers.has(field.name.text) || helpers.has((field.propertyName ?? field.name).text) ||
                helper(checker.getSymbolAtLocation(field.name))) && !canonical(moduleSymbol)) problems.push("alternate import");
          }
        } else if (bindings && ts.isNamespaceImport(bindings) && canonical(moduleSymbol)) problems.push("non-explicit import");
      }
      if (ts.isExportDeclaration(node)) {
        // Unresolved imports still fail closed by their public or imported identity.
        if (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.some(
          field => helpers.has(field.name.text) || helpers.has((field.propertyName ?? field.name).text),
        )) problems.push("helper re-export");
        if (node.moduleSpecifier && canonical(checker.getSymbolAtLocation(node.moduleSpecifier))) problems.push("re-export");
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = node.arguments[0] && unwrap(node.arguments[0]);
        // TS does not bind a wrapped import argument as a module specifier.
        const resolved = specifier && ts.isStringLiteralLike(specifier)
          ? ts.resolveModuleName(specifier.text, file.fileName, options, host).resolvedModule : undefined;
        const importedFile = resolved && program.getSourceFile(resolved.resolvedFileName);
        const moduleSymbol = specifier && (checker.getSymbolAtLocation(specifier) ||
          (importedFile && checker.getSymbolAtLocation(importedFile)));
        if (moduleSymbol && (canonical(moduleSymbol) || checker.getExportsOfModule(moduleSymbol).some(symbol => helper(symbol)))) problems.push("dynamic helper import");
      }
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          helper(expressionSymbol(node), true)) problems.push("non-explicit helper access");
      if (ts.isVariableDeclaration(node) && node.initializer && helper(expressionSymbol(node.initializer), true)) {
        problems.push("local helper alias");
      }
      if (ts.isCallExpression(node)) {
        const callee = unwrap(node.expression);
        const symbol = expressionSymbol(callee);
        if (ts.isIdentifier(callee) && symbol?.declarations?.some(ts.isVariableDeclaration) && helper(symbol, true)) {
          problems.push("aliased helper call");
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return result;
}
function authorityProblems(name: string, source: string, fixtures: Record<string, string> = {}) {
  const sources = new Map(Object.entries(fixtures));
  sources.set(path, [...helpers].map(name => `export const ${name} = () => undefined;`).join("\n"));
  sources.set(name, source);
  return scanAuthorities(sources).get(resolve(name)) ?? [];
}
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(name) : /\.[cm]?[jt]sx?$/.test(name) ? [name] : [];
  });
}
it("keeps collision-snapshot the only export and import authority for snapshot helpers", () => {
  const sources = new Map(sourceFiles("src").map(name => [name, readFileSync(name, "utf8")]));
  for (const [name, problems] of scanAuthorities(sources)) expect(problems, name).toEqual([]);
}, 120_000);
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
    ]) expect(authorityProblems(name, source, {
      "src/lib/crm/local-core.ts": 'export { crmCollisionSnapshotFingerprint } from "@/lib/crm/collision-snapshot";',
    }).length).toBeGreaterThan(0);
    expect(authorityProblems(name, 'import { crmCollisionSnapshotFingerprint } from "@/lib/crm/collision-snapshot";')).toEqual([]);
  }
});
const guidanceRequirements = [
  /collision decision is refused, reload the queue/i,
  /compare the details again before accepting, rejecting, or skipping/i,
  /read-only \*\*Needs repair\*\* count shows stored collisions whose details need repair/i,
  /cannot be accepted, rejected, or skipped through the normal queue until repaired/i,
  /count does not change their status, and other collisions remain reviewable/i,
  /operational support team through \*\*Outreach → Support\*\*, using the appropriate queue/i,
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
  for (const phrase of ["collision decision is refused", "read-only **Needs repair**", "normal queue", "Outreach → Support"]) {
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
    host.readFile = file => file.endsWith(path) ? source + `
const fixture: CrmCollisionSnapshot = {
  incomingEmail: "", incomingFirstName: null, incomingLastName: null,
  incomingCompanyName: null, incomingJobTitle: null, incomingPhone: null, incomingEventId: null,
  incomingTags: [], incomingRoleHints: [], existingFirstName: null, existingLastName: null,
  source: "", sourceLabel: null,
};` : read(file);
    const program = ts.createProgram([path], options, host);
    expect(program.getSyntacticDiagnostics()).toEqual([]);
    return program.getSemanticDiagnostics(program.getSourceFile(path)).map(d => ts.flattenDiagnosticMessageText(d.messageText, " "));
  }
  expect(errors(original)).toEqual([]);
  function selection(source: string, change: string) {
    return source.replace("= z.record(snapshotSchema.keyof()", "= { ...z.record(snapshotSchema.keyof()")
      .replace(") satisfies { [Field", `), ${change} } satisfies { [Field`);
  }
  for (const mutated of [
    selection(original, "id: true"), selection(original, "incomingEmail: undefined"),
    original.replace("...snapshot,", "...snapshot, id: 'extra',"),
    original.replace("...snapshot,", "...snapshot, incomingEmail: undefined,"),
    original.replace("incomingEmail: z.string(),", "incomingEmail: z.string(), id: z.string(),"),
    original.replace("incomingEmail: z.string(),", ""),
    original.replace("incomingTags: exactList,", "incomingTags: z.string(),"),
    original.replace("incomingEmail: z.string(),", "incomingEmail: z.number(),"),
  ]) {
    expect(mutated).not.toBe(original);
    expect(errors(mutated).length).toBeGreaterThan(0);
  }
}, 120_000);

it("rejects canonical identities through exported aliases and dynamic computed namespaces", () => {
  for (const source of [
    'export { localFingerprint as crmCollisionSnapshotFingerprint } from "./other";',
    'export { localVersion as SNAPSHOT_VERSION } from "./other";',
    'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; const assigned = token; export { assigned };',
    'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; const assigned = token; export const published = assigned;',
    'const core = await import("./nested/other"); core["crmCollisionSnapshotFingerprint"](row);',
    '(await import("./nested/other"))["crmCollisionSnapshotFingerprint"](row);',
    'import * as core from "./nested/other"; const key = "crmCollisionSnapshotFingerprint"; core[key](row);',
  ]) expect(authorityProblems("src/lib/crm/nested/barrel.ts", source, {
    // Property access must have a resolved canonical binding, not just a helper-shaped name.
    "src/lib/crm/nested/nested/other.ts": 'export { crmCollisionSnapshotFingerprint } from "@/lib/crm/collision-snapshot";',
  }), source).not.toEqual([]);
});

it("resolves renamed re-export bindings and dynamic modules without matching source text", () => {
  const fixtures = {
    "src/lib/crm/nested/other.ts": 'const localFingerprint = () => "alternate"; export { localFingerprint as crmCollisionSnapshotFingerprint };',
    "src/lib/crm/nested/bridge.ts": 'export { crmCollisionSnapshotFingerprint as hidden } from "./other";',
  };
  for (const source of [
    'export { hidden as published } from "./bridge";',
    'import { hidden as local } from "./bridge"; export { local as published };',
    'export * from "./bridge";',
    'const moduleSymbol = await import("./bridge");',
    'import { hidden as local } from "./bridge"; const assigned = local; export { assigned };',
  ]) expect(authorityProblems("src/lib/crm/nested/barrel.ts", source, fixtures), source).not.toEqual([]);
  expect(authorityProblems("src/lib/crm/nested/barrel.ts", 'export { ordinary } from "./other";', {
    "src/lib/crm/nested/other.ts": 'export const ordinary = "collision-snapshot";',
  })).toEqual([]);
});

it("declares each snapshot field once for validation selection fingerprint and predicate", () => {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  let declarations = 0;
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "incomingEmail") declarations++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(declarations).toBe(1);
});


it("rejects wrapped helper initializers and their two-file consumers", () => {
  for (const expression of ["token as typeof token", "token satisfies Function", "token!", "(token)", "(0, token)", "((token as typeof token)!)"]) {
    const wrapper = 'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; export const published = ' + expression + ';';
    const name = "src/lib/crm/nested/wrapper.ts";
    expect(authorityProblems(name, wrapper), expression).not.toEqual([]);
    expect(authorityProblems("src/lib/crm/nested/consumer.ts", 'import { published } from "./wrapper"; published(row);', { [name]: wrapper }), expression).not.toEqual([]);
  }
});
it("resolves renamed namespace element access and wrapped dynamic import specifiers", () => {
  const fixtures = {
    "src/lib/crm/nested/bridge.ts": 'export { crmCollisionSnapshotFingerprint as hidden } from "@/lib/crm/collision-snapshot";',
  };
  for (const source of [
    'import * as bridge from "./bridge"; bridge["hidden"](row);',
    'import * as bridge from "./bridge"; const key = "hidden"; bridge[key](row);',
    'await import(("./bridge"));',
  ]) expect(authorityProblems("src/lib/crm/nested/consumer.ts", source, fixtures), source).not.toEqual([]);
});

it("allows unrelated helper property names while resolving canonical computed access", () => {
  const name = "src/lib/crm/nested/consumer.ts";
  expect(authorityProblems(name, 'const row = { CRM_COLLISION_UNUSABLE: "local message" }; row.CRM_COLLISION_UNUSABLE; row["CRM_COLLISION_UNUSABLE"];')).toEqual([]);
  expect(authorityProblems(name, 'import * as bridge from "./bridge"; const key = "hidden"; bridge[key](row);', {
    "src/lib/crm/nested/bridge.ts": 'export { crmCollisionSnapshotFingerprint as hidden } from "@/lib/crm/collision-snapshot";',
  })).toContain("non-explicit helper access");
});

it("rejects comma-wrapped local helper aliases and nested wrappers while permitting direct use", () => {
  const name = "src/lib/crm/nested/consumer.ts";
  const imported = 'import { crmCollisionSnapshotFingerprint as token } from "@/lib/crm/collision-snapshot"; ';
  expect(authorityProblems(name, imported + 'token(row);')).toEqual([]);
  for (const expression of ["(0, token)", "(((0, token) as typeof token)!)", "((0, (token satisfies Function)))"]) {
    expect(authorityProblems(name, imported + `const assigned = ${expression}; assigned(row);`), expression).toContain("local helper alias");
    expect(authorityProblems(name, imported + `const assigned = ${expression}; const nested = assigned; nested(row);`), expression).toContain("aliased helper call");
  }
});

it("parses the snapshot schema once without codec round trips", () => {
  function schemaCalls(source: string) {
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const calls: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const receiver = node.expression.expression.getText(file);
        if (receiver === "snapshotSchema" || (receiver === "z" && ["encode", "decode", "codec"].includes(node.expression.name.text))) {
          if (node.expression.name.text !== "keyof") calls.push(node.expression.getText(file));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    return calls;
  }
  const source = readFileSync(path, "utf8");
  expect(schemaCalls(source)).toEqual(["snapshotSchema.safeParse"]);
  expect(schemaCalls(source + "snapshotSchema.parse(snapshot);")).not.toEqual(["snapshotSchema.safeParse"]);
  expect(schemaCalls(source + "z.encode(snapshotSchema, snapshot);")).not.toEqual(["snapshotSchema.safeParse"]);
});

it("rejects alternate safe snapshot parser authorities", () => {
  expect(authorityProblems("src/lib/crm/nested/parser.ts", 'export { safeParseCrmCollisionSnapshot as parse } from "@/lib/crm/collision-snapshot";')).toContain("helper re-export");
  expect(authorityProblems("src/lib/crm/nested/parser.ts", 'import { safeParseCrmCollisionSnapshot } from "./other";')).toContain("alternate import");
});
