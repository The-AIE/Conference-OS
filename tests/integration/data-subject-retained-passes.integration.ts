/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture, proofCase } from "./data-subject-erasure-fixture";
import { eraseDataSubject } from "@/lib/data-subject-rights";
import { subjectLedgerKey } from "@/lib/data-subject-rights/alias";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { discoverErasure } from "@/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import { verifyErasure } from "@/lib/data-subject-rights/erasure-verification";
import { createErasureRequest, DSAR_STALE_PROCESSING_MS } from "@/lib/data-subject-rights/requests";
import { ERASURE_PROCESS_ACTION, ERASURE_VERIFIED_ACTION, ERASURE_RECEIPT_COVERAGE } from "@/lib/data-subject-rights/receipts";

describeWithPostgres("earlier-pass projection continuity (#489)", getDb => {
 it("carries an unchanged selector-less session projection through a second pass", proofCase(async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject"), db = f.wrap(f.db);
  try {
   await f.seed();
   f.verified.set(email, ["user_projectionproof"]);
   const row = await f.db.session.create({ data: { id: f.id("session"), eventId: f.id("event"), title: "Synthetic", startTime: new Date(), endTime: new Date(), speakerClerkUserId: "user_projectionproof", speakerBio: "Synthetic bio" } });
   const claim = await createErasureRequest(db, f.input(email)), subject = subjectCoverageContext({ subjectEmail: email, clerkIds: ["user_projectionproof"] });
   const first = await executeErasurePass(db, await discoverErasure(db, subject), claim);
   expect(first.retained.some(r => r.model === "Session" && r.id === row.id)).toBe(true);
   expect((await discoverErasure(db, subject)).ids.Session.includes(row.id)).toBe(false);
   await f.preference("late", email);
   const dirty = await verifyErasure(db, subject, first.retained, claim, [first.receiptId]);
   expect(dirty.pending).toBe(true);
   const second = await executeErasurePass(db, dirty.observation, claim, { pass: 2 });
   expect(second.retained.find(r => r.id === row.id)).toEqual(first.retained.find(r => r.id === row.id));
   expect(second.counts.Session ?? 0).toBe(0);
   const clean = await verifyErasure(db, subject, second.retained, claim, [first.receiptId, second.receiptId]);
   expect(clean.pending).toBe(false);
   expect(clean.observation.retained.some(r => r.id === row.id)).toBe(true);
  } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
 }), 60_000);

 it.each([false, true])("public two-pass erasure re-reads selector-less rows and refuses changed projections: %s", proofCase(async (tamper: boolean) => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject"), db = f.wrap(f.db);
  let pass = 0, passWritten = false, reread = false, writes = 0;
  const verifiedReads: boolean[] = [];
  try {
   await f.seed();
   f.verified.set(email, ["user_projectionproof"]);
   const row = await f.db.session.create({ data: { id: f.id("session"), eventId: f.id("event"), title: "Synthetic", startTime: new Date(), endTime: new Date(), speakerClerkUserId: "user_projectionproof", speakerBio: "Synthetic bio" } });
   f.hooks.query = async call => {
    const result = await call.run();
    if (call.tx && ["create", "update", "updateMany"].includes(call.method)) writes++;
    if (call.tx && call.model === "session" && call.method === "findMany" && Array.isArray(result) && result.some(r => r.id === row.id)) reread = true;
    if (call.tx && call.model === "auditLog" && call.method === "create" && (call.args[0] as { data: { action: string } }).data.action === ERASURE_PROCESS_ACTION) passWritten = true;
    return result;
   };
   f.hooks.afterCommit = async isolation => {
    if (isolation === "RepeatableRead") {
     expect(writes).toBe(0); verifiedReads.push(reread);
     expect(await f.db.dataSubjectRequest.count({ where: { eventId: f.id("event"), status: "COMPLETED" } })).toBe(0);
    }
    writes = 0; reread = false;
    if (!passWritten) return;
    passWritten = false; pass++;
    if (pass === 1) await f.preference("late", email);
    // Interrupt after the second pass commits, before its clean verification.
    // The row is no longer discoverable by its original verified account.
    if (pass === 2 && tamper) await f.db.session.update({ where: { id: row.id }, data: { speakerBio: "Restored synthetic bio" } });
   };
   if (tamper) await expect(eraseDataSubject(db, f.input(email))).rejects.toThrow("ERASURE_FAILED");
   else expect((await eraseDataSubject(db, f.input(email))).status).toBe("COMPLETED");
   expect(pass).toBe(2);
   expect(verifiedReads).toEqual(tamper ? [true] : [true, true]);
   const request = await f.db.dataSubjectRequest.findFirstOrThrow({ where: { eventId: f.id("event") } });
   expect(request.status).toBe(tamper ? "FAILED" : "COMPLETED");
   expect(request.notes).toBe(tamper ? "ERASURE_FAILED" : "Erasure completed after catalog verification.");
   const receipts = await f.db.auditLog.findMany({ where: { entityId: request.id, action: ERASURE_VERIFIED_ACTION } });
   expect(receipts).toHaveLength(tamper ? 0 : 1);
   expect(await f.db.domainEvent.count({ where: { name: ERASURE_VERIFIED_ACTION, payload: { path: ["requestId"], equals: request.id } } })).toBe(tamper ? 0 : 1);
   if (!tamper) {
    const receipt = receipts[0].diff as { counts: { rowsUpdated: number }; pass: number; verifiedAt: string };
    expect(receipt).toEqual({ subjectKey: subjectLedgerKey(email), requestId: request.id, status: "COMPLETED", pass: 2, verifiedAt: receipt.verifiedAt, coverageStatement: ERASURE_RECEIPT_COVERAGE,
     counts: { rowsUpdated: 2, registrationsUpdated: 0, scholarshipApplicationsUpdated: 0, virtualRegistrationsUpdated: 0, ticketOrdersUpdated: 0, groupSeatsUpdated: 0, cfpSubmissionsUpdated: 0, speakerCommsUpdated: 0, volunteerProfilesUpdated: 0, volunteerBenefitGrantsUpdated: 0 } });
    expect(Number.isFinite(Date.parse(receipt.verifiedAt))).toBe(true);
   }
   expect(JSON.stringify([request, receipts]).includes(email)).toBe(false);
   expect(JSON.stringify(receipts).includes(row.id)).toBe(false);
  } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
 }), 60_000);

 it("restarts between passes and reruns COMPLETED using fresh discovery within the documented selector-less limit", proofCase(async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject");
  try {
   await f.seed();
   f.verified.set(email, ["user_projectionproof"]);
   const row = await f.db.session.create({ data: { id: f.id("session"), eventId: f.id("event"), title: "Synthetic", startTime: new Date(), endTime: new Date(), speakerClerkUserId: "user_projectionproof", speakerBio: "Synthetic bio" } });
   const old = f.makeClient(), db = f.wrap(old), claim = await createErasureRequest(db, f.input(email));
   await executeErasurePass(db, await discoverErasure(db, subjectCoverageContext({ subjectEmail: email, clerkIds: ["user_projectionproof"] })), claim);
   const terminal = await f.db.session.findUniqueOrThrow({ where: { id: row.id } });
   await old.$disconnect(); // Discard all in-memory projections, as a new process must.
   await f.preference("late", email);
   await f.db.dataSubjectRequest.update({ where: { id: claim.id }, data: { updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) } });
   let verified = 0, writes = 0;
   f.hooks.query = async call => {
    if (call.tx && ["create", "update", "updateMany"].includes(call.method)) writes++;
    return call.run();
   };
   f.hooks.afterCommit = async isolation => {
    if (isolation === "RepeatableRead") { expect(writes).toBe(0); verified++; }
    writes = 0;
   };
   const fresh = f.wrap(f.makeClient());
   expect((await eraseDataSubject(fresh, f.input(email))).alreadyErased).toBe(false);
   expect((await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("FAILED");
   const rerun = await eraseDataSubject(fresh, f.input(email));
   expect(verified).toBe(2);
   expect(rerun.status).toBe("COMPLETED"); expect(rerun.alreadyErased).toBe(true);
   expect(await f.db.session.findUniqueOrThrow({ where: { id: row.id } })).toEqual(terminal);
   expect((await discoverErasure(fresh, subjectCoverageContext({ subjectEmail: email, clerkIds: ["user_projectionproof"] }))).ids.Session.includes(row.id)).toBe(false);
   const request = await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: rerun.requestId } });
   expect(request.notes).toBe("Erasure completed (already anonymized; idempotent no-op).");
   const receipt = await f.db.auditLog.findFirstOrThrow({ where: { entityId: request.id, action: ERASURE_VERIFIED_ACTION } });
   expect((receipt.diff as { counts: { rowsUpdated: number } }).counts.rowsUpdated).toBe(0);
   expect(JSON.stringify([request, receipt]).includes(row.id)).toBe(false);
  } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
 }), 60_000);
});
