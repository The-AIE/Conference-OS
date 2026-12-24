/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { PRIMARY_MODELS } from "@/lib/data-subject-rights/primary-models";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
const specs = [...PRIMARY_MODELS, ...COVERAGE_MODELS];
const sources = () => Object.fromEntries(["erasure-discovery", "erasure-pass", "erasure-adapters", "coverage", "copied-identity"].map(name => [name, readFileSync(`src/lib/data-subject-rights/${name}.ts`, "utf8")]));
const imports: Record<string, Record<string, string[]>> = {
 "copied-identity": { "./paged-scan": ["readAll"], "./alias": ["isAnonymizedEmail", "subjectEmailLookupValues", "parseErasedAlias", "derivedErasedAlias", "volunteerErasedAlias"], "./redact": ["emailValueMatches"] },
 "erasure-discovery": { "./paged-scan": ["readAll"], "./copied-identity": ["readContactRegistrations", "parentIdentityEmail", "copiedEmailMatches"], "node:util": ["isDeepStrictEqual"], "./alias": ["discoverLedgerIds", "subjectLedgerKey"], "./coverage": ["coverageRowMatches", "contactOwnsDependents", "harvestSubjectCoverage", "subjectCoverageContext"], "./coverage-models": ["COVERAGE_MODELS"], "./primary-models": ["PRIMARY_MODELS"], "./email-lookup": ["DATA_SUBJECT_PROCESS_ACTIONS", "findReceiptIds"], "./receipts": ["canonicalReceiptDelta"], "./erasure-plan": ["planErasure"], "./erasure-adapters": ["readErasureRows"], "./subject": ["VolunteerWaiverErasureManualReviewError"] },
 "erasure-pass": { "./alias": ["PHONE_ONLY_RETENTION_NOTE", "accountErasureKey", "isAnonymizedEmail", "rewriteDiscoveredLedger", "subjectLedgerKey"], "./requests": ["assertErasureClaim", "progressErasureRequest"], "./receipts": ["ERASURE_PROCESS_ACTION", "processReceipt"], "./subject": ["runErasureTransaction"], "./erasure-discovery": ["ERASURE_POLICIES", "erasureRowCount", "inspectErasureObservation"], "./erasure-adapters": ["applyErasureDelta"] },
 "erasure-adapters": { "@/lib/sponsor-membership-write": ["releaseSponsorMemberships"], "./primary-models": ["PRIMARY_MODELS"], "./coverage-models": ["COVERAGE_MODELS"], "./erasure-plan": ["ERASURE_TOKEN"], "./alias": ["freshErasedCapability"] },
 coverage: { "./paged-scan": ["readAll"], "./copied-identity": ["COPIED_REGISTRATION_MODELS", "copiedEmailMatches"], "./alias": ["erasureKeyBytes", "isAnonymizedEmail", "volunteerErasedAlias", "normalizeSubjectEmail", "subjectEmailLookupValues"], "./coverage-models": ["COVERAGE_MODELS"], "./email-lookup": ["DATA_SUBJECT_PROCESS_ACTIONS", "findIdsByLowerEmail", "findIdsByLowerPrefix", "findReceiptIds"], "./redact": ["emailValueMatches", "rewriteReceiptEmails"], "./phone-lookup": ["findIdsByPhone", "phoneValueMatches", "subjectPhoneDigits", "phoneDigitVariants"] },
};
function guard(files: Record<string, string>) {
 const readers: string[] = [], writers: string[] = [];
 for (const [name, text] of Object.entries(files)) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
   if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
    const clause = node.importClause, bindings = clause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || clause?.name || !ts.isStringLiteral(node.moduleSpecifier)) throw new Error("Unapproved import");
    for (const item of bindings.elements) if (!item.isTypeOnly && (item.propertyName || !imports[name]?.[node.moduleSpecifier.text]?.includes(item.name.text))) throw new Error("Unapproved import");
   }
   if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) throw new Error("Unapproved re-export");
   if (ts.isIdentifier(node) && ["eval", "Function", "globalThis", "process", "require", "Reflect", "constructor"].includes(node.text)) throw new Error("Ambient capability");
   if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw new Error("Dynamic import");
   if (ts.isPropertyAccessExpression(node) && ["create", "update", "updateMany", "delete", "deleteMany", "upsert", "$executeRaw", "$queryRawUnsafe"].includes(node.name.text) && ["coverage", "erasure-discovery", "copied-identity"].includes(name)) throw new Error("Read-only mutation");
   if (name !== "coverage" && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
       ["findMany", "findUnique", "create", "update", "updateMany", "delete", "deleteMany", "upsert", "$executeRaw"].includes(node.expression.name.text)) {
    const receiver = node.expression.expression;
    if (!ts.isPropertyAccessExpression(receiver) || !ts.isIdentifier(receiver.expression) || !["db", "tx"].includes(receiver.expression.text)) throw new Error("Unknown database receiver");
   }
   if (name !== "coverage" && ts.isIdentifier(node) && ["db", "tx"].includes(node.text)) {
    const parent = node.parent;
    if (ts.isParameter(parent) && parent.name === node) return;
    if (ts.isCallExpression(parent) && parent.arguments[0] === node && ts.isIdentifier(parent.expression)) {
     if (name === "erasure-adapters" && parent.expression.text === "releaseSponsorMemberships") {
      let branch: ts.Node = parent;
      while (!ts.isCaseClause(branch) && branch.parent) branch = branch.parent;
      if (!ts.isCaseClause(branch) || branch.expression.getText(file) !== '"PartnerOnboardingInvite"' ||
          parent.getText(file) !== "releaseSponsorMemberships(db, [{ id: row.id, eventSponsorId: row.eventSponsorId }])" ||
          !ts.isAwaitExpression(parent.parent)) throw new Error("Unscoped invitation release");
      return;
     }
     const helpers = name === "erasure-discovery" ? ["readContactRegistrations", "harvestSubjectCoverage", "discoverLedgerIds", "findReceiptIds", "readErasureRows", "discoverSubjectRows", "readSubjectRows"] : ["runErasureTransaction", "assertErasureClaim", "progressErasureRequest", "inspectErasureObservation", "applyErasureDelta", "rewriteDiscoveredLedger"];
     if (helpers.includes(parent.expression.text) && !parent.arguments.some(ts.isSpreadElement)) return;
    }
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node || !ts.isPropertyAccessExpression(parent.parent) || parent.parent.expression !== parent || !ts.isCallExpression(parent.parent.parent) || parent.parent.parent.expression !== parent.parent) throw new Error("Unapproved client reference");
    const delegate = parent.name.text, method = parent.parent.name.text;
    if (name === "erasure-adapters") {
     const model = specs.find(s => s.delegate === delegate)?.model ?? ({ dataSubjectRequest: "DataSubjectRequest", volunteerWaiverAcceptance: "VolunteerWaiverAcceptance" } as Record<string, string>)[delegate];
     if (!model || !["findMany", "updateMany"].includes(method)) throw new Error("Unknown adapter route");
     let container: ts.Node = parent;
     while (!ts.isCaseClause(container) && container.parent) container = container.parent;
     if (!ts.isCaseClause(container) || !ts.isStringLiteral(container.expression) || container.expression.text !== model) throw new Error("Mismatched adapter");
     (method === "findMany" ? readers : writers).push(model);
    } else if (!(name === "copied-identity" && delegate === "crmContactLink" && method === "findMany") && !(name === "erasure-discovery" && delegate === "auditLog" && method === "findMany") &&
       !(name === "erasure-pass" && ((delegate === "dataSubjectRequest" && method === "update") || (delegate === "auditLog" && method === "create")))) throw new Error("Unapproved client operation");
   }
   ts.forEachChild(node, visit);
  };
  visit(file);
 }
 expect(readers.sort()).toEqual([...specs.map(s => s.model), "DataSubjectRequest", "VolunteerWaiverAcceptance"].sort());
 expect(writers.sort()).toEqual(specs.filter(s => s.ownership !== "config" && Object.keys(s.redact).length).map(s => s.model).sort());
}
it("guards the closed executor and discovery imports and concrete delegate routes", () => guard(sources()));
it.each(["discoverSubjectRows", "readSubjectRows", "readContactRegistrations"])("admits only the exact shared reader call %s", helper => {
 const files = sources(); files["erasure-discovery"] += `${helper}(db, input);`;
 expect(() => guard(files)).not.toThrow();
 files["erasure-discovery"] += `${helper}Unreviewed(db, input);`;
 expect(() => guard(files)).toThrow("Unapproved client reference");
});
it.each([
 ["erasure-discovery", 'import { applyErasureDelta } from "./erasure-adapters";'],
 ["erasure-pass", 'import { db } from "@/lib/db";'],
 ["erasure-pass", 'import { FIXED_REQUEST_NOTES } from "./alias";'],
 ["erasure-adapters", 'import { writeFileSync } from "node:fs";'],
 ["copied-identity", 'import { db } from "@/lib/db";'],
 ["coverage", 'import { rewriteDiscoveredLedger } from "./alias";'],
])("rejects a new capability import into %s", (module, statement) => {
 const files = sources(); files[module] += statement; expect(() => guard(files)).toThrow("Unapproved import");
});
it.each([
 ["erasure-discovery", 'db.registration.updateMany({data:{}});', "Read-only mutation"],
 ["coverage", 'delegate.deleteMany({});', "Read-only mutation"],
 ["copied-identity", 'db.crmContactLink.updateMany({});', "Read-only mutation"],
 ["copied-identity", 'db.registration.findMany({});', "Unapproved client operation"],
 ["erasure-pass", 'const alias = tx;', "Unapproved client reference"],
 ["erasure-pass", 'tx.$executeRaw`DELETE`;', "Unapproved client reference"],
 ["erasure-adapters", 'db[model].updateMany({});', "Unknown database receiver"],
 ["erasure-adapters", 'unknown.registration.updateMany({});', "Unknown database receiver"],
])("rejects an unapproved client path in %s", (module, statement, error) => {
 const files = sources(); files[module] += statement;
 expect(() => guard(files)).toThrow(error || undefined);
});
it("rejects omitted and duplicated dispatch branches", () => {
 for (const duplicate of [false, true]) {
  const files = sources(), line = files["erasure-adapters"].split("\n").find(line => line.includes('case "Registration": result'))!;
  files["erasure-adapters"] = files["erasure-adapters"].replace(line, duplicate ? `${line}\n${line}` : "");
  expect(() => guard(files)).toThrow();
 }
});

it("confines invitation release to the exact current row and invitation branch", () => {
 const files = sources(), text = files["erasure-adapters"];
 const call = "await releaseSponsorMemberships(db, [{ id: row.id, eventSponsorId: row.eventSponsorId }]);";
 expect(text.split(call)).toHaveLength(2);
 for (const changed of [
  text.replace(call, call.replace("id: row.id", "id: other.id")),
  text.replace(call, call.replace("await ", "")),
  text.replace('case "Registration": result', 'case "Registration": ' + call + ' result'),
 ]) expect(() => guard({ ...files, "erasure-adapters": changed })).toThrow("Unscoped invitation release");
});
