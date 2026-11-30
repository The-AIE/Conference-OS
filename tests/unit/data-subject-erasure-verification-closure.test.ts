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
 "copied-identity": {"copiedEmailMatches":"966c4d776ffb45422fa43eb229467c48954c53a8eff2a9a3d7f266d07fe3561f","parentIdentityEmail":"5210cd9efd5ac61f8b9fb74d676146fe373674d4b990fba260104fe4a1d4a9d8","readContactRegistrations":"cb0b028841423fc09f4420f8a5c19d0706446bdb31d05f8b0fc384fdd89b5a67"},
 "erasure-discovery": { "discoverSubjectRows": "3751502ee0fffb108cd260e424cb627cd7427773f46b7988edf975e10d18859e", "readSubjectRows": "f11092311b0020994140ffa3be8be0020636b6af5c97b3570739c8220c99b4d5", "discoverErasure": "e0f1b749356653cb75be17fffde27517a4c23e5ebbd81c533694bea1d9826af7", "inspectErasureObservation": "fb63bd034989a610b3acb4348409b0d01b60e19410908223dde03ab1931b1bef", "erasureRowCount": "62a403b15b3b9666194c3503569ace7d171257c368c9e43a17574e33857463bd" },
 "erasure-pass": { "executeErasurePass": "a36840f753b6895ec889a775a656b710f641fd705fa13a10b6be669371e340a9" },
 "erasure-orchestration": {
"eraseDataSubject": "7389d0f874343924cd16bd21bc64dc821b101c9e60d12815e3bfb69cff73b4ff"
 },
 "erasure-verification": {
  "verifyErasure": "b27f490289c80c5e62908fb3694139a88d20d43e67c81f7b0fac8e40f463aca3"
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
 "erasure-orchestration": ["./alias:erasureKeyBytes,COPIED_IDENTITY_RETENTION_NOTE", "./requests:createErasureRequest,completeErasureRequest,failErasureRequest", "./receipts:processReceipt", "./coverage:subjectCoverageContext", "./phone-lookup:subjectPhoneDigits", "./erasure-discovery:discoverErasure", "./erasure-pass:executeErasurePass", "./erasure-verification:verifyErasure", "./subject:anonymizeEmail,isAnonymizedEmail,isValidSubjectEmail,normalizeSubjectEmail,VolunteerWaiverErasureManualReviewError"],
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
 ["copied-identity", "normalizeSubjectEmail(email) === normalizeSubjectEmail(parentEmail)", "true"],
 ["copied-identity", 'subjectKind: "REGISTRATION"', 'subjectKind: "SPEAKER"'],
 ["copied-identity", "seen.size >= 5000", "false"],
 ["copied-identity", "previous && isAnonymizedEmail(current)", "previous && true"],
 ["erasure-discovery", "registrationEmails[row.id] = parentIdentityEmail", "registrationEmails[row.id] = unreviewedIdentity"],
 ["erasure-pass", "identityEmail: observation.subject.registrationEmails?.[row.id]", "identityEmail: undefined"],
 ["erasure-orchestration", "copiedIdentityRetained ||= observation.copiedIdentityRetained === true", "copiedIdentityRetained ||= false"],
 ["erasure-discovery", "throw new SubjectRowLimitError()", 'throw new Error("ERASURE_ROW_LIMIT_EXCEEDED")'],
 ["erasure-verification", '!observation.subject.clerkIds.includes(String(row.clerkUserId))', "true"],
 ["erasure-verification", '["Registration", "CfpSubmission"].includes(model)', 'model === "Registration"'],
 ["erasure-orchestration", "unverifiedAccountRowsRetained ||= verification.unverifiedAccountRowsRetained", "unverifiedAccountRowsRetained = verification.unverifiedAccountRowsRetained"],
 ["erasure-orchestration", "unverifiedAccountRowsRetained ||= verification.unverifiedAccountRowsRetained", "unverifiedAccountRowsRetained ||= false"],
 ["erasure-orchestration", "This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request.", "Linked account rows under other addresses were retained."],
 ["erasure-verification", "sameSnapshot: true", "sameSnapshot: false"],
 ["erasure-verification", "inspectErasureObservation(tx, observation, true)", "inspectErasureObservation(tx, observation, false)"],
 ["erasure-verification", "ledgers.length !== observation.ledgerIds.length", "false"],
 ["erasure-discovery", "options.sameSnapshot && rows.length !== new Set(candidates).size", "false"],
 ["erasure-discovery", "requiredIds && requiredIds[model].some(id => !readIds.has(id))", "false"],
 ["erasure-discovery", "sameSnapshot ? observation.discoveredIds : undefined", "undefined"],
 ["erasure-discovery", "const discoveredIds = structuredClone(ids)", "const discoveredIds = {}"],
 ["erasure-discovery", 'model === "AuditLog" && passReceiptIds.includes(id)', 'model === "AuditLog"'],
 ["erasure-orchestration", "passReceiptIds.push(committed.receiptId)", 'passReceiptIds.push("unrelated")'],
 ["erasure-orchestration", "request, passReceiptIds)", "request, [committed.receiptId])"],
 ["erasure-discovery", "observation.passReceiptIds?.includes(id)", "true"],
 ["erasure-pass", "receiptId: receipt.id", 'receiptId: "unrelated"'],
 ["erasure-orchestration", "pass <= 3", "pass <= 4"],
 ["erasure-orchestration", "if (verification.pending)", "if (false)"],
 ["erasure-orchestration", "await verifyErasure(db, subject, committed.retained, request, passReceiptIds)", "await verifyErasure(db, subject, [], request, passReceiptIds)"],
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
