/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eraseDataSubject } from "@/lib/data-subject-rights";
import { database, email, fixture, fields as fieldsForOracle, policies } from "./erasure-pass-fixture";
vi.mock("@/lib/identity/provider", async importOriginal => ({ ...await importOriginal<object>(),
  findUserIdsWithVerifiedEmail: vi.fn(async () => []), findVerifiedEmailsForUser: vi.fn(async () => [email]),
}));
const input = { subjectEmail: email, requestedByClerkId: "admin", confirm: true as const };
beforeEach(() => vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)));
afterEach(() => vi.unstubAllEnvs());
it("erases a live catalog-only row before verifying completion", async () => {
 const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
 await eraseDataSubject(state.db, input);
 expect(state.rows("newsletterSubscriber")[0]).toMatchObject(fixture("NewsletterSubscriber").terminal);
 expect(state.rows("dataSubjectRequest")[0].status).toBe("COMPLETED");
});

it("cleans dirty answers and every expiry on an already-erased registration", async () => {
 const registration = { ...fixture("Registration").row, ...fixture("Registration").terminal, clerkUserId: null, phoneVerifyExpiresAt: new Date() };
 const state = database({ registration: [registration], registrationAnswer: [fixture("RegistrationAnswer").row] });
 await eraseDataSubject(state.db, input);
 expect(state.rows("registration")[0].phoneVerifyExpiresAt).toBeNull();
 expect(state.rows("registrationAnswer")[0].value).toBe("[redacted]");
});
it.each(["product", "receipt", "ledger"])("rediscovers a %s inserted after pass commit", async kind => {
 const state = database(); let inserted = false;
 state.control.afterCommit = isolation => {
  if (isolation !== "Serializable" || inserted || !state.rows("auditLog").length) return;
  inserted = true;
  if (kind === "product") state.rows("newsletterSubscriber").push(fixture("NewsletterSubscriber").row);
  if (kind === "receipt") state.rows("auditLog").push({ id: "legacy", createdAt: new Date(), actorType: "HUMAN", actorId: "admin",
   action: "data_subject.erasure", entityType: "DataSubjectRequest", entityId: state.rows("dataSubjectRequest")[0].id, diff: { subjectEmail: email, name: "Private" } });
  if (kind === "ledger") state.rows("dataSubjectRequest").push({ id: "legacy", subjectEmail: email, type: "EXPORT", status: "COMPLETED", updatedAt: new Date(0), notes: "Private", resultUrl: "/private", requestedByClerkId: "admin" });
 };
 await eraseDataSubject(state.db, input);
 const passes = state.rows("auditLog").filter(row => (row.diff as { status: string }).status === "PROCESSING");
 expect(passes).toHaveLength(2);
 expect(JSON.stringify([state.rows("dataSubjectRequest"), state.rows("auditLog"), state.rows("domainEvent")])).not.toContain(email);
 if (kind === "product") expect(state.rows("newsletterSubscriber")[0]).toMatchObject(fixture("NewsletterSubscriber").terminal);
 if (kind === "ledger") expect(state.rows("dataSubjectRequest")[1]).toMatchObject({ resultUrl: null, updatedAt: new Date(0) });
});
it("fails after the third dirty verification without a fourth pass", async () => {
 const state = database(); let inserted = 0;
 state.control.afterCommit = isolation => {
  if (isolation === "Serializable" && state.rows("auditLog").length) state.rows("newsletterSubscriber").push({ ...fixture("NewsletterSubscriber").row, id: `late${++inserted}` });
 };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow("ERASURE_VERIFICATION_INCOMPLETE");
 expect(state.rows("auditLog")).toHaveLength(3);
 expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "FAILED", notes: "ERASURE_VERIFICATION_INCOMPLETE", activeErasureKey: null });
 expect(state.rows("newsletterSubscriber").filter(row => row.email === email)).toHaveLength(1);
 expect(state.rows("domainEvent")).toEqual([]);
});
it.each(["auditLog", "domainEvent"])("rolls back completion when its %s receipt fails, retaining committed product erasure", async delegate => {
 const state = database({ groupOrder: [fixture("GroupOrder").row] });
 state.control.afterCommit = isolation => { if (isolation === "RepeatableRead") state.control.failWrite = delegate; };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(state.rows("groupOrder")[0]).toMatchObject(fixture("GroupOrder").terminal);
 expect(state.rows("dataSubjectRequest")[0].status).toBe("FAILED");
 expect(state.rows("auditLog")).toHaveLength(1);
 expect(state.rows("domainEvent")).toEqual([]);
});
it.each(["before verification", "before completion"])("a retired worker cannot regain its claim %s", async boundary => {
 const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
 state.control.afterCommit = isolation => {
  if ((boundary === "before completion" ? isolation === "RepeatableRead" : isolation === "Serializable" && state.rows("auditLog").length > 0))
   Object.assign(state.rows("dataSubjectRequest")[0], { status: "FAILED", activeErasureKey: null, notes: "ERASURE_FAILED", completedAt: new Date(0) });
 };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "FAILED", notes: "ERASURE_FAILED", completedAt: new Date(0) });
 expect(state.rows("domainEvent")).toEqual([]);
});
it("rejects a changed progress version before completion", async () => {
 const state = database();
 state.control.afterCommit = isolation => { if (isolation === "RepeatableRead") state.rows("dataSubjectRequest")[0].updatedAt = new Date(0); };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(state.rows("domainEvent")).toEqual([]);
});
it("a completed rerun preserves product tokens and updatedAt while creating fresh verified evidence", async () => {
 const state = database({ groupOrder: [{ ...fixture("GroupOrder").row, updatedAt: new Date(0) }] });
 await eraseDataSubject(state.db, input);
 const product = structuredClone(state.rows("groupOrder"));
 const callsBeforeRerun = state.calls.length;
 const result = await eraseDataSubject(state.db, input);
 expect(result.alreadyErased).toBe(true);
 expect(state.rows("groupOrder")).toEqual(product);
 expect(state.calls.slice(callsBeforeRerun).filter(call => call.delegate === "groupOrder" && !call.method.startsWith("find"))).toEqual([]);
 expect(state.rows("dataSubjectRequest")).toHaveLength(2);
 expect(state.rows("domainEvent")).toHaveLength(2);
 for (const row of state.rows("domainEvent")) expect(row.payload).toMatchObject({ status: "COMPLETED", pass: 1, verifiedAt: expect.any(String) });
});
it.each(["before commit", "after pass commit"])("resumes a worker lost %s from actual committed state", async boundary => {
 const state = database({ groupOrder: [fixture("GroupOrder").row] });
 if (boundary === "before commit") { state.control.failWrite = "auditLog"; state.control.failMethod = "create"; }
 else state.control.onAttempt = attempt => { if (attempt === 3) throw new Error("worker lost"); };
 const failure = vi.spyOn(state.db.dataSubjectRequest, "updateMany").mockRejectedValueOnce(new Error("worker lost"));
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 failure.mockRestore();
 expect(state.rows("dataSubjectRequest")[0].status).toBe("PROCESSING");
 const token = state.rows("groupOrder")[0].accessToken;
 expect(token).toEqual(boundary === "before commit" ? "private" : expect.stringMatching(/^erased\./));
 state.rows("dataSubjectRequest")[0].updatedAt = new Date(0);
 state.control.failWrite = ""; state.control.onAttempt = () => {};
 await eraseDataSubject(state.db, input);
 expect(state.rows("dataSubjectRequest").map(row => row.status)).toEqual(["FAILED", "COMPLETED"]);
 expect(state.rows("groupOrder")[0]).toMatchObject(fixture("GroupOrder").terminal);
 if (boundary === "after pass commit") expect(state.rows("groupOrder")[0].accessToken).toBe(token);
});
it("does not treat a failed discovery as an empty verification snapshot", async () => {
 const state = database();
 state.control.afterCommit = isolation => { if (isolation === "Serializable" && state.rows("auditLog").length) vi.spyOn(state.db, "$queryRaw").mockRejectedValue(new Error("private database detail")); };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(state.rows("dataSubjectRequest")[0].status).toBe("FAILED");
 expect(JSON.stringify(state.rows("dataSubjectRequest"))).not.toContain("private database detail");
});
it.each(["groupOrder", "auditLog", "dataSubjectRequest"] as const)("fails closed when verification omits an existing %s row", async delegate => {
 const state = database({ groupOrder: [fixture("GroupOrder").row] });
 const transaction = state.db.$transaction.bind(state.db);
 let omitted = false;
 state.db.$transaction = (async (run: Parameters<typeof state.db.$transaction>[0], options: Parameters<typeof state.db.$transaction>[1]) => transaction(async tx => {
  if (options?.isolationLevel === "RepeatableRead") {
   const reader = tx[delegate] as unknown as { findMany: (args: { where?: { id?: { in?: string[] } } }) => Promise<unknown[]> };
   const read = reader.findMany.bind(reader);
   vi.spyOn(reader, "findMany").mockImplementation(async args => {
    const rows = await read(args);
    if (args.where?.id?.in && rows.length) { omitted = true; return rows.slice(1); }
    return rows;
   });
  }
  return run(tx);
 }, options)) as typeof state.db.$transaction;
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(omitted).toBe(true);
 expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "FAILED", notes: "ERASURE_FAILED", activeErasureKey: null });
 expect(state.rows("groupOrder")[0]).toMatchObject(fixture("GroupOrder").terminal);
 expect(state.rows("auditLog")).toHaveLength(1);
 expect(state.rows("domainEvent")).toEqual([]);
});
it("verifies a retained row legitimately deleted after the product pass", async () => {
 const state = database({ groupOrder: [fixture("GroupOrder").row] });
 state.control.afterCommit = isolation => {
  if (isolation === "Serializable" && state.rows("auditLog").length === 1) state.rows("groupOrder").splice(0);
 };
 await eraseDataSubject(state.db, input);
 expect(state.rows("groupOrder")).toEqual([]);
 expect(state.rows("dataSubjectRequest")[0].status).toBe("COMPLETED");
 expect(state.rows("domainEvent")).toHaveLength(1);
});
it.each(["before verification", "before completion"])("a swapped claim that stays PROCESSING cannot complete %s", async boundary => {
 const state = database({ groupOrder: [fixture("GroupOrder").row] });
 let swapped: unknown;
 state.control.afterCommit = isolation => {
  if (boundary === "before completion" ? isolation === "RepeatableRead" : isolation === "Serializable" && state.rows("auditLog").length === 1) {
   state.rows("dataSubjectRequest")[0].activeErasureKey = "replacement-claim";
   swapped = structuredClone(state.rows("dataSubjectRequest")[0]);
  }
 };
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(/^ERASURE_FAILED$/);
 expect(swapped).toBeDefined();
 expect(state.rows("dataSubjectRequest")[0]).toEqual(swapped);
 expect(state.rows("dataSubjectRequest")[0].status).toBe("PROCESSING");
 expect(state.rows("auditLog")).toHaveLength(1);
 expect(state.rows("domainEvent")).toEqual([]);
});
it("uses a tx client for every verification read and performs no verification writes", async () => {
 const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
 const transaction = state.db.$transaction.bind(state.db);
 state.db.$transaction = (async (run: Parameters<typeof state.db.$transaction>[0], options: Parameters<typeof state.db.$transaction>[1]) => transaction(async tx => {
  if (options?.isolationLevel !== "RepeatableRead") return run(tx);
  const before = state.calls.length;
  expect(tx).not.toBe(state.db);
  await expect(state.db.$queryRaw`SELECT 1`).rejects.toThrow("root client inside transaction");
  const result = await run(tx);
  expect(state.calls.slice(before).every(call => call.method.startsWith("find"))).toBe(true);
  return result;
 }, options)) as typeof state.db.$transaction;
 await eraseDataSubject(state.db, input);
});

