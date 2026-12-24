/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountErasureKey, subjectLedgerKey } from "@/lib/data-subject-rights/alias";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { discoverErasure, inspectErasureObservation } from "@/lib/data-subject-rights/erasure-discovery";
import { readErasureRows } from "@/lib/data-subject-rights/erasure-adapters";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import { database, email, fields, fixture, policies } from "./erasure-pass-fixture";
const subject = subjectCoverageContext({ subjectEmail: email, clerkIds: ["user_Ada"], phones: ["5551234567"] });
function setup(model?: string) {
 const claim = { id: "request", subjectEmail: subjectLedgerKey(email), activeErasureKey: accountErasureKey("user_Ada") };
 const spec = policies.find(s => s.model === model);
 const parents: Record<string, string> = { registration: "Registration", cfp: "CfpSubmission", volunteer: "VolunteerProfile", contact: "CrmContact" };
 const selected = new Set([model, ...(spec?.id ?? []).map(([, anchor]) => parents[anchor])]);
 const seed = Object.fromEntries(policies.map(spec => [spec.delegate, !model || selected.has(spec.model) ? [fixture(spec.model).row, fixture(spec.model, true).row] : []]));
 seed.dataSubjectRequest = [{ ...claim, type: "ERASURE", status: "PROCESSING", updatedAt: new Date(0), requestedByClerkId: "admin" }];
 return { ...database(seed), claim };
}
beforeEach(() => vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)));
afterEach(() => vi.unstubAllEnvs());
it("has an independent oracle for every catalog model", () => expect(Object.keys(fields).sort()).toEqual(policies.map(s => s.model).sort()));
it.each(policies.map(s => s.model))("%s stores its complete terminal and preserves the neighbour byte-for-byte", async model => {
 const state = setup(model), spec = policies.find(s => s.model === model)!;
 const before = structuredClone(state.rows(spec.delegate)), bytes = JSON.stringify(before[1]);
 const observation = await discoverErasure(state.db, subject);
 expect(state.calls.every(c => c.method.startsWith("find"))).toBe(true);
 await executeErasurePass(state.db, observation, state.claim);
 expect(state.rows(spec.delegate)[0]).toEqual({ ...before[0], ...fixture(model).terminal });
 expect(JSON.stringify(state.rows(spec.delegate)[1])).toBe(bytes);
});

