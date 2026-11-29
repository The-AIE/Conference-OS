/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
const directory = "src/lib/data-subject-rights/";
// Exact reviewed functions protect the claim, snapshot and terminal transition.
// Runtime tests independently prove their stored effects; changing a hash needs review.
const contracts: Record<string, Record<string, string>> = {
 "erasure-orchestration": {
  "eraseDataSubject": "8efc6e833049c064e164ab83eccf154b7a399564b6ae87c2019ed1767e0c664b"
 },
 "erasure-verification": {
  "verifyErasure": "63278fe62e4128c9d3e4b313ae654cd824ab9a6201badaa46d97178ca323cec1"
 },
 "requests": {
  "progressErasureRequest": "5b0d0e27af5a0f05634a1fce2ef72d63c049dbabf69fc664e8a7ae5a36405d33",
  "completeErasureRequest": "ab1b893cf88a20139e3f678892d002dcdba0b8292ff50aaf2e9830fbb07812ef",
  "failErasureRequest": "1e7351068f69019b81c11a386ec45023883a235dafe9914b4f5bb16d11299c71"
 },
 "alias": {
  "canonicalLedgerDelta": "46d74b4c46f25ae5a24a23df1033a9e218a41d4664fbed95a1de23374952b2b5"
 }
};
const imports: Record<string, string[]> = {
 "erasure-orchestration": ["./alias:erasureKeyBytes", "./requests:createErasureRequest,completeErasureRequest,failErasureRequest", "./receipts:processReceipt", "./coverage:subjectCoverageContext", "./phone-lookup:subjectPhoneDigits", "./erasure-discovery:discoverErasure", "./erasure-pass:executeErasurePass", "./erasure-verification:verifyErasure", "./subject:anonymizeEmail,isAnonymizedEmail,isValidSubjectEmail,normalizeSubjectEmail,VolunteerWaiverErasureManualReviewError"],
 "erasure-verification": ["@prisma/client:Prisma", "./alias:canonicalLedgerDelta", "./requests:assertErasureClaim", "./erasure-discovery:discoverErasure,inspectErasureObservation", "./erasure-adapters:readErasureRows", "./subject:ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,ERASE_DATA_SUBJECT_TX_TIMEOUT_MS"],
};
function source(module: string) { return readFileSync(`${directory}${module}.ts`, "utf8"); }
function guard(module: string, text: string) {
 const file = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, true);
 const printer = ts.createPrinter({ removeComments: true });
 for (const [name, hash] of Object.entries(contracts[module])) {
  const declarations = file.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  expect(declarations, name).toHaveLength(1);
  expect(createHash("sha256").update(printer.printNode(ts.EmitHint.Unspecified, declarations[0], file)).digest("hex"), `${module}.${name}`).toBe(hash);
 }
 if (imports[module]) {
  const actual = file.statements.filter(ts.isImportDeclaration).map(node => {
   const clause = node.importClause, bindings = clause?.namedBindings;
   if (!clause || clause.name || !bindings || !ts.isNamedImports(bindings) || !ts.isStringLiteral(node.moduleSpecifier)) throw new Error("Unapproved import");
   return `${node.moduleSpecifier.text}:${bindings.elements.filter(item => !item.isTypeOnly).map(item => item.getText(file)).join(",")}`;
  });
  expect(actual).toEqual(imports[module]);
  expect(file.statements.every(node => ts.isImportDeclaration(node) || ts.isFunctionDeclaration(node))).toBe(true);
 }
}
it.each(Object.keys(contracts))("guards reviewed verification transitions in %s", module => guard(module, source(module)));
it.each([
 ["erasure-orchestration", "pass <= 3", "pass <= 4"],
 ["erasure-orchestration", "if (verification.pending)", "if (false)"],
 ["erasure-orchestration", "await verifyErasure(db, subject, committed.retained, request)", "await verifyErasure(db, subject, [], request)"],
 ["erasure-verification", "Prisma.TransactionIsolationLevel.RepeatableRead", "Prisma.TransactionIsolationLevel.ReadCommitted"],
 ["erasure-verification", "discoverErasure(tx,", "discoverErasure(db,"],
 ["erasure-verification", "ledgerPending || targets.some(target => Object.keys(target.delta).length > 0)", "false"],
 ["requests", "progress.getTime() !== evidence.progress.getTime()", "false"],
 ["requests", "!isFixedRequestNote(evidence.notes)", "false"],
 ["requests", "status: 'PROCESSING', activeErasureKey: claim.activeErasureKey", "status: 'PROCESSING'"],
 ["requests", ".includes(notes)", ".includes('ERASURE_FAILED')"],
 ["alias", "row.resultUrl === null", "true"],
])("rejects a changed safety contract in %s: %s", (module, before, after) => {
 const text = source(module); expect(text).toContain(before);
 expect(() => guard(module, text.replaceAll(before, after))).toThrow();
});
it.each(["remove", "duplicate"])("requires exactly one guarded completion and both receipts: %s", mutation => {
 const text = source("requests");
 for (const statement of ["await tx.dataSubjectRequest.update({", "await tx.auditLog.create({", "await tx.domainEvent.create({"]) {
  const index = text.indexOf(statement, text.indexOf("export async function completeErasureRequest"));
  expect(index).toBeGreaterThan(0);
  const changed = text.slice(0, index) + (mutation === "remove" ? "void ({" : statement + statement) + text.slice(index + statement.length);
  expect(() => guard("requests", changed)).toThrow();
 }
});
it.each(Object.keys(imports))("rejects an added capability import or top-level execution in %s", module => {
 for (const extra of ['import { db } from "@/lib/db";', 'void fetch("https://example.test");']) expect(() => guard(module, source(module) + extra)).toThrow();
});