it.each(policies.filter(spec => ["Registration", "RegistrationAnswer", "ScholarshipApplication", "VirtualRegistration", "TicketOrder", "GroupSeat", "CfpSubmission", "SpeakerComm", "VolunteerProfile", "VolunteerBenefitGrant"].includes(spec.model)).flatMap(spec =>
 Object.values((fieldsForOracle as Record<string, Record<string, string>>)[spec.model]).flatMap(names => names.split(" ").map(field => ({ model: spec.model, delegate: spec.delegate, field })))))
 ("verification observes the exact stored primary field $model.$field", async ({ model, delegate, field }) => {
 const { subjectCoverageContext } = await import("@/lib/data-subject-rights/coverage");
 const { subjectLedgerKey } = await import("@/lib/data-subject-rights/alias");
 const { discoverErasure } = await import("@/lib/data-subject-rights/erasure-discovery");
 const { executeErasurePass } = await import("@/lib/data-subject-rights/erasure-pass");
 const { verifyErasure } = await import("@/lib/data-subject-rights/erasure-verification");
 const claim = { id: "request", subjectEmail: subjectLedgerKey(email), activeErasureKey: subjectLedgerKey(email) };
 const seed = { [delegate]: [fixture(model).row], dataSubjectRequest: [{ ...claim, status: "PROCESSING", type: "ERASURE", notes: "Erasure in progress", resultUrl: null, updatedAt: new Date(), requestedByClerkId: "admin" }] };
 if (model === "RegistrationAnswer") seed.registration = [fixture("Registration").row];
 if (model === "VolunteerBenefitGrant") seed.volunteerProfile = [fixture("VolunteerProfile").row];
 const state = database(seed), subject = subjectCoverageContext({ subjectEmail: email });
 const committed = await executeErasurePass(state.db, await discoverErasure(state.db, subject), claim);
 state.rows(delegate)[0][field] = fixture(model).row[field];
 const dirty = await verifyErasure(state.db, subject, committed.retained, claim);
 expect(dirty.pending).toBe(true);
 const repaired = await executeErasurePass(state.db, dirty.observation, claim, { pass: 2 });
 expect(state.rows(delegate)[0][field]).toEqual(fixture(model).terminal[field]);
 expect((await verifyErasure(state.db, subject, repaired.retained, claim)).pending).toBe(false);
});