it("commits one serializable pass and rechecks rows and registration contact links before writing", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 const result = await executeErasurePass(state.db, observation, state.claim);
 expect(result.rowsUpdated).toBe(49);
 const calls = state.calls.filter(c => c.transaction);
 expect(calls[0]).toMatchObject({ delegate: "dataSubjectRequest", method: "findUnique", args: { where: { id: "request" } } });
 for (const call of calls.filter(c => c.method === "findMany")) {
  if (call.delegate === "crmContactLink" && "subjectKind" in (call.args.where as object)) expect(call.args.where).toEqual({ subjectKind: "REGISTRATION", subjectId: { in: ["subject"] } });
  else expect(Object.keys(call.args.where as object)).toEqual(["id"]);
 }
 for (const call of calls.filter(c => c.method === "updateMany")) {
  const spec = policies.find(s => s.delegate === call.delegate)!, row = fixture(spec.model).row;
  const selectors = [...spec.email ?? [], ...(spec.id ?? []).map(([field]) => field), ...(spec.actor ? ["actorId"] : [])];
  expect(call.args.where).toEqual({ id: "subject", ...Object.fromEntries(selectors.map(field => [field, row[field]])) });
 }
 expect(state.rows("dataSubjectRequest")[0].status).toBe("PROCESSING");
 const receipt = state.rows("auditLog").at(-1)!;
 expect(receipt.diff).toEqual({ subjectKey: state.claim.subjectEmail, requestId: "request", status: "PROCESSING", pass: 1, counts: { rowsUpdated: 49 } });
 expect(JSON.stringify(receipt)).not.toContain(email);
});
it("rediscovers aliases and verifies selector-less rows using only committed projections", async () => {
 const state = setup();
 const first = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 const product = JSON.stringify(policies.filter(s => !s.actor).map(s => state.rows(s.delegate)));
 const next = await discoverErasure(state.db, subject, first.retained);
 expect(next.ids.VolunteerProfile).toContain("subject");
 expect(next.ids.EventMember).toContain("subject");
 expect((await executeErasurePass(state.db, next, state.claim)).rowsUpdated).toBe(0);
 expect(JSON.stringify(policies.filter(s => !s.actor).map(s => state.rows(s.delegate)))).toBe(product);
 state.rows("session")[0].speakerName = "new owner";
 await expect(executeErasurePass(state.db, next, state.claim)).rejects.toThrow("ownership changed");
});
it.each(["registration", "crmContact", "volunteerProfile"])("refuses reassigned parent %s and leaves every row untouched", async delegate => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 const spec = policies.find(s => s.delegate === delegate)!;
 Object.assign(state.rows(delegate)[0], fixture(spec.model, true).row, { id: "subject" });
 const before = JSON.stringify(policies.map(s => state.rows(s.delegate)));
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("ownership changed");
 expect(JSON.stringify(policies.map(s => state.rows(s.delegate)))).toBe(before);
});
it("checks the child's current parent rather than its discovered relationship", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 state.rows("registrationAnswer")[0].registrationId = "neighbor";
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("ownership changed");
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
});
it("does not infer a virtual mailbox or invitation from an owned registration", async () => {
 const state = setup();
 state.rows("virtualRegistration")[0].email = "stranger@example.test";
 state.rows("virtualRegistration")[0].registrationId = "subject";
 state.rows("groupSeat")[0].inviteEmail = "stranger@example.test";
 state.rows("groupSeat")[0].registrationId = "subject";
 const before = JSON.stringify([state.rows("virtualRegistration"), state.rows("groupSeat")]);
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(JSON.stringify([state.rows("virtualRegistration"), state.rows("groupSeat")])).toBe(before);
});
it("SponsorCompTicket erases a restored assignee email without changing another claimant’s address", async () => {
 const state = setup("SponsorCompTicket");
 const seat = () => state.rows("sponsorCompTicket")[0];
 expect(seat()).toMatchObject({ assigneeEmail: email, claimedByEmail: email });
 const recipient = seat().assigneeEmail;
 seat().claimedByEmail = "claimant@example.test";
 const cleared = { ...seat(), assigneeEmail: null, assigneeName: null, lastSentAt: null };
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(seat()).toEqual(cleared);

 seat().assigneeEmail = recipient;
 const observation = await discoverErasure(state.db, subject);
 const pending = await inspectErasureObservation(state.db, observation);
 expect(pending.find(target => target.model === "SponsorCompTicket")?.delta).toEqual({ assigneeEmail: null });
 expect((await executeErasurePass(state.db, observation, state.claim)).rowsUpdated).toBe(1);
 expect(seat()).toEqual(cleared);
});
it.each(["purchaser", "billing"])("TicketOrder preserves the entire other side when only %s matches", async side => {
 const state = setup(), row = state.rows("ticketOrder")[0];
 row[side === "purchaser" ? "billingEmail" : "purchaserEmail"] = "stranger@example.test";
 const before = structuredClone(row), expected = fixture("TicketOrder").terminal;
 const owned = side === "purchaser" ? ["purchaserFirstName", "purchaserLastName", "purchaserEmail"] : ["billingCompany", "billingContactName", "billingEmail", "billingAddress", "taxId"];
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.rows("ticketOrder")[0]).toEqual({ ...before, ...Object.fromEntries(owned.map(field => [field, expected[field]])) });
});
it("verified Clerk ownership erases SessionSignup's alternate mailbox without learning it", async () => {
 const state = setup(); state.rows("sessionSignup")[0].email = "alternate@example.test";
 state.rows("newsletterSubscriber")[1].email = "alternate@example.test";
 const before = structuredClone(state.rows("newsletterSubscriber")[1]);
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.rows("sessionSignup")[0]).toMatchObject(fixture("SessionSignup").terminal);
 expect(state.rows("newsletterSubscriber")[1]).toEqual(before);
});
it("a registration's foreign Clerk ID never expands account ownership", async () => {
 const state = setup(); state.rows("registration")[0].clerkUserId = "user_Bob";
 const before = JSON.stringify(state.rows("userProfile")[1]);
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(JSON.stringify(state.rows("userProfile")[1])).toBe(before);
});
it("phone-only CRM ownership never acquires enrichment authority through an alias on restart", async () => {
 const state = setup(); state.rows("crmContact")[0].email = "stranger@example.test";
 const before = JSON.stringify([state.rows("crmContactEnrichment"), state.rows("crmContactLink")]);
 const first = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 const verify = await discoverErasure(state.db, subject, first.retained);
 expect(verify.ids.CrmContactEnrichment).toEqual([]);
 expect((await executeErasurePass(state.db, verify, state.claim)).rowsUpdated).toBe(0);
 const restart = await discoverErasure(state.db, subject);
 expect(restart.ids.CrmContact).toEqual([]);
 expect(restart.ids.CrmContactEnrichment).toEqual([]);
 expect((await executeErasurePass(state.db, restart, state.claim)).rowsUpdated).toBe(0);
 expect(JSON.stringify([state.rows("crmContactEnrichment"), state.rows("crmContactLink")])).toBe(before);
});
it.each(["auditLog", "dataSubjectRequest", "volunteerProfile"])("a %s failure rolls back earlier writes and returns no anchors", async failWrite => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 const before = JSON.stringify(policies.map(s => state.rows(s.delegate)));
 state.control.failWrite = failWrite;
 if (failWrite === "auditLog") state.control.failMethod = "create";
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("injected write failure");
 expect(state.attempts()).toBe(1);
 if (failWrite === "auditLog") expect(state.calls.some(c => c.transaction && c.method === "updateMany" && c.delegate === "registration")).toBe(true);
 expect(JSON.stringify(policies.map(s => state.rows(s.delegate)))).toBe(before);
 expect(observation.retained).toEqual([]);
});
it("two P2034 rollbacks contribute neither counts nor receipts to the committed third attempt", async () => {
 const state = setup(); state.control.conflicts = 2;
 const result = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.attempts()).toBe(3); expect(result.rowsUpdated).toBe(49);
 expect(state.rows("auditLog")).toHaveLength(3);
 expect(result.retained.filter(r => r.model === "Registration")).toHaveLength(1);
});
it("P2034 exhaustion rolls back all three attempts", async () => {
 const state = setup(); state.control.conflicts = 3;
 const before = JSON.stringify(policies.map(s => state.rows(s.delegate)));
 await expect(executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim)).rejects.toMatchObject({ code: "P2034" });
 expect(state.attempts()).toBe(3); expect(JSON.stringify(policies.map(s => state.rows(s.delegate)))).toBe(before);
});
it("a transfer after a rolled-back attempt cannot retain authority over new-owner answers", async () => {
 const state = setup(); state.control.conflicts = 1;
 state.control.onAttempt = attempt => { if (attempt === 2) Object.assign(state.rows("registration")[0], fixture("Registration", true).row, { id: "subject" }); };
 const before = JSON.stringify(state.rows("registrationAnswer"));
 const observation = await discoverErasure(state.db, subject);
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("ownership changed");
 expect(observation.retained).toEqual([]); expect(JSON.stringify(state.rows("registrationAnswer"))).toBe(before);
 const restart = await discoverErasure(state.db, subject);
 expect(restart.ids.RegistrationAnswer).toEqual([]);
});
it("fresh waiver evidence is a barrier before any write", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 state.rows("volunteerProfile")[0].waiverAcceptances = [{ id: "waiver" }];
 state.rows("volunteerWaiverAcceptance").push({ id: "waiver", profileId: "subject", eventId: "event" });
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("manual review");
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
});
it("inconsistent waiver evidence fails closed", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 state.rows("volunteerProfile")[0].waiverAcceptances = [{ id: "missing" }];
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("Unverifiable waiver");
});
it("a retired worker changes neither subject rows nor retirement evidence", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 Object.assign(state.rows("dataSubjectRequest")[0], { status: "FAILED", activeErasureKey: null, notes: "retired" });
 const before = JSON.stringify(state.rows("dataSubjectRequest"));
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("no longer active");
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
 expect(JSON.stringify(state.rows("dataSubjectRequest"))).toBe(before);
});
it("caps the pass at 5000 rows by default, with a fixed fail-closed reason", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 await expect(executeErasurePass(state.db, observation, state.claim, { maxRows: 1 })).rejects.toThrow("ERASURE_ROW_LIMIT_EXCEEDED");
 const large = { ...observation, ids: { NewsletterSubscriber: Array.from({ length: 5000 }, (_, i) => `row${i}`) } };
 await expect(executeErasurePass(state.db, large, state.claim)).rejects.toThrow("ERASURE_ROW_LIMIT_EXCEEDED");
 expect(state.attempts()).toBe(0);
});
it("a bad write count aborts and rolls back", async () => {
 const state = setup(); state.control.badCount = true;
 const before = JSON.stringify(policies.map(s => state.rows(s.delegate)));
 await expect(executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim)).rejects.toThrow("count mismatch");
 expect(JSON.stringify(policies.map(s => state.rows(s.delegate)))).toBe(before);
});
it("missing delegates, unknown observations and malformed rows never mean empty", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 await expect(executeErasurePass(state.db, { ...observation, ids: { Unknown: ["subject"] } }, state.claim)).rejects.toThrow("Unknown erasure model");
 delete state.rows("registration")[0].email;
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("Invalid ownership");
 state.rows("registration")[0].email = email;
 const missing = { ...state.db, newsletterSubscriber: undefined };
 await expect(discoverErasure(missing as unknown as typeof state.db, subject)).rejects.toThrow("cannot read newsletterSubscriber");
});
it("rewrites historical ledger and process receipts atomically while preserving time and foreign evidence", async () => {
 const state = setup(), oldTime = new Date(1);
 state.rows("dataSubjectRequest").push({ id: "history", subjectEmail: email, type: "EXPORT", status: "COMPLETED", updatedAt: oldTime, notes: "Ada private", resultUrl: "https://example.test/private", requestedByClerkId: "admin" });
 const base = { actorType: "HUMAN", actorId: "admin", createdAt: oldTime, eventId: null };
 state.rows("auditLog").push({ ...base, id: "oldAudit", action: "data_subject.export", entityType: "DataSubjectRequest", entityId: "history", ip: "private", diff: { subjectEmail: email, name: "Ada", phone: "5551234567" } });
 state.rows("domainEvent").push({ ...base, id: "oldEvent", name: "data_subject.export", dispatchedAt: oldTime, payload: { subjectEmail: email, requestId: "history", notes: "private" } });
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.rows("dataSubjectRequest")[1]).toMatchObject({ subjectEmail: state.claim.subjectEmail, notes: "Historical request evidence retained; personal details removed.", resultUrl: null, updatedAt: oldTime });
 for (const delegate of ["auditLog", "domainEvent"]) {
  const row = state.rows(delegate)[2];
  expect(row.createdAt).toEqual(oldTime);
  expect(row[delegate === "auditLog" ? "diff" : "payload"]).toEqual({ subjectKey: state.claim.subjectEmail, requestId: "history", status: "COMPLETED", counts: {} });
 }
 expect(state.rows("domainEvent")[2].dispatchedAt).toEqual(oldTime);
});

