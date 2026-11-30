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
 "erasure-discovery": { "discoverSubjectRows": "19de5b32675a518198f9dce82a3f39592f9998dc49fe87b2afcf10552c50b2e1", "readSubjectRows": "454f578e41c6f523a6f74a3cde582a201dfba97319c2e11ffa40192a253f6f31", "discoverErasure": "310b58452cd68aef30c0b07ebe71afd8bc08aaf00c0878d78564c2a1c4b0aaa7", "inspectErasureObservation": "fb63bd034989a610b3acb4348409b0d01b60e19410908223dde03ab1931b1bef", "erasureRowCount": "166dacb1f1ae822a908852e4b249d2e8a153042a1aa29ba962548510b8f54419" },
 "erasure-pass": { "executeErasurePass": "3e9b56c535c0454fc777e97c2fdb6006b4f9094f796f7001418fbb44ae8b8085" },
 "erasure-orchestration": {
  "eraseDataSubject": "ba736bfbe9ce3a5e724a28e100242c54ecd991e69b03b688ff5b6c061358cbca"
 },
 "erasure-verification": {
  "verifyErasure": "09d1326861ebaaebef066225f5c15f17232e8e165bde0cd442a34c6d59764b3e"
 },
 "requests": {
  "assertErasureClaim": "455773c3cecd8f3f2ad95cab5925d36d9df5605a17657f8f997a38945364bb6f",
  "progressErasureRequest": "b98c4af523b616448291c53bb75245ecb7aa9ce510c561665177e1db2f2f08ad",
  "completeErasureRequest": "ab1b893cf88a20139e3f678892d002dcdba0b8292ff50aaf2e9830fbb07812ef",
  "failErasureRequest": "85656fbd6a772f8d485b1239a30a862f53fe6993d44e4e7184498af4153c0f4c"
 },
 "alias": {
  "canonicalLedgerDelta": "77afee32858a51bf37915045ad3aff57d2e3d813fcf4971d2a06a2ae0ad3031c"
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
 ["erasure-verification", "sameSnapshot: true", "sameSnapshot: false"],
 ["erasure-verification", "inspectErasureObservation(tx, observation, true)", "inspectErasureObservation(tx, observation, false)"],
 ["erasure-verification", "ledgers.length !== observation.ledgerIds.length", "false"],
 ["erasure-discovery", "options.sameSnapshot && rows.length !== new Set(candidates).size", "false"],
 ["erasure-discovery", "requiredIds && requiredIds[model].some(id => !readIds.has(id))", "false"],
 ["erasure-discovery", "sameSnapshot ? observation.discoveredIds : undefined", "undefined"],
 ["erasure-discovery", "const discoveredIds = structuredClone(ids)", "const discoveredIds = {}"],
 ["erasure-discovery", 'model === "AuditLog" && id === passReceiptId', 'model === "AuditLog"'],
 ["erasure-pass", "receiptId: receipt.id", 'receiptId: "unrelated"'],
 ["erasure-orchestration", "pass <= 3", "pass <= 4"],
 ["erasure-orchestration", "if (verification.pending)", "if (false)"],
 ["erasure-orchestration", "await verifyErasure(db, subject, committed.retained, request, committed.receiptId)", "await verifyErasure(db, subject, [], request, committed.receiptId)"],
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

it("rejects a write added inside assertErasureClaim", () => {
 const text = source("requests");
 const before = "  return row.updatedAt;";
 expect(text).toContain(before);
 expect(() => guard("requests", text.replace(before,
  "  await db.dataSubjectRequest.update({ where: { id: claim.id }, data: { status: 'COMPLETED' } });\n" + before))).toThrow();
});
it.each([
 ["phoneOnlyRowsRetained ||= committed.reason", "phoneOnlyRowsRetained &&= committed.reason"],
 ["verifiedAt: verification.verifiedAt, progress: verification.progress", "...verification"],
 ["error.code === 'P2028'", "false"],
])("rejects loss of the P4 safety contract: %s", (before, after) => {
 const text = source("erasure-orchestration"); expect(text).toContain(before);
 expect(() => guard("erasure-orchestration", text.replace(before, after))).toThrow();
});
