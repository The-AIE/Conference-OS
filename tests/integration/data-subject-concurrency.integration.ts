/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Collected by the integration config on the shared throwaway-PostgreSQL harness.
 * Output contains only migration provenance and aggregate case metrics.
 */
import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { runProof } from "./data-subject-proof-helpers";
import { fixture, barrier, proofCase, type Call } from "./data-subject-erasure-fixture";
import { eraseDataSubject } from "../../src/lib/data-subject-rights/erasure-orchestration";
import { createErasureRequest, DSAR_STALE_PROCESSING_MS } from "../../src/lib/data-subject-rights/requests";
import { discoverErasure } from "../../src/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "../../src/lib/data-subject-rights/erasure-pass";
import { verifyErasure } from "../../src/lib/data-subject-rights/erasure-verification";
import { subjectCoverageContext } from "../../src/lib/data-subject-rights/coverage";
import { accountErasureKey, anonymizeEmail, volunteerErasedAlias, subjectLedgerKey } from "../../src/lib/data-subject-rights/alias";
import { ERASURE_PROCESS_ACTION, ERASURE_VERIFIED_ACTION, EXPORT_PROCESS_ACTION } from "../../src/lib/data-subject-rights/receipts";

// Cases run in declaration order; the final scan checks bookkeeping left by every timeline.
describeWithPostgres("layer 3 admission and erasure concurrency (#489)", getDb => {
let f: ReturnType<typeof fixture>, db: ReturnType<typeof fixture>["db"];
let before: ReturnType<typeof fixture>["metrics"];
const ACTIVE = "An erasure request is already processing for this subject";
beforeAll(() => proofCase(async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  f = fixture(getDb()); db = f.wrap(f.db);
  console.log(JSON.stringify({ proof: "erasure", ...await f.provenance() }));
  await f.seed();
})());
beforeEach(() => { before = { ...f.metrics }; });
afterEach(() => {
  delete f.hooks.query; delete f.hooks.beforeCommit; delete f.hooks.afterCommit; f.verified.clear();
  assert.ok(f.metrics.queries - before.queries < 5000, "Per-case query budget");
});
afterAll(() => proofCase(async () => {
  try {
    if (f) await runProof(async () => {
      assert.ok(f.metrics.maxTransactionMs < 60000, "Transaction duration budget");
      console.log(JSON.stringify({ proof: "erasure", ...f.metrics }));
    }, [f.cleanup], [f.close]);
  } finally { vi.unstubAllEnvs(); }
})());
async function failed(work: Promise<unknown>, message: string) {
  await assert.rejects(work, error => error instanceof Error && error.message === message);
}
async function ledger(address: string) {
  return f.db.dataSubjectRequest.findMany({ where: { subjectEmail: subjectLedgerKey(address) }, orderBy: { createdAt: "asc" } });
}
async function state(address: string, status: string) {
  const rows = await ledger(address);
  assert.ok(rows.length > 0);
  assert.equal(rows.at(-1)?.status, status);
  if (status !== "PROCESSING") assert.equal(rows.at(-1)?.activeErasureKey, null);
  return rows.at(-1)!;
}
async function erase(address: string, subjectPhone?: string) {
  return eraseDataSubject(db, { ...f.input(address), ...(subjectPhone ? { subjectPhone } : {}) });
}
async function admit(address: string) { return createErasureRequest(db, f.input(address)); }
async function finishClaim(address: string) {
  // Orchestration restart retires the stale claim and verifies actual stored rows.
  const rows = await ledger(address);
  await f.db.dataSubjectRequest.update({ where: { id: rows.at(-1)!.id }, data: { updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) } });
  await erase(address);
}
  it("one-connection discovery, expiry fields, phone-only and erased-parent answers", proofCase(async () => {
    const email = f.email("expiry"), phone = "2025550147", expires = new Date("2030-01-01T00:00:00Z");
    const registration = await f.registration("expiry", email, { emailVerifyExpiresAt: expires, phoneVerifyExpiresAt: expires, transferTokenExpiresAt: expires });
    const phoneOnly = await f.registration("phone", f.email("alternate"), { phone });
    const erasedParent = await f.registration("old-parent", anonymizeEmail(email), { firstName: "Redacted", lastName: "Redacted" });
    for (const parent of [registration, phoneOnly, erasedParent]) await f.db.registrationAnswer.create({ data: { registrationId: parent.id, questionId: f.id("question"), value: { text: email } } });
    const before = await f.db.registration.findMany({ where: { eventId: f.id("event") }, orderBy: { id: "asc" } });
    const count = f.metrics.queries;
    const observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email, phones: [phone] }));
    assert.equal(observation.ids.Registration.length, 2);
    assert.equal(observation.phoneOnlyRetained, true);
    assert.ok(f.metrics.queries - count < 500, "Bound discovery queries");
    assert.deepEqual(await f.db.registration.findMany({ where: { eventId: f.id("event") }, orderBy: { id: "asc" } }), before);
    const result = await erase(email, phone);
    const after = await f.db.registration.findUniqueOrThrow({ where: { id: registration.id } });
    assert.equal(after.emailVerifyExpiresAt, null); assert.equal(after.phoneVerifyExpiresAt, null); assert.equal(after.transferTokenExpiresAt, null);
    assert.equal(after.email, anonymizeEmail(email));
    assert.deepEqual(await f.db.registration.findUniqueOrThrow({ where: { id: phoneOnly.id } }), phoneOnly);
    assert.equal(result.reason, "PHONE_ONLY_ROWS_RETAINED");
    const answers = await f.db.registrationAnswer.findMany({ where: { registrationId: { in: [registration.id, phoneOnly.id, erasedParent.id] } } });
    assert.equal(answers.length, 3);
    assert.ok(answers.filter(row => row.registrationId !== phoneOnly.id).every(row => row.value === "[redacted]"));
    assert.deepEqual(answers.find(row => row.registrationId === phoneOnly.id)?.value, { text: email });
    assert.equal(result.registrationsUpdated, 1);
    await state(email, "COMPLETED");
  }), 60_000);
  it("two-party TicketOrder preserves other party and financial fields", proofCase(async () => {
    for (const side of ["purchaser", "billing"] as const) {
      const email = f.email(`order-${side}`), other = f.email("other");
      const row = await f.db.ticketOrder.create({ data: { id: f.id(`order-${side}`), requestKey: f.id(`key-${side}`), eventId: f.id("event"),
        purchaserEmail: side === "purchaser" ? email : other, purchaserFirstName: "Purchaser", purchaserLastName: "Person",
        billingEmail: side === "billing" ? email : other, billingContactName: "Billing Person", billingCompany: "Shared Company",
        billingAddress: "Synthetic address", taxId: "synthetic-tax", amountCents: 12345, dueAt: new Date(), purchaseOrderNumber: "synthetic-po" } });
      await erase(email);
      const after = await f.db.ticketOrder.findUniqueOrThrow({ where: { id: row.id } });
      const preserved = side === "purchaser" ? ["billingEmail", "billingContactName", "billingCompany", "billingAddress", "taxId"] as const
        : ["purchaserEmail", "purchaserFirstName", "purchaserLastName"] as const;
      for (const key of [...preserved, "amountCents", "currency", "paymentStatus", "paymentMethod", "dueAt", "eventId", "purchaseOrderNumber"] as const) assert.deepEqual(after[key], row[key]);
      assert.equal(side === "purchaser" ? after.purchaserEmail : after.billingEmail, anonymizeEmail(email));
    }
  }), 60_000);
  it("catalog-only subject and shared config preserved", proofCase(async () => {
    const email = f.email("catalog"), pref = await f.preference("catalog", email);
    const config = await f.db.organization.create({ data: { id: f.id("org"), name: "Shared company", blurb: email } });
    const event = await f.db.event.findUniqueOrThrow({ where: { id: f.id("event") } });
    const company = await f.db.sponsor.create({ data: { id: f.id("company"), companyName: "Shared company", contactName: "Synthetic", contactEmail: email } });
    const linked = await f.db.session.create({ data: { id: f.id("linked-session"), eventId: event.id, title: email, description: email, startTime: new Date(), endTime: new Date() } });
    await erase(email);
    assert.equal((await f.db.commPreference.findUniqueOrThrow({ where: { id: pref.id } })).email, volunteerErasedAlias(email, pref.id));
    assert.deepEqual(await f.db.organization.findUniqueOrThrow({ where: { id: config.id } }), config);
    assert.deepEqual(await f.db.event.findUniqueOrThrow({ where: { id: event.id } }), event);
    assert.deepEqual(await f.db.sponsor.findUniqueOrThrow({ where: { id: company.id } }), company);
    assert.deepEqual(await f.db.session.findUniqueOrThrow({ where: { id: linked.id } }), linked);
  }), 60_000);
  it("two same-event volunteer profiles and stable no-op rerun", proofCase(async () => {
    const email = f.email("volunteer");
    for (const suffix of ["one", "two"]) await f.db.volunteerProfile.create({ data: { id: f.id(`volunteer-${suffix}`), eventId: f.id("event"), email,
      emailNormalized: f.email(`normalized-${suffix}`), name: "Synthetic Volunteer", internalNotes: email } });
    const result = await erase(email); assert.equal(result.volunteerProfilesUpdated, 2);
    const where = { id: { in: [f.id("volunteer-one"), f.id("volunteer-two")] } };
    const rows = await f.db.volunteerProfile.findMany({ where, orderBy: { id: "asc" } });
    assert.equal(rows.length, 2); assert.notEqual(rows[0].email, rows[1].email);
    assert.ok(rows.every(row => row.internalNotes === "" && row.status === "WITHDRAWN"));
    const second = await erase(email); assert.equal(second.alreadyErased, true);
    assert.deepEqual(await f.db.volunteerProfile.findMany({ where, orderBy: { id: "asc" } }), rows);
  }), 60_000);
  it("actor-only logs and legacy nested/key/plaintext receipts have safe bookkeeping", proofCase(async () => {
    const email = f.email("legacy"), account = "user_" + f.id("account"), phone = "2025550198", name = "Synthetic Confidential";
    f.verified.set(email, [account]);
    const old = await f.db.dataSubjectRequest.create({ data: { id: f.id("legacy-request"), eventId: f.id("event"), subjectEmail: email,
      type: "EXPORT", status: "FAILED", requestedByClerkId: "admin_proof", notes: `${email} ${phone} ${name}`, resultUrl: `https://example.invalid/${email}` } });
    for (const [suffix, payload] of [["nested", { subjectEmail: email, context: { contact: email } }], ["key", { subjectEmail: email, context: { [email]: phone } }], ["plain", { subjectEmail: email, name, phone }]] as const) {
      await f.db.auditLog.create({ data: { id: f.id(`legacy-${suffix}`), actorType: "SYSTEM", actorId: "data-subject-erasure", action: EXPORT_PROCESS_ACTION,
        entityType: "DataSubjectRequest", entityId: old.id, diff: payload } });
    }
    await f.db.domainEvent.create({ data: { id: f.id("legacy-domain"), name: EXPORT_PROCESS_ACTION, actorType: "SYSTEM", actorId: "data-subject-erasure", payload: { requestId: old.id, subjectEmail: email, context: { [email]: name } } } });
    const actor = await f.db.auditLog.create({ data: { id: f.id("actor-log"), actorType: "HUMAN", actorId: account, action: "proof.action", entityType: "Proof", entityId: "synthetic", diff: { [email]: { phone, name } } } });
    const foreign = await f.db.auditLog.create({ data: { id: f.id("foreign-log"), actorType: "HUMAN", actorId: "user_" + f.id("foreign"), action: "proof.action", entityType: "Proof", entityId: "synthetic", diff: { email } } });
    await erase(email, phone);
    const requests = await ledger(email), ids = requests.map(row => row.id);
    const logs = await f.db.auditLog.findMany({ where: { OR: [{ id: actor.id }, { entityId: { in: ids } }] } });
    const events = await f.db.domainEvent.findMany({ where: { OR: ids.map(requestId => ({ payload: { path: ["requestId"], equals: requestId } })) } });
    assert.ok(logs.length >= 6); assert.ok(events.length >= 2);
    const stored = JSON.stringify({ requests, logs: logs.filter(row => row.id !== actor.id), events });
    const ordinary = JSON.stringify(await f.db.auditLog.findUniqueOrThrow({ where: { id: actor.id } }));
    for (const value of [email, phone]) assert.equal(ordinary.includes(value), false);
    for (const value of [email, phone, name]) assert.equal(stored.includes(value), false, "Stored bookkeeping excludes plaintext identifiers");
    assert.deepEqual(await f.db.auditLog.findUniqueOrThrow({ where: { id: foreign.id } }), foreign);
  }), 60_000);
  it("unverified registration account never expands erasure ownership", proofCase(async () => {
    const email = f.email("unverified"), account = "user_" + f.id("unverified-account");
    await f.registration("unverified", email, { clerkUserId: account });
    const foreign = await f.db.commPreference.create({ data: { id: f.id("foreign-account-pref"), clerkUserId: account, email: f.email("foreign-account"), channel: "email", category: "marketing" } });
    const cfp = await f.db.cfpSubmission.create({ data: { id: f.id("foreign-cfp"), eventId: f.id("event"), clerkUserId: account,
      email: foreign.email, firstName: "Foreign", lastName: "Person", bio: "Foreign biography", talkTitle: "Synthetic", talkAbstract: "Synthetic", talkFormat: "SESSION", talkLevel: "ALL_LEVELS" } });
    const result = await erase(email);
    assert.deepEqual(await f.db.cfpSubmission.findUniqueOrThrow({ where: { id: cfp.id } }), cfp);
    assert.equal(result.reason, "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED");
    assert.deepEqual(await f.db.commPreference.findUniqueOrThrow({ where: { id: foreign.id } }), foreign);
  }), 60_000);
  it("real P2034 after owned-row read rolls back and retries stored writes", proofCase(async () => {
    const email = f.email("conflict"), row = await f.preference("conflict", email);
    const claim = await admit(email), observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email }));
    const before = f.metrics.conflicts;
    let armed = true;
    f.hooks.query = async call => {
      const result = await call.run();
      if (armed && call.tx && call.model === "commPreference" && call.method === "findMany") {
        armed = false;
        await f.rival.commPreference.update({ where: { id: row.id }, data: { optedIn: false } });
      }
      return result;
    };
    const pass = await executeErasurePass(db, observation, claim);
    assert.equal(armed, false); assert.equal(f.metrics.conflicts - before, 1); assert.equal(pass.rowsUpdated, 1);
    const after = await f.db.commPreference.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(after.email, volunteerErasedAlias(email, row.id)); assert.equal(after.optedIn, false);
    assert.equal(await f.db.auditLog.count({ where: { entityId: claim.id, action: ERASURE_PROCESS_ACTION } }), 1);
    assert.equal((await verifyErasure(db, observation.subject, pass.retained, claim)).pending, false);
    delete f.hooks.query; await finishClaim(email);
  }), 60_000);
  it("real serialization exhaustion maps to fixed failure and preserves competing writes", proofCase(async () => {
    const email = f.email("exhaust"), row = await f.preference("exhaust", email), before = f.metrics.conflicts;
    let updates = 0, competing = row;
    f.hooks.query = async call => {
      const result = await call.run();
      if (call.tx && call.model === "commPreference" && call.method === "findMany" && Array.isArray(result) && result.some(item => item.id === row.id)) {
        updates++; competing = await f.rival.commPreference.update({ where: { id: row.id }, data: { optedIn: updates % 2 === 0 } });
      }
      return result;
    };
    await failed(erase(email), "ERASURE_FAILED");
    assert.equal(updates, 3); assert.equal(f.metrics.conflicts - before, 3);
    assert.deepEqual(await f.db.commPreference.findUniqueOrThrow({ where: { id: row.id } }), competing);
    assert.equal(competing.email, email);
    const request = await state(email, "FAILED"); assert.equal(request.notes, "ERASURE_FAILED");
    assert.equal(await f.db.auditLog.count({ where: { entityId: request.id } }), 0);
  }), 60_000);
  it("rollback before commit and restart uses stored rows", proofCase(async () => {
    const email = f.email("rollback"), row = await f.registration("rollback", email);
    const claim = await admit(email), observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email }));
    const crashClient = f.makeClient();
    f.hooks.beforeCommit = async () => { throw new Error("Synthetic crash before commit"); };
    await failed(executeErasurePass(f.wrap(crashClient), observation, claim), "Synthetic crash before commit");
    assert.deepEqual(await f.db.registration.findUniqueOrThrow({ where: { id: row.id } }), row);
    assert.equal(await f.db.auditLog.count({ where: { entityId: claim.id } }), 0);
    delete f.hooks.beforeCommit;
    await crashClient.$disconnect();
    await finishClaim(email);
    assert.equal((await f.db.registration.findUniqueOrThrow({ where: { id: row.id } })).email, anonymizeEmail(email));
    assert.equal((await ledger(email)).filter(row => row.status === "COMPLETED").length, 1);
  }), 60_000);
  it("restart after pass commit before verification preserves aliases and tokens", proofCase(async () => {
    const email = f.email("restart"), row = await f.registration("restart", email);
    const claim = await admit(email), observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email }));
    const crashClient = f.makeClient();
    await executeErasurePass(f.wrap(crashClient), observation, claim);
    const committed = await f.db.registration.findUniqueOrThrow({ where: { id: row.id } });
    await state(email, "PROCESSING");
    await crashClient.$disconnect();
    const fresh = f.makeClient();
    await fresh.dataSubjectRequest.update({ where: { id: claim.id }, data: { updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) } });
    await eraseDataSubject(f.wrap(fresh), f.input(email));
    assert.deepEqual(await fresh.registration.findUniqueOrThrow({ where: { id: row.id } }), committed);
    const rows = await ledger(email); assert.deepEqual(rows.map(row => row.status), ["FAILED", "COMPLETED"]);
  }), 60_000);
  it.each([[false, "post-commit insertion forces pass two"], [true, "dirty third verification fails after three committed passes"]] as const)("%s: %s", proofCase(async (continuous: boolean, _name: string) => {
    const email = f.email(continuous ? "continuous" : "pass-two");
    await f.preference(continuous ? "continuous" : "pass-two", email);
    let pass = 0, wrotePass = false;
    f.hooks.query = async call => {
      if (call.tx && call.model === "auditLog" && call.method === "create" && (call.args[0] as { data: { action: string } }).data.action === ERASURE_PROCESS_ACTION) wrotePass = true;
      return call.run();
    };
    f.hooks.afterCommit = async () => {
      if (!wrotePass) return;
      wrotePass = false; pass++;
      if (continuous || pass === 1) await f.preference(`${continuous ? "continuous" : "late"}-${pass}`, email);
    };
    if (continuous) await failed(erase(email), "ERASURE_VERIFICATION_INCOMPLETE"); else await erase(email);
    assert.equal(pass, continuous ? 3 : 2);
    const request = await state(email, continuous ? "FAILED" : "COMPLETED");
    assert.equal(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_PROCESS_ACTION } }), pass);
    assert.equal(await f.db.commPreference.count({ where: { email } }), continuous ? 1 : 0);
    assert.equal(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_VERIFIED_ACTION } }), continuous ? 0 : 1);
  }), 60_000);
  it("final receipt failure rolls completion back but preserves committed erasure", proofCase(async () => {
    const email = f.email("receipt-failure"), row = await f.preference("receipt-failure", email);
    f.hooks.query = async call => {
      if (call.tx && call.model === "domainEvent" && call.method === "create") throw new Error("Synthetic final receipt failure");
      return call.run();
    };
    await failed(erase(email), "ERASURE_FAILED");
    const request = await state(email, "FAILED");
    assert.equal((await f.db.commPreference.findUniqueOrThrow({ where: { id: row.id } })).email, volunteerErasedAlias(email, row.id));
    assert.equal(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_VERIFIED_ACTION } }), 0);
    assert.equal(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_PROCESS_ACTION } }), 1);
  }), 60_000);
  it("waiver inserted after discovery blocks pass and new profile is discovered", proofCase(async () => {
    const email = f.email("waiver");
    const profile = await f.db.volunteerProfile.create({ data: { id: f.id("waiver-profile"), eventId: f.id("event"), email, emailNormalized: email, name: "Synthetic" } });
    const claim = await admit(email), observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email }));
    const version = await f.rival.volunteerWaiverVersion.create({ data: { id: f.id("waiver-version"), eventId: f.id("event"), version: 1, text: "Synthetic waiver", textSha256: "synthetic", createdById: "admin_proof" } });
    const acceptance = await f.rival.volunteerWaiverAcceptance.create({ data: { id: f.id("waiver-acceptance"), eventId: f.id("event"), profileId: profile.id,
      waiverVersionId: version.id, textSnapshot: version.text, textSha256: version.textSha256, typedName: "Synthetic" } });
    await assert.rejects(executeErasurePass(db, observation, claim), error => error instanceof Error && error.message === "Volunteer waiver acceptance requires manual review before erasure");
    assert.deepEqual(await f.db.volunteerProfile.findUniqueOrThrow({ where: { id: profile.id } }), profile);
    assert.deepEqual(await f.db.volunteerWaiverAcceptance.findUniqueOrThrow({ where: { id: acceptance.id } }), acceptance);
    await f.db.volunteerWaiverAcceptance.delete({ where: { id: acceptance.id } });
    const pass = await executeErasurePass(db, observation, claim);
    const added = await f.rival.volunteerProfile.create({ data: { id: f.id("waiver-new-profile"), eventId: f.id("event"), email, emailNormalized: f.email("new-normalized"), name: "Synthetic" } });
    const verify = await verifyErasure(db, observation.subject, pass.retained, claim);
    assert.equal(verify.pending, true); assert.ok(verify.observation.ids.VolunteerProfile.includes(added.id));
    await finishClaim(email);
  }), 60_000);
  it.each([[false, "address admitted unverified then verified account mailbox refused"], [true, "account claim then delayed address admission refused"]] as const)("%s: %s", proofCase(async (reverse: boolean, _name: string) => {
    const first = f.email(`claim-${reverse}-a`), second = f.email(`claim-${reverse}-b`), account = "user_" + f.id(`account-${reverse}`);
    if (reverse) { f.verified.set(first, [account]); f.verified.set(second, [account]); }
    const request = await admit(first);
    const original = await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: request.id } });
    f.verified.set(first, [account]); f.verified.set(second, [account]);
    if (reverse) {
      // The second mailbox's initial lookup precedes verification; the in-tx refresh sees it.
      let reads = 0;
      f.verified.delete(second);
      f.hooks.query = async call => {
        const result = await call.run();
        if (call.tx && call.model === "dataSubjectRequest" && call.method === "findMany" && ++reads === 1) f.verified.set(second, [account]);
        return result;
      };
    }
    await failed(admit(second), ACTIVE);
    assert.deepEqual(await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: request.id } }), original);
    assert.equal((await ledger(second)).length, 0);
    assert.equal(await f.db.dataSubjectRequest.count({ where: { subjectEmail: { in: [subjectLedgerKey(first), subjectLedgerKey(second)] }, status: "PROCESSING" } }), 1);
    delete f.hooks.query;
    await finishClaim(first);
    const next = await admit(second); assert.equal(next.status, "PROCESSING");
    await finishClaim(second);
  }), 60_000);
  it("simultaneous address admissions use SSI retries and refreshed provider evidence", proofCase(async () => {
    const a = f.email("race-a"), b = f.email("race-b"), account = "user_" + f.id("race-account"), gate = barrier();
    const initialReads = f.providerReads(), before = f.metrics.conflicts;
    let arrivals = 0;
    const committed = barrier();
    const boundary = (second: boolean) => ({ afterCommit: second ? undefined : committed, query: async (call: Call) => {
      const result = await call.run();
      if (call.tx && call.model === "dataSubjectRequest" && call.method === "findMany" && arrivals < 2) {
        arrivals++; if (arrivals === 2) { f.verified.set(a, [account]); f.verified.set(b, [account]); }
        await gate();
        if (second) await committed();
      }
      return result;
    } });
    const results = await Promise.allSettled([createErasureRequest(f.wrap(f.db, boundary(false)), f.input(a)), createErasureRequest(f.wrap(f.rival, boundary(true)), f.input(b))]);
    assert.equal(arrivals, 2); assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(rejected.reason.message, ACTIVE); assert.equal(f.metrics.conflicts - before, 1);
    assert.ok(f.providerReads() - initialReads >= 5, "Retry refreshed provider evidence");
    const rows = await f.db.dataSubjectRequest.findMany({ where: { subjectEmail: { in: [subjectLedgerKey(a), subjectLedgerKey(b)] } } });
    assert.equal(rows.length, 1); assert.equal(rows[0].status, "PROCESSING");
    assert.equal(rows[0].notes, "Erasure in progress");
    assert.equal(rows[0].activeErasureKey, accountErasureKey(account));
    const winner = rows[0].subjectEmail === subjectLedgerKey(a) ? a : b;
    await failed(admit(winner === a ? b : a), ACTIVE);
    assert.deepEqual(await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: rows[0].id } }), rows[0]);
    await finishClaim(winner);
  }), 60_000);
  it.each([[true, "same-address concurrent admission keeps one claim"], [false, "two verified mailboxes concurrently share one account claim"]] as const)("%s: %s", proofCase(async (sameAddress: boolean, _name: string) => {
    const first = f.email(`exclusive-${sameAddress}-a`), second = sameAddress ? first : f.email("exclusive-b");
    const registration = await f.registration(`exclusive-row-${sameAddress}`, first);
    const other = await f.registration(`exclusive-unrelated-${sameAddress}`);
    const verifiedAccount = "user_" + f.id("exclusive-account");
    if (!sameAddress) for (const email of [first, second]) f.verified.set(email, [verifiedAccount]);
    const read = barrier(), committed = barrier();
    let arrivals = 0;
    const boundary = (secondClient: boolean) => ({ afterCommit: secondClient ? undefined : committed,
      query: async (call: Call) => {
        const result = await call.run();
        if (call.tx && call.model === "dataSubjectRequest" && call.method === "findMany" && arrivals < 2) {
          arrivals++; await read(); if (secondClient) await committed();
        }
        return result;
      },
    });
    const results = await Promise.allSettled([createErasureRequest(f.wrap(f.db, boundary(false)), f.input(first)),
      createErasureRequest(f.wrap(f.rival, boundary(true)), f.input(second))]);
    assert.equal(arrivals, 2);
    assert.equal(results[0].status, "fulfilled"); assert.equal(results[1].status, "rejected");
    assert.equal((results[1] as PromiseRejectedResult).reason.message, ACTIVE);
    const fresh = f.makeClient();
    const rows = await fresh.dataSubjectRequest.findMany({ where: { subjectEmail: { in: [subjectLedgerKey(first), subjectLedgerKey(second)] } } });
    assert.equal(rows.length, 1); assert.equal(rows[0].status, "PROCESSING"); assert.equal(rows[0].notes, "Erasure in progress");
    if (!sameAddress) {
      const expectedAccountKey = accountErasureKey(verifiedAccount);
      assert.ok(expectedAccountKey?.startsWith("dsa1."));
      assert.equal(rows[0].activeErasureKey, expectedAccountKey);
    }
    assert.deepEqual(await fresh.registration.findUniqueOrThrow({ where: { id: registration.id } }), registration);
    assert.equal(await fresh.auditLog.count({ where: { entityId: rows[0].id } }), 0);
    const snapshot = rows[0]; await failed(admit(second), ACTIVE);
    assert.deepEqual(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: snapshot.id } }), snapshot);
    await finishClaim(first);
    const final = await fresh.dataSubjectRequest.findMany({ where: { subjectEmail: { in: [subjectLedgerKey(first), subjectLedgerKey(second)] } } });
    assert.equal(final.length, 2); // Retired first claim plus one verified restart.
    assert.equal(final.filter(row => row.status === "FAILED").length, 1);
    const retired = final.find(row => row.id === snapshot.id);
    assert.equal(retired?.status, "FAILED");
    assert.equal(retired?.notes, "ERR_JOB_004: stale PROCESSING request retired before an admin retry; completion was not verified.");
    const completed = final.filter(row => row.status === "COMPLETED");
    assert.equal(completed.length, 1);
    assert.notEqual(completed[0].id, snapshot.id);
    assert.ok(final.every(row => row.activeErasureKey === null && row.resultUrl === null));
    const erased = await fresh.registration.findUniqueOrThrow({ where: { id: registration.id } });
    assert.deepEqual({
      firstName: erased.firstName,
      lastName: erased.lastName,
      email: erased.email,
      phone: erased.phone,
      emailVerifyTokenHash: erased.emailVerifyTokenHash,
      emailVerifyExpiresAt: erased.emailVerifyExpiresAt,
      phoneVerifyCodeHash: erased.phoneVerifyCodeHash,
      phoneVerifyExpiresAt: erased.phoneVerifyExpiresAt,
      transferTokenHash: erased.transferTokenHash,
      transferTokenExpiresAt: erased.transferTokenExpiresAt,
    }, {
      firstName: "Redacted",
      lastName: "Redacted",
      email: anonymizeEmail(first),
      phone: null,
      emailVerifyTokenHash: null,
      emailVerifyExpiresAt: null,
      phoneVerifyCodeHash: null,
      phoneVerifyExpiresAt: null,
      transferTokenHash: null,
      transferTokenExpiresAt: null,
    });
    assert.deepEqual(await fresh.registration.findUniqueOrThrow({ where: { id: other.id } }), other);
    assert.equal(await fresh.auditLog.count({ where: { entityId: completed[0].id, action: ERASURE_VERIFIED_ACTION } }), 1);
    assert.equal(await fresh.domainEvent.count({ where: { name: ERASURE_VERIFIED_ACTION, payload: { path: ["requestId"], equals: completed[0].id } } }), 1);
    assert.equal(await fresh.dataSubjectRequest.count({ where: { subjectEmail: { in: [subjectLedgerKey(first), subjectLedgerKey(second)] }, type: "EXPORT" } }), 0);
    await fresh.$disconnect();
  }), 60_000);
  it("admission serialization exhaustion maps to admission busy without a partial claim", proofCase(async () => {
    const email = f.email("admission-exhaust"), claim = await admit(email);
    const stale = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 10000);
    await f.db.dataSubjectRequest.update({ where: { id: claim.id }, data: { updatedAt: stale } });
    const before = f.metrics.conflicts;
    let writes = 0;
    f.hooks.query = async call => {
      const result = await call.run();
      if (call.tx && call.model === "dataSubjectRequest" && call.method === "findMany" &&
          (call.args[0] as { where: { status?: string } }).where.status === "PROCESSING") {
        await f.rival.dataSubjectRequest.update({ where: { id: claim.id }, data: { updatedAt: new Date(stale.getTime() + ++writes) } });
      }
      return result;
    };
    await failed(admit(email), "Erasure admission is busy. Please try again later.");
    assert.equal(writes, 3); assert.equal(f.metrics.conflicts - before, 3);
    const rows = await ledger(email);
    assert.equal(rows.length, 1); assert.equal(rows[0].id, claim.id); assert.equal(rows[0].status, "PROCESSING");
    assert.equal(rows[0].activeErasureKey, claim.activeErasureKey); assert.equal(rows[0].notes, claim.notes);
    assert.equal(await f.db.auditLog.count({ where: { entityId: claim.id } }), 0);
    delete f.hooks.query; await finishClaim(email);
  }), 60_000);
  it("ownership transfer during retry retains new owner answers and resumes safely", proofCase(async () => {
    const email = f.email("transfer"), row = await f.registration("transfer", email);
    const answer = await f.db.registrationAnswer.create({ data: { registrationId: row.id, questionId: f.id("question"), value: "New owner's answer" } });
    let armed = true;
    const before = f.metrics.conflicts;
    f.hooks.query = async call => {
      const result = await call.run();
      if (armed && call.tx && call.model === "registration" && call.method === "findMany") {
        armed = false;
        await f.rival.registration.update({ where: { id: row.id }, data: { email: f.email("new-owner"), transferredAt: new Date() } });
      }
      return result;
    };
    await failed(erase(email), "ERASURE_FAILED");
    assert.equal(armed, false); assert.equal(f.metrics.conflicts - before, 1);
    const transferred = await f.db.registration.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(transferred.email, f.email("new-owner"));
    assert.deepEqual(await f.db.registrationAnswer.findUniqueOrThrow({ where: { id: answer.id } }), answer);
    delete f.hooks.query;
    await erase(email);
    assert.deepEqual(await f.db.registration.findUniqueOrThrow({ where: { id: row.id } }), transferred);
    assert.deepEqual(await f.db.registrationAnswer.findUniqueOrThrow({ where: { id: answer.id } }), answer);
  }), 60_000);
  it("failed proof assertions still clean actual synthetic rows", proofCase(async () => {
    const nested = fixture(getDb());
    await assert.rejects(runProof(async () => {
      await nested.seed(); await nested.preference("cleanup");
      assert.fail("Synthetic failing assertion");
    }, [nested.cleanup], [nested.close]), AggregateError);
    assert.equal(await f.db.event.count({ where: { id: nested.id("event") } }), 0);
    assert.equal(await f.db.commPreference.count({ where: { id: nested.id("cleanup") } }), 0);
  }), 60_000);
  it("retired claim cannot write or overwrite replacement evidence", proofCase(async () => {
    const email = f.email("takeover"), row = await f.preference("takeover", email);
    const old = await admit(email), observation = await discoverErasure(db, subjectCoverageContext({ subjectEmail: email }));
    await f.rival.dataSubjectRequest.update({ where: { id: old.id }, data: { updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) } });
    const replacement = await admit(email);
    await failed(executeErasurePass(db, observation, old), "Erasure claim is no longer active");
    assert.deepEqual(await f.db.commPreference.findUniqueOrThrow({ where: { id: row.id } }), row);
    assert.equal((await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: replacement.id } })).status, "PROCESSING");
    assert.equal((await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: old.id } })).status, "FAILED");
    await finishClaim(email);
  }), 60_000);
  it("all fixture process bookkeeping excludes plaintext subject identifiers", proofCase(async () => {
    const requests = await f.db.dataSubjectRequest.findMany({ where: { eventId: f.id("event") } });
    assert.ok(requests.length >= 30);
    assert.equal(requests.filter(row => row.status === "PROCESSING").length, 0);
    const ids = requests.map(row => row.id);
    const logs = await f.db.auditLog.findMany({ where: { entityType: "DataSubjectRequest", entityId: { in: ids } } });
    const events = await f.db.domainEvent.findMany({ where: { OR: ids.map(requestId => ({ payload: { path: ["requestId"], equals: requestId } })) } });
    assert.ok(logs.length > requests.length); assert.ok(events.length > 10);
    const stored = JSON.stringify({ requests, logs, events });
    for (const identifier of [...f.emails, "Synthetic", "Purchaser", "Person", "Billing Person", "2025550147", "2025550198"]) {
      assert.equal(stored.includes(identifier), false, "All stored process bookkeeping excludes plaintext identifiers");
    }
  }), 60_000);
}, { runChild: createSetsidPostgresRunner() });