const singleFields = Object.entries(fields).flatMap(([model, groups]) => Object.values(groups).flatMap(list => list.split(" ").map(field => [model, field] as const)));
it.each(singleFields)("%s.%s: one dirty field is exactly the pending write, or lost ownership refuses", async (model, field) => {
 const state = setup(), spec = policies.find(s => s.model === model)!;
 const original = structuredClone(state.rows(spec.delegate)[0]);
 const committed = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 const terminal = structuredClone(state.rows(spec.delegate)[0]);
 state.rows(spec.delegate)[0][field] = original[field];
 const observation = await discoverErasure(state.db, subject, committed.retained);
 const selectorLost = ["Session", "SessionSpeaker", "UserBadge", "KarmaLedgerEntry", "McpOAuthAuthorizationCode", "AuditLog", "DomainEvent"].includes(model);
 const restoresSelector = ["speakerClerkUserId", "clerkUserId", "actorId"].includes(field);
 if (selectorLost && !restoresSelector) {
  await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("ownership changed");
  expect(state.rows(spec.delegate)[0][field]).toEqual(original[field]);
  return;
 }
 const targets = await inspectErasureObservation(state.db, observation);
 const target = targets.find(t => t.model === model && t.row.id === "subject")!;
 if (model === "SponsorCompTicket" && (field === "assigneeName" || field === "lastSentAt")) {
  // The claimed-by alias still matches, but an assignee cannot be inferred after their mailbox was cleared.
  expect(target.delta).toEqual({});
  expect((await executeErasurePass(state.db, observation, state.claim)).rowsUpdated).toBe(0);
  expect(state.rows(spec.delegate)[0][field]).toEqual(original[field]);
  state.rows(spec.delegate)[0].assigneeEmail = original.assigneeEmail;
  const reassigned = await discoverErasure(state.db, subject);
  const next = (await inspectErasureObservation(state.db, reassigned)).find(t => t.model === model && t.row.id === "subject")!;
  expect(next.delta).toEqual({ assigneeEmail: null, [field]: null });
  expect((await executeErasurePass(state.db, reassigned, state.claim)).rowsUpdated).toBe(1);
  expect(state.rows(spec.delegate)[0]).toEqual(terminal);
  return;
 }
 expect(Object.keys(target.delta)).toEqual([field]);
 const result = await executeErasurePass(state.db, observation, state.claim);
 expect(result.rowsUpdated).toBe(1);
 expect(state.rows(spec.delegate)[0]).toEqual({ ...terminal, [field]: fixture(model).terminal[field] });
 expect((await inspectErasureObservation(state.db, await discoverErasure(state.db, subject, result.retained))).every(t => Object.keys(t.delta).length === 0)).toBe(true);
});
it("deleted rows need no write, while changed retained rows still require ownership", async () => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 state.rows("newsletterSubscriber").splice(0, 1);
 await executeErasurePass(state.db, observation, state.claim);
 expect(state.rows("newsletterSubscriber")).toEqual([fixture("NewsletterSubscriber", true).row]);
});
it("does not let a keyed receipt candidate for another request become an erasure target", async () => {
 const state = setup();
 state.rows("auditLog").push({ id: "foreignReceipt", actorType: "HUMAN", actorId: "admin", action: "data_subject.erasure", entityType: "DataSubjectRequest", entityId: "foreignRequest", createdAt: new Date(0), diff: { subjectKey: subjectLedgerKey("bob@example.test"), requestId: "foreignRequest", status: "COMPLETED", counts: {} } });
 const before = JSON.stringify(state.rows("auditLog")[2]);
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(JSON.stringify(state.rows("auditLog")[2])).toBe(before);
});
it("a receipt reassigned after discovery aborts the whole pass", async () => {
 const state = setup();
 state.rows("auditLog").push({ id: "oldReceipt", actorType: "HUMAN", actorId: "admin", action: "data_subject.erasure", entityType: "DataSubjectRequest", entityId: "request", createdAt: new Date(0), diff: { subjectEmail: email } });
 const observation = await discoverErasure(state.db, subject);
 (state.rows("auditLog")[2].diff as Record<string, unknown>).subjectEmail = "bob@example.test";
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("Unverifiable process evidence");
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
});

