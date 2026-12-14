/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from "node:fs";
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

it("keeps collision-snapshot the only export and import authority for snapshot helpers", () => {
  const helpers = new Set(["CRM_COLLISION_SNAPSHOT_SELECT", "crmCollisionSnapshotFingerprint", "crmCollisionSnapshotWhere", "checkCrmCollisionSnapshotFreshness"]);
  for (const name of readdirSync("src/lib/crm").filter(name => name.endsWith(".ts"))) {
    if (name === "collision-snapshot.ts") continue;
    const source = readFileSync(`src/lib/crm/${name}`, "utf8");
    const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
    for (const node of file.statements) {
      if (ts.isExportDeclaration(node)) {
        expect((node.moduleSpecifier?.getText(file) ?? "")).not.toMatch(/collision-snapshot/);
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const field of node.exportClause.elements) expect(helpers.has((field.propertyName ?? field.name).text)).toBe(false);
        }
      }
      if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const field of node.importClause.namedBindings.elements) {
          if (helpers.has((field.propertyName ?? field.name).text)) {
            expect(node.moduleSpecifier.getText(file)).toMatch(/[/]collision-snapshot["']$/);
          }
        }
      }
    }
  }
});

it("pins the complete collision reload guidance", () => {
  expect(readFileSync("docs/user/crm-partners-support-how-to.md", "utf8")).toContain(
    "If the stored collision details change while you review them, refresh the queue\n" +
    "before deciding again. The review screen sends an opaque freshness fingerprint;\n" +
    "the stored incoming event ID is kept on the server.\n" +
    "If a collision review was loaded before the freshness-token update, reload the\n" +
    "queue before accepting, rejecting, or skipping. Older review tokens are refused\n" +
    "even when the collision details have not changed.",
  );
});