it.each([false, true])("stores the exact waiver refusal for committed pass = %s", async committed => {
 const original = fixture("NewsletterSubscriber").row;
 const state = database({ newsletterSubscriber: [original] });
 const addWaiver = () => {
  state.rows("volunteerProfile").push({ ...fixture("VolunteerProfile").row, waiverAcceptances: [{ id: "waiver" }] });
  state.rows("volunteerWaiverAcceptance").push({ id: "waiver", profileId: "subject", eventId: "event" });
 };
 if (committed) state.control.afterCommit = isolation => {
  if (isolation === "Serializable" && state.rows("auditLog").length === 1 && !state.rows("volunteerProfile").length) addWaiver();
 };
 else addWaiver();
 const reason = committed
  ? "A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied."
  : "Volunteer waiver acceptance requires manual review before erasure";
 await expect(eraseDataSubject(state.db, input)).rejects.toThrow(reason);
 expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "FAILED", notes: reason, activeErasureKey: null });
 expect(state.rows("newsletterSubscriber")[0]).toMatchObject(committed ? fixture("NewsletterSubscriber").terminal : original);
 expect(state.rows("auditLog")).toHaveLength(committed ? 1 : 0);
 expect(state.rows("domainEvent")).toEqual([]);
 expect(state.rows("volunteerWaiverAcceptance")).toEqual([{ id: "waiver", profileId: "subject", eventId: "event" }]);
 const { isFixedRequestNote, canonicalLedgerDelta, subjectLedgerKey } = await import("@/lib/data-subject-rights/alias");
 expect(isFixedRequestNote(reason)).toBe(true);
 expect(isFixedRequestNote(reason + " private detail")).toBe(false);
 expect(canonicalLedgerDelta({ ...state.rows("dataSubjectRequest")[0], subjectEmail: subjectLedgerKey(email) } as Parameters<typeof canonicalLedgerDelta>[0], email)).toEqual({});
});