it("binds the observation's account anchor to the active P3 claim", async () => {
 const state = setup("UserProfile"), observation = await discoverErasure(state.db, subject);
 const forged = { ...observation, ids: { ...observation.ids, UserProfile: ["neighbor"] }, subject: { ...observation.subject, clerkIds: ["user_Bob"] } };
 await expect(executeErasurePass(state.db, forged, state.claim)).rejects.toThrow("Erasure claim account mismatch");
 expect(state.attempts()).toBe(0);
});
it("finds a new answer even after its parent registration was already erased", async () => {
 const state = setup("Registration");
 const first = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 state.rows("registrationAnswer").push({ id: "lateAnswer", registrationId: "subject", value: "new private answer" });
 const observation = await discoverErasure(state.db, subject, first.retained);
 expect(observation.ids.RegistrationAnswer).toEqual(["lateAnswer"]);
 expect((await executeErasurePass(state.db, observation, state.claim)).rowsUpdated).toBe(1);
 expect(state.rows("registrationAnswer")[0].value).toBe("[redacted]");
});
it("rejects an unknown reader even when its ID list is empty", async () => {
 const state = setup();
 await expect(readErasureRows(state.db, "Unknown", [])).rejects.toThrow("Unknown erasure reader");
});

it("address-only claims retain account rows linked through an unverified registration", async () => {
 const state = setup();
 state.claim.activeErasureKey = state.claim.subjectEmail;
 state.rows("dataSubjectRequest")[0].activeErasureKey = state.claim.activeErasureKey;
 state.rows("registration")[0].clerkUserId = "user_Bob";
 const addressOnly = subjectCoverageContext({ subjectEmail: email });
 const before = JSON.stringify([state.rows("cfpSubmission")[1], state.rows("userProfile")]);
 const observation = await discoverErasure(state.db, addressOnly);
 expect(observation.subject.clerkIds).toEqual([]);
 expect(observation.ids.UserProfile).toEqual([]);
 expect(observation.ids.CfpSubmission).not.toContain("neighbor");
 await executeErasurePass(state.db, observation, state.claim);
 expect(state.rows("registration")[0]).toMatchObject(fixture("Registration").terminal);
 expect(JSON.stringify([state.rows("cfpSubmission")[1], state.rows("userProfile")])).toBe(before);
});
it.each(["type", "subjectEmail", "activeErasureKey"])("rechecks current request %s before any product mutation", async field => {
 const state = setup(), observation = await discoverErasure(state.db, subject);
 state.rows("dataSubjectRequest")[0][field] = field === "type" ? "EXPORT" : "mismatched";
 const before = JSON.stringify([state.rows("dataSubjectRequest"), ...policies.map(s => state.rows(s.delegate))]);
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("no longer active");
 expect(JSON.stringify([state.rows("dataSubjectRequest"), ...policies.map(s => state.rows(s.delegate))])).toBe(before);
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
});
it.each(["reason", "detail", "code"])("legacy %s evidence remains FAILED in both receipt stores after a pass", async field => {
 const state = setup(), createdAt = new Date(1);
 const base = { actorType: "HUMAN", actorId: "admin", createdAt, eventId: null };
 const evidence = { subjectEmail: email, requestId: "request", [field]: null };
 state.rows("auditLog").push({ ...base, id: "failedAudit", action: "data_subject.erasure", entityType: "DataSubjectRequest", entityId: "request", diff: evidence });
 state.rows("domainEvent").push({ ...base, id: "failedEvent", name: "data_subject.erasure", dispatchedAt: createdAt, payload: evidence });
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 for (const delegate of ["auditLog", "domainEvent"]) {
  const row = state.rows(delegate)[2];
  expect(row.createdAt).toEqual(createdAt);
  expect(row[delegate === "auditLog" ? "diff" : "payload"]).toEqual({ subjectKey: state.claim.subjectEmail, requestId: "request", status: "FAILED", reason: "ERASURE_FAILED", counts: {} });
 }
 expect(state.rows("domainEvent")[2].dispatchedAt).toEqual(createdAt);
});
it.each([
 "PHONE_ONLY_ROWS_RETAINED",
 "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED",
 "UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY",
 "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY",
])("preserves the fixed historical note and receipt reason %s", async reason => {
 const state = setup(), createdAt = new Date(1);
 state.rows("dataSubjectRequest").push({ id: "history", subjectEmail: state.claim.subjectEmail, type: "ERASURE", status: "COMPLETED", updatedAt: createdAt, notes: reason, requestedByClerkId: "admin" });
 const diff = { subjectKey: state.claim.subjectEmail, requestId: "history", status: "COMPLETED", counts: {}, reason };
 state.rows("auditLog").push({ id: "fixedReceipt", actorType: "HUMAN", actorId: "admin", createdAt, action: "data_subject.erasure", entityType: "DataSubjectRequest", entityId: "history", diff });
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.rows("dataSubjectRequest")[1]).toMatchObject({ notes: reason, status: "COMPLETED", updatedAt: createdAt });
 expect(state.rows("auditLog")[2].diff).toEqual(diff);
});

