/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
const source = () => readFileSync("src/lib/data-subject-rights/export-read.ts", "utf8");
const imports: Record<string, readonly string[]> = {
  "./copied-identity": ["COPIED_REGISTRATION_MODELS", "copiedEmailMatches"],
  "@/lib/identity/provider": ["findUserIdsWithVerifiedEmail"],
  "./alias": ["erasureKeyBytes", "isAnonymizedEmail", "isValidSubjectEmail", "normalizeSubjectEmail", "subjectEmailLookupValues"],
  "./coverage": ["coverageRowMatches", "subjectCoverageContext"],
  "./erasure-discovery": ["discoverSubjectRows", "readSubjectRows", "ERASURE_POLICIES", "SubjectRowLimitError"],
  "./email-lookup": ["DATA_SUBJECT_PROCESS_ACTIONS"],
  "./export-fields": ["EXPORT_POLICIES", "validateExportPolicy"],
  "./export-projection": ["projectExportRow"],
  "./subject": ["ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS", "ERASE_DATA_SUBJECT_TX_TIMEOUT_MS"],
};
function guard(text: string) {
  const file = ts.createSourceFile("export-read.ts", text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      const clause = node.importClause, bindings = clause?.namedBindings;
      if (!ts.isStringLiteral(node.moduleSpecifier) || clause?.name || !bindings || !ts.isNamedImports(bindings)) throw new Error("Unapproved collector import");
      for (const item of bindings.elements) if (!item.isTypeOnly && (item.propertyName || !imports[node.moduleSpecifier.text]?.includes(item.name.text))) throw new Error("Unapproved collector import");
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) throw new Error("Unapproved collector re-export");
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw new Error("Dynamic collector import");
    if (ts.isIdentifier(node) && ["eval", "Function", "globalThis", "process", "require"].includes(node.text)) throw new Error("Ambient collector capability");
    const invocation = ts.isCallExpression(node) ? node.expression : ts.isTaggedTemplateExpression(node) ? node.tag : undefined;
    if (invocation && ts.isPropertyAccessExpression(invocation) &&
        ["findMany", "findUnique", "findFirst", "findFirstOrThrow", "findUniqueOrThrow", "count", "aggregate", "groupBy",
          "create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "delete", "deleteMany", "upsert",
          "$queryRaw", "$executeRaw", "$queryRawUnsafe", "$executeRawUnsafe"].includes(invocation.name.text)) throw new Error("Collector bypasses shared reader");
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "$transaction" && node.expression.expression.getText(file) !== "db") throw new Error("Unknown transaction client");
    ts.forEachChild(node, visit);
  };
  visit(file);
}
it("keeps collector imports closed and all source reads behind the shared reader", () => guard(source()));
it.each(Object.entries(imports).flatMap(([module, names]) => names.map(name => ({ module, name }))))("permits only reviewed $name from $module", ({ module, name }) => {
  expect(() => guard(`import { ${name} } from '${module}';`)).not.toThrow();
  expect(() => guard(`import { unapproved } from '${module}';`)).toThrow("Unapproved collector import");
});
it.each([
  "import { applyErasureDelta } from './erasure-adapters';", "import { db } from '@/lib/db';",
  "import { createErasureRequest } from './requests';", "import { log } from '@/lib/logger';",
  "import { readSubjectRows as alias } from './erasure-discovery';",
])("rejects an unreviewed collector capability: %s", statement => expect(() => guard(source() + statement)).toThrow("Unapproved collector import"));
it.each([
  "tx.registration.findMany({});", "db.registration.findMany({});", "tx.registration.findUnique({});",
  "tx.registration.findFirst({});", "tx.registration.findFirstOrThrow({});", "tx.registration.findUniqueOrThrow({});",
  "tx.registration.count({});", "tx.registration.aggregate({});", "tx.registration.groupBy({});",
  "tx.registration.create({});", "tx.registration.createMany({});", "tx.registration.createManyAndReturn({});",
  "tx.registration.update({});", "tx.registration.updateMany({});", "tx.registration.updateManyAndReturn({});",
  "tx.registration.upsert({});", "tx.registration.delete({});", "tx.registration.deleteMany({});",
  "tx.$queryRaw(query);", "tx.$queryRawUnsafe(query);", "tx.$executeRaw(query);", "tx.$executeRawUnsafe(query);",
  "tx.$queryRaw`SELECT 1`;", "tx.$executeRaw`SELECT 1`;",
])("rejects a collector query outside the shared reader: %s", statement => {
  expect(() => guard(source() + statement)).toThrow("Collector bypasses shared reader");
});