it.each(["Registration", "ScholarshipApplication", "VolunteerProfile", "BroadcastRecipient", "VolunteerSignup", "CommPreference", "CrmContact"])("%s shared-phone neighbour and all its dependents remain byte-for-byte unchanged", async model => {
 const state = setup(), spec = policies.find(s => s.model === model)!;
 state.rows(spec.delegate)[1].phone = "5551234567";
 const before = JSON.stringify(policies.map(s => state.rows(s.delegate)[1]));
 const result = await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(JSON.stringify(policies.map(s => state.rows(s.delegate)[1]))).toBe(before);
 expect(state.rows(spec.delegate)[0].phone).toBeNull();
 expect(result).toMatchObject({ reason: "PHONE_ONLY_ROWS_RETAINED" });
 expect(state.rows("dataSubjectRequest")[0].notes).toBe("PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it.");
 expect(state.rows("auditLog").at(-1)!.diff).toMatchObject({ reason: "PHONE_ONLY_ROWS_RETAINED" });
});
it("omits the phone retention reason when no phone-only candidates exist", async () => {
 const state = setup();
 expect(await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim)).not.toHaveProperty("reason");
 expect(state.rows("auditLog").at(-1)!.diff).not.toHaveProperty("reason");
});
it.each(["NewsletterSubscriber", "VirtualRegistration", "Invitee", "SupportCaseParticipant"])("%s can erase a new subscription and case variants without alias collisions", async model => {
 const state = setup(model), spec = policies.find(s => s.model === model)!;
 const original = structuredClone(state.rows(spec.delegate)[0]);
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 state.rows(spec.delegate).push({ ...original, id: "newRow" }, { ...original, id: "caseRow", email: email.toUpperCase() });
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 const rows = state.rows(spec.delegate).filter(r => r.id !== "neighbor");
 expect(new Set(rows.map(r => r.email)).size).toBe(3);
 expect(rows.every(r => String(r.email).endsWith("@erased.invalid"))).toBe(true);
 expect((await discoverErasure(state.db, subject)).ids[model]).toEqual(["caseRow", "newRow", "subject"]);
});
it("rejects oversized budgets and stops discovery at the first overflowing page", async () => {
 const state = setup("Registration");
 for (let i = 0; i < 250; i++) state.rows("registration").push({ ...fixture("Registration").row, id: `extra${i}` });
 await expect(discoverErasure(state.db, subject, [], 1)).rejects.toThrow("ERASURE_ROW_LIMIT_EXCEEDED");
 expect(state.calls.filter(c => c.delegate === "registration" && c.method === "findMany")).toHaveLength(1);
 await expect(discoverErasure(state.db, subject, [], 5001)).rejects.toThrow("Invalid erasure pass budget");
 const empty = { subject, ids: {}, ledgerIds: [], retained: [] };
 await expect(executeErasurePass(state.db, empty, state.claim, { maxRows: 5001 })).rejects.toThrow("Invalid erasure pass budget");
 expect(state.attempts()).toBe(0);
});
it("adds current owning columns to write predicates", async () => {
 const state = setup("RegistrationAnswer");
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 expect(state.calls.find(c => c.delegate === "registration" && c.method === "updateMany")!.args.where).toEqual({ id: "subject", email, clerkUserId: "user_Ada" });
 expect(state.calls.find(c => c.delegate === "registrationAnswer" && c.method === "updateMany")!.args.where).toEqual({ id: "subject", registrationId: "subject" });
});
it("rejects a phone-only root injected into an observation before writing dependents", async () => {
 const state = setup("RegistrationAnswer"), observation = await discoverErasure(state.db, subject);
 state.rows("registration")[1].phone = "5551234567";
 const forged = { ...observation, ids: { ...observation.ids, Registration: ["neighbor"], RegistrationAnswer: ["neighbor"] } };
 await expect(executeErasurePass(state.db, forged, state.claim)).rejects.toThrow("ownership changed");
 expect(state.calls.filter(c => c.transaction && !c.method.startsWith("find"))).toEqual([]);
});
it("rewrites historical ledger rows using at most 100 IDs per transaction read", async () => {
 const state = setup("NewsletterSubscriber");
 for (let i = 0; i < 201; i++) state.rows("dataSubjectRequest").push({ id: `history${i}`, type: "EXPORT", status: "COMPLETED", subjectEmail: email, updatedAt: new Date(0), notes: "private", requestedByClerkId: "admin" });
 await executeErasurePass(state.db, await discoverErasure(state.db, subject), state.claim);
 const reads = state.calls.filter(c => c.transaction && c.delegate === "dataSubjectRequest" && c.method === "findMany");
 expect(reads.length).toBeGreaterThanOrEqual(3);
 for (const read of reads) expect((read.args.where as { id: { in: string[] } }).id.in.length).toBeLessThanOrEqual(100);
 expect(state.rows("dataSubjectRequest").slice(1).every(r => r.subjectEmail === state.claim.subjectEmail && r.notes === "Historical request evidence retained; personal details removed.")).toBe(true);
});

it.each(["VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration"])("refuses %s after its owned registration link changes", async model => {
 const state = setup(model), spec = policies.find(s => s.model === model)!;
 const row = state.rows(spec.delegate)[0];
 row.email = "alternate@example.test";
 state.rows("registration")[0].email = row.email;
 if ("clerkUserId" in row) row.clerkUserId = null;
 const observation = await discoverErasure(state.db, subject);
 expect(observation.ids[model]).toEqual(["subject"]);
 row.registrationId = "neighbor";
 const before = structuredClone(state.rows(spec.delegate));
 await expect(executeErasurePass(state.db, observation, state.claim)).rejects.toThrow("ownership changed");
 expect(state.rows(spec.delegate)).toEqual(before);
});

it("harvests parent identities once and reuses contact links only in the same snapshot", async () => {
 const state = setup();
 const observation = await discoverErasure(state.db, subject);
 for (const delegate of ["registration", "cfpSubmission"]) expect(state.calls.filter(c => c.delegate === delegate && c.method === "findMany")).toHaveLength(1);
 const linkScans = () => state.calls.filter(c => c.delegate === "crmContactLink" && c.method === "findMany" && "subjectKind" in (c.args.where as object)).length;
 expect(linkScans()).toBe(1);
 await inspectErasureObservation(state.db, observation, true);
 expect(linkScans()).toBe(1);
 await executeErasurePass(state.db, observation, state.claim);
 expect(linkScans()).toBe(2);
});
