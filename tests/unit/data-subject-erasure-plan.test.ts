/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { skip } from "@prisma/client/runtime/client";
import { anonymizeEmail, legacyAnonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import { PRIMARY_WRITE_FIELDS } from "@/lib/data-subject-rights/inventory";
import { PRIMARY_MODELS } from "@/lib/data-subject-rights/primary-models";
import { ERASURE_TOKEN, planErasure, type ErasurePolicy } from "@/lib/data-subject-rights/erasure-plan";

const email = "ada@example.test";
const foreign = "bob@example.test";
const owned = { owned: true } as const;
const subject = subjectCoverageContext({ subjectEmail: email, phones: ["5551234567"], clerkIds: ["user_Ada"] });
const token = `erased.${"a".repeat(64)}`;
type Row = Record<string, unknown> & { id: string };
type Oracle = { model: keyof typeof PRIMARY_WRITE_FIELDS; dirty: Record<string, unknown>; terminal: Record<string, unknown> };

// Literal payloads are independent of the catalog and planner, including all expiry columns.
function oracles(): Oracle[] {
  const alias = anonymizeEmail(email);
  const rowAlias = volunteerErasedAlias(email, "row-1");
  return [
    { model: "Registration", dirty: {
      firstName: "Ada", lastName: "Example", email, phone: "5551234567", emailVerifyTokenHash: "verify",
      emailVerifyExpiresAt: new Date(0), phoneVerifyCodeHash: "code", phoneVerifyExpiresAt: new Date(0),
      transferTokenHash: "transfer", transferTokenExpiresAt: new Date(0),
    }, terminal: {
      firstName: "Redacted", lastName: "Redacted", email: alias, phone: null, emailVerifyTokenHash: null,
      emailVerifyExpiresAt: null, phoneVerifyCodeHash: null, phoneVerifyExpiresAt: null,
      transferTokenHash: null, transferTokenExpiresAt: null,
    } },
    { model: "RegistrationAnswer", dirty: { value: "My answer" }, terminal: { value: "[redacted]" } },
    { model: "ScholarshipApplication", dirty: {
      firstName: "Ada", lastName: "Example", email, phone: "5551234567", organization: "Example",
      linkedinUrl: "https://example.test/ada", xHandle: "ada", referredBy: "A friend", categoryDetail: "Detail",
      careerSituation: "Career", whyAttending: "Learning",
    }, terminal: {
      firstName: "Redacted", lastName: "Redacted", email: alias, phone: null, organization: null,
      linkedinUrl: null, xHandle: null, referredBy: null, categoryDetail: null,
      careerSituation: "[redacted]", whyAttending: "[redacted]",
    } },
    { model: "VirtualRegistration", dirty: { firstName: "Ada", lastName: "Example", email, organization: "Example" },
      terminal: { firstName: "Redacted", lastName: "Redacted", email: volunteerErasedAlias(email, "row-1"), organization: null } },
    { model: "TicketOrder", dirty: {
      purchaserFirstName: "Ada", purchaserLastName: "Example", purchaserEmail: email, billingCompany: "Company",
      billingContactName: "Ada Example", billingEmail: email, billingAddress: "1 Example St", taxId: "Tax",
    }, terminal: {
      purchaserFirstName: "Redacted", purchaserLastName: "Redacted", purchaserEmail: alias, billingCompany: "Redacted",
      billingContactName: "Redacted", billingEmail: alias, billingAddress: "[redacted]", taxId: null,
    } },
    { model: "GroupSeat", dirty: { inviteEmail: email }, terminal: { inviteEmail: alias } },
    { model: "CfpSubmission", dirty: {
      firstName: "Ada", lastName: "Example", email, bio: "Bio", photoUrl: "photo", organization: "Example",
      jobTitle: "Engineer", linkedinUrl: "linkedin", xHandle: "ada", youtubeUrl: "youtube", websiteUrl: "website",
      speakerNotes: "Notes", coPresentersJson: '[{"name":"Grace Hopper"}]', travelDetails: "Travel", avNeeds: "AV", shirtSize: "M",
    }, terminal: {
      firstName: "Redacted", lastName: "Redacted", email: alias, bio: "[redacted]", photoUrl: null, organization: null,
      jobTitle: null, linkedinUrl: null, xHandle: null, youtubeUrl: null, websiteUrl: null,
      speakerNotes: null, coPresentersJson: null, travelDetails: null, avNeeds: null, shirtSize: null,
    } },
    { model: "SpeakerComm", dirty: { recipientName: "Ada", recipientEmail: email, body: "Hello", subject: "Welcome" },
      terminal: { recipientName: "Redacted", recipientEmail: alias, body: "[redacted]", subject: "[redacted]" } },
    { model: "VolunteerProfile", dirty: {
      name: "Ada", email, emailNormalized: email, phone: "5551234567", interests: ["Setup"], availability: "Friday",
      skills: "AV", otherHelp: "Anything", internalNotes: "Notes", status: "APPROVED",
      statusUpdatedAt: new Date(0), statusUpdatedById: "operator",
    }, terminal: {
      name: "Redacted", email: rowAlias, emailNormalized: rowAlias, phone: null, interests: [], availability: "",
      skills: "", otherHelp: "", internalNotes: "", status: "WITHDRAWN", statusUpdatedAt: null, statusUpdatedById: null,
    } },
    { model: "VolunteerBenefitGrant", dirty: { labelSnapshot: "Travel", conditionsSnapshot: "Contact Ada" },
      terminal: { labelSnapshot: "[redacted]", conditionsSnapshot: "[redacted]" } },
  ];
}

function primary(model: string): ErasurePolicy {
  const spec = PRIMARY_MODELS.find((item) => item.model === model);
  if (!spec) throw new Error(`missing primary policy ${model}`);
  return spec;
}
function coverage(model: string): ErasurePolicy {
  const spec = COVERAGE_MODELS.find((item) => item.model === model);
  if (!spec) throw new Error(`missing coverage policy ${model}`);
  return spec;
}
function plan(spec: ErasurePolicy, row: Row) { return planErasure(spec, row, owned, subject); }

beforeEach(() => { vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("primary erasure field oracle", () => {
  it("declares exactly ten disjoint primary models and exactly the inventory fields", () => {
    expect(PRIMARY_MODELS.map((spec) => spec.model).sort()).toEqual(Object.keys(PRIMARY_WRITE_FIELDS).sort());
    for (const oracle of oracles()) {
      const spec = primary(oracle.model);
      expect(COVERAGE_MODELS.some((item) => item.model === oracle.model)).toBe(false);
      expect(Object.keys(spec.redact).sort()).toEqual([...PRIMARY_WRITE_FIELDS[oracle.model]].sort());
      expect(Object.keys(spec.redact).sort()).toEqual(Object.keys(oracle.terminal).sort());
      expect(spec.delegate).toBe(oracle.model[0]!.toLowerCase() + oracle.model.slice(1));
    }
  });

  const primaryModels = Object.keys(PRIMARY_WRITE_FIELDS) as Array<keyof typeof PRIMARY_WRITE_FIELDS>;
  it.each(primaryModels)("%s: emits the independent complete payload and preserves retained data", (model) => {
    const oracle = oracles().find((item) => item.model === model)!;
    const row = { id: "row-1", ...oracle.dirty, retained: { amount: 123, operator: foreign } };
    const before = structuredClone(row);
    expect(plan(primary(model), row)).toEqual(oracle.terminal);
    expect(row).toEqual(before);
    Object.assign(row, plan(primary(model), row));
    expect(row).toEqual({ ...before, ...oracle.terminal });
    expect(plan(primary(model), row)).toEqual({});
    row.retained = { amount: 456, operator: "another@example.test" };
    expect(plan(primary(model), row)).toEqual({});
  });
  it.each(primaryModels.flatMap((model) => PRIMARY_WRITE_FIELDS[model].map((field) => [model, field] as const)))(
    "%s.%s: one dirty field is both pending and the only write", (model, field) => {
      const oracle = oracles().find((item) => item.model === model)!;
      const row = { id: "row-1", ...oracle.terminal, [field]: oracle.dirty[field] };
      const delta = plan(primary(model), row);
      expect(delta).toEqual({ [field]: oracle.terminal[field] });
      Object.assign(row, delta);
      expect(row).toEqual({ id: "row-1", ...oracle.terminal });
      expect(plan(primary(model), row)).toEqual({});
      // A writer omitting this field leaves a real pending delta; a predicate
      // omitting it would contradict the literal singleton assertion above.
      expect(plan(primary(model), { ...row, [field]: oracle.dirty[field] })).not.toEqual({});
    },
  );

  it.each([[true, false], [false, true], [true, true], [false, false]])(
    "TicketOrder preserves all non-owned columns (purchaser=%s, billing=%s)", (purchaserOwned, billingOwned) => {
      const oracle = oracles().find((item) => item.model === "TicketOrder")!;
      const row = { id: "row-1", ...oracle.dirty, purchaserEmail: purchaserOwned ? email : foreign,
        billingEmail: billingOwned ? email : foreign, amountCents: 12345, paymentStatus: "PAID", stripePaymentId: "payment" };
      const expected = {
        ...(purchaserOwned ? { purchaserFirstName: "Redacted", purchaserLastName: "Redacted", purchaserEmail: anonymizeEmail(email) } : {}),
        ...(billingOwned ? { billingCompany: "Redacted", billingContactName: "Redacted", billingEmail: anonymizeEmail(email), billingAddress: "[redacted]", taxId: null } : {}),
      };
      const delta = plan(primary("TicketOrder"), row);
      expect(delta).toEqual(expected);
      expect({ ...row, ...delta }).toEqual({ ...row, ...expected });
      expect(plan(primary("TicketOrder"), { ...row, ...delta })).toEqual({});
    },
  );

  it.each([null, ""])("preserves optional empty text, names, and billing company (%s)", (value) => {
    expect(plan(primary("SpeakerComm"), { id: "row-1", recipientEmail: anonymizeEmail(email), recipientName: null, body: "", subject: value })).toEqual({});
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    expect(plan(primary("TicketOrder"), { id: "row-1", ...oracle.terminal, billingCompany: value })).toEqual({});
  });
  it("uses fixed grant/answer terminals even for empty values and empty volunteer overrides", () => {
    expect(plan(primary("RegistrationAnswer"), { id: "row-1", value: "" })).toEqual({ value: "[redacted]" });
    expect(plan(primary("VolunteerBenefitGrant"), { id: "row-1", labelSnapshot: "", conditionsSnapshot: "" }))
      .toEqual({ labelSnapshot: "[redacted]", conditionsSnapshot: "[redacted]" });
    const order = oracles().find((item) => item.model === "TicketOrder")!;
    expect(plan(primary("TicketOrder"), { id: "row-1", ...order.terminal, billingAddress: "" }))
      .toEqual({ billingAddress: "[redacted]" });
    const oracle = oracles().find((item) => item.model === "VolunteerProfile")!;
    expect(plan(primary("VolunteerProfile"), { id: "row-1", ...oracle.terminal, otherHelp: null, internalNotes: null }))
      .toEqual({ otherHelp: "", internalNotes: "" });
  });
  it.each([null, false, 42, ["Setup", "AV"], { choices: ["Setup"], details: { contact: email } }].map((value) => ({ value })))(
    "replaces a JSON registration answer with its fixed terminal ($value)", ({ value }) => {
      const row = { id: "row-1", value };
      const before = structuredClone(row);
      const delta = plan(primary("RegistrationAnswer"), row);
      expect(delta).toEqual({ value: "[redacted]" });
      expect(row).toEqual(before);
      expect(plan(primary("RegistrationAnswer"), { ...row, ...delta })).toEqual({});
    },
  );
  it("rejects invalid JSON answers and nonscalar scalar literals", () => {
    for (const value of [{ nested: undefined }, [skip], NaN, new Date(), new Map()]) {
      expect(() => plan(primary("RegistrationAnswer"), { id: "row-1", value })).toThrow();
    }
    expect(() => plan(primary("VolunteerBenefitGrant"), {
      id: "row-1", labelSnapshot: { nested: "not a string" }, conditionsSnapshot: "[redacted]",
    })).toThrow();
  });
});

describe("exact generic operations", () => {
  it("TicketOrder does not grant billing ownership for another subject's keyed alias", () => {
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    const row = { id: "row-1", ...oracle.dirty, billingEmail: anonymizeEmail(foreign) };
    expect(plan(primary("TicketOrder"), row)).toEqual({
      purchaserFirstName: "Redacted", purchaserLastName: "Redacted", purchaserEmail: anonymizeEmail(email),
    });
  });
  it.each(["Registration", "ScholarshipApplication", "CfpSubmission"])("%s upgrades a legacy email on an otherwise terminal row", (model) => {
    const oracle = oracles().find((item) => item.model === model)!;
    expect(plan(primary(model), { id: "row-1", ...oracle.terminal, email: legacyAnonymizeEmail(email) }))
      .toEqual({ email: anonymizeEmail(email) });
  });
  it.each(["Registration", "ScholarshipApplication", "CfpSubmission", "SessionSignup", "AttendeeConsent"])(
    "%s aliasAny preserves another subject's keyed aliases and upgrades legacy aliases after independent ownership", (model) => {
      const oracle = oracles().find((item) => item.model === model);
      const spec = oracle ? primary(model) : coverage(model);
      const field = model === "AttendeeConsent" ? "attendeeEmail" : "email";
      const terminal = oracle?.terminal ?? { name: null, clerkUserId: null, sourceIp: null };
      for (const alias of [anonymizeEmail(foreign), volunteerErasedAlias(foreign, "row-1")]) {
        const row: Row = { id: "row-1", ...terminal, [field]: alias };
        expect(plan(spec, row)).toEqual({});
        expect(row[field]).toBe(alias);
      }
      expect(plan(spec, { id: "row-1", ...terminal, [field]: volunteerErasedAlias(email, "row-1") }))
        .toEqual({ [field]: anonymizeEmail(email) });
      expect(plan(spec, { id: "row-1", ...terminal, [field]: legacyAnonymizeEmail(foreign) }))
        .toEqual({ [field]: "erased+b57f5b95ce8ff6a6cee95487d3d5096c@erased.invalid" });
    },
  );
  it("uses the exact alias-shaped subject for live EventMember and VolunteerProfile mailboxes", () => {
    const oracle = oracles().find((item) => item.model === "VolunteerProfile")!;
    for (const alias of [anonymizeEmail(email), volunteerErasedAlias(email, "other-row"), legacyAnonymizeEmail(email)]) {
      const exact = subjectCoverageContext({ subjectEmail: alias });
      expect(planErasure(coverage("EventMember"), { id: "row-1", email: foreign, userId: null }, owned, exact))
        .toEqual({ email: alias });
      const row = { id: "row-1", ...oracle.terminal, email: foreign, emailNormalized: foreign };
      expect(planErasure(primary("VolunteerProfile"), row, owned, exact))
        .toEqual({ email: alias, emailNormalized: alias });
    }
  });
  it("canonicalizes a GroupSeat invitation matching this row's derived subject alias", () => {
    expect(plan(primary("GroupSeat"), { id: "row-1", inviteEmail: volunteerErasedAlias(email, "row-1") }))
      .toEqual({ inviteEmail: anonymizeEmail(email) });
  });
  it.each(["Registration", "ScholarshipApplication", "CfpSubmission"])("%s erases an alternate mailbox after independent ownership", (model) => {
    const oracle = oracles().find((item) => item.model === model)!;
    expect(plan(primary(model), { id: "row-1", ...oracle.terminal, email: foreign })).toEqual({ email: anonymizeEmail(email) });
  });
  it("erases an independently owned virtual identity and preserves an unrelated invitation", () => {
    expect(plan(primary("GroupSeat"), { id: "row-1", inviteEmail: foreign, registrationId: "owned" })).toEqual({});
    const oracle = oracles().find((item) => item.model === "VirtualRegistration")!;
    expect(plan(primary("VirtualRegistration"), { id: "row-1", ...oracle.dirty, email: foreign, registrationId: "owned" })).toEqual(oracle.terminal);
  });
  it("upgrades matching legacy aliases and keeps alias-shaped foreign mailboxes out of side ownership", () => {
    expect(plan(primary("GroupSeat"), { id: "row-1", inviteEmail: legacyAnonymizeEmail(email) })).toEqual({ inviteEmail: anonymizeEmail(email) });
    expect(plan(primary("GroupSeat"), { id: "row-1", inviteEmail: "erased+not-a-hash@erased.invalid" })).toEqual({});
    expect(plan(primary("GroupSeat"), { id: "row-1", inviteEmail: volunteerErasedAlias(foreign, "row-1") })).toEqual({});
  });
  it("does not hash an alias input again or broaden it to another derived mailbox", () => {
    const alias = volunteerErasedAlias(email, "row-1");
    const exact = subjectCoverageContext({ subjectEmail: alias });
    expect(planErasure(primary("GroupSeat"), { id: "row-1", inviteEmail: alias }, owned, exact)).toEqual({});
    expect(planErasure(primary("GroupSeat"), { id: "row-1", inviteEmail: volunteerErasedAlias(email, "row-2") }, owned, exact)).toEqual({});
    expect(planErasure(coverage("AuditLog"), { id: "row-1", actorId: alias, diff: { [alias]: alias }, ip: null }, owned, exact)).toEqual({});
  });
  it("pairs volunteer mailboxes and keeps keyed per-row aliases stable", () => {
    const oracle = oracles().find((item) => item.model === "VolunteerProfile")!;
    const keyed = volunteerErasedAlias(email, "retained-profile");
    expect(plan(primary("VolunteerProfile"), { id: "row-1", ...oracle.terminal, email: keyed, emailNormalized: keyed })).toEqual({});
    expect(plan(primary("VolunteerProfile"), { id: "row-1", ...oracle.terminal, email: legacyAnonymizeEmail(email), emailNormalized: legacyAnonymizeEmail(email) }))
      .toEqual({ email: volunteerErasedAlias(email, "row-1"), emailNormalized: volunteerErasedAlias(email, "row-1") });
  });
  it.each(["SessionSignup", "AttendeeConsent"])("%s aliasAny is explicit and preserves null", (model) => {
    const spec = coverage(model);
    const field = model === "SessionSignup" ? "email" : "attendeeEmail";
    const row = { id: "row-1", name: null, clerkUserId: null, sourceIp: null, [field]: foreign };
    expect(plan(spec, row)).toEqual({ [field]: anonymizeEmail(email) });
    expect(plan(spec, { ...row, [field]: null })).toEqual({});
  });
  it("aliasRow preserves keyed forms, upgrades legacy, and replaces live alternate mailboxes", () => {
    const spec = coverage("EventMember");
    for (const value of [foreign, legacyAnonymizeEmail(email)]) {
      expect(plan(spec, { id: "row-1", email: value, userId: null })).toEqual({ email: volunteerErasedAlias(email, "row-1") });
    }
    for (const value of [null, anonymizeEmail(email), volunteerErasedAlias(email, "row-1")]) {
      expect(plan(spec, { id: "row-1", email: value, userId: null })).toEqual({});
    }
  });
  it("token and off have exact fixed points without generating random values", () => {
    const spec = coverage("DirectoryConnectToken");
    for (const value of ["live", null, "erased.invalid", `erased.${"a".repeat(63)}`]) {
      expect(plan(spec, { id: "row-1", token: value, active: true })).toEqual({ token: ERASURE_TOKEN, active: false });
    }
    expect(plan(spec, { id: "row-1", token, active: false })).toEqual({});
  });
  it("redacts JSON keys, strings, numeric phones and collisions without collapsing distinct payloads", () => {
    const spec = coverage("KarmaLedgerEntry");
    const alias = anonymizeEmail(email);
    const first = { [email]: { text: email, phone: 5551234567, foreign }, [alias]: ["keep"], keep: [true, null, 12] };
    const second = { [email]: { text: email, phone: 5551234567, foreign: "other@example.test" }, [alias]: ["keep"], keep: [true, null, 12] };
    const expected = { [alias]: [{ text: alias, phone: "[redacted]", foreign }, ["keep"]], keep: [true, null, 12] };
    const row = { id: "row-1", clerkUserId: token, metadata: first };
    const delta = plan(spec, row);
    expect(delta).toEqual({ metadata: expected });
    expect(plan(spec, { ...row, metadata: second })).not.toEqual(delta);
    expect(first[email]).toEqual({ text: email, phone: 5551234567, foreign });
    expect(plan(spec, { ...row, ...delta })).toEqual({});
    expect(plan(spec, { ...row, metadata: null })).toEqual({});
    first.keep.push(false);
    expect(delta).toEqual({ metadata: expected });
  });
  it("ordinary actor redaction preserves fixed keyed aliases and case-sensitive foreign IDs", () => {
    const spec = coverage("AuditLog");
    expect(plan(spec, { id: "row-1", actorId: "user_Ada", diff: null, ip: null })).toEqual({ actorId: "[redacted]" });
    for (const actorId of [anonymizeEmail(email), volunteerErasedAlias(email, "row-1"), "user_ada", "[redacted]"]) {
      expect(plan(spec, { id: "row-1", actorId, diff: null, ip: null })).toEqual({});
    }
  });
  it("handles optional scalar branches without touching foreign mailbox columns", () => {
    expect(plan(coverage("GroupOrder"), { id: "row-1", purchaserFirstName: null, purchaserLastName: "", purchaserEmail: foreign, accessToken: token }))
      .toEqual({ purchaserLastName: "Redacted" });
    expect(plan(coverage("NewsletterSubscriber"), { id: "row-1", email: null })).toEqual({});
    expect(plan(coverage("NewsletterSubscriber"), { id: "row-1", email: "  ADA@EXAMPLE.TEST  " }))
      .toEqual({ email: volunteerErasedAlias(email, "row-1") });
    expect(plan(coverage("EventMember"), { id: "row-1", email: legacyAnonymizeEmail(email).replace("@", ".0123456789abcdef@"), userId: null }))
      .toEqual({ email: volunteerErasedAlias(email, "row-1") });
  });
  it("config, retained columns and empty redact maps cannot make a target pending", () => {
    for (const model of ["Event", "Organization", "QueueRoutingRule", "CrmContactLink", "DirectoryConnection", "MessageBlock"]) {
      expect(plan(coverage(model), { id: "row-1", retained: email })).toEqual({});
    }
  });
  it("declared column exceptions preserve shared session text", () => {
    const spec = coverage("Session");
    const row = { id: "row-1", ...Object.fromEntries(Object.keys(spec.redact).map((key) => [key, null])), title: email, speakerBlurb: email };
    expect(plan(spec, row)).toEqual({});
  });
});

describe("fail closed", () => {
  it("rejects inherited ownership even when the inherited value is true", () => {
    expect(() => planErasure(primary("GroupSeat"), { id: "row-1", inviteEmail: email },
      Object.create({ owned: true }), subject)).toThrow("Invalid erasure planning observation");
  });
  it("validates undefined fields even when neither TicketOrder partition is owned", () => {
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    const row = { id: "row-1", ...oracle.dirty, purchaserEmail: foreign, billingEmail: foreign, taxId: undefined };
    expect(() => plan(primary("TicketOrder"), row)).toThrow("Invalid erasure planning observation");
  });
  it("rejects nested undefined in an excluded TicketOrder taxId", () => {
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    const row = { id: "row-1", ...oracle.dirty, purchaserEmail: foreign, billingEmail: foreign, taxId: { hidden: undefined } };
    expect(() => plan(primary("TicketOrder"), row)).toThrow("Invalid erasure planning observation");
  });
  it("rejects an omission sentinel nested in volunteer interests", () => {
    const oracle = oracles().find((item) => item.model === "VolunteerProfile")!;
    const row = { id: "row-1", ...oracle.terminal, interests: [skip] };
    expect(() => plan(primary("VolunteerProfile"), row)).toThrow("Invalid erasure planning observation");
  });
  it("rejects undefined inside an array nested in an excluded taxId", () => {
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    const row = { id: "row-1", ...oracle.dirty, purchaserEmail: foreign, billingEmail: foreign, taxId: { hidden: [undefined] } };
    expect(() => plan(primary("TicketOrder"), row)).toThrow("Invalid erasure planning observation");
  });
  it("accepts a Date expiry and null inside the observation", () => {
    const oracle = oracles().find((item) => item.model === "Registration")!;
    const expiry = new Date(0);
    const row: Row = { id: "row-1", ...oracle.terminal, emailVerifyExpiresAt: expiry, phone: null };
    expect(plan(primary("Registration"), row)).toEqual({ emailVerifyExpiresAt: null });
    expect(row.emailVerifyExpiresAt).toBe(expiry);
    expect(row.phone).toBeNull();
  });
  it("rejects mutations of the exported catalog itself, not just modified policy copies", () => {
    const spec = primary("TicketOrder");
    const original = spec.mailboxPartitions;
    const oracle = oracles().find((item) => item.model === "TicketOrder")!;
    try {
      spec.mailboxPartitions = [];
      expect(() => plan(spec, { id: "row-1", ...oracle.dirty, billingEmail: foreign })).toThrow();
    } finally {
      spec.mailboxPartitions = original;
    }
  });
  it.each([undefined, {}, { owned: undefined }, { owned: false }, { owned: "yes" }])("rejects unproved ownership %j", (proof) => {
    expect(() => planErasure(primary("GroupSeat"), { id: "row-1", inviteEmail: email }, proof as typeof owned, subject)).toThrow();
  });
  it("rejects unknown models, fields, operations and out-of-partition columns", () => {
    const spec = primary("GroupSeat");
    for (const invalid of [
      { ...spec, model: "Unknown" }, { ...spec, delegate: "unknown" },
      { ...spec, redact: { stranger: "null" } }, { ...spec, redact: { inviteEmail: "unknown" } },
      { ...spec, redact: {} }, { ...spec, mailboxPartitions: [] },
      { ...coverage("Session"), redact: { title: "text" } },
    ]) expect(() => plan(invalid as ErasurePolicy, { id: "row-1", inviteEmail: email, stranger: "x", title: "shared" })).toThrow();
  });
  it("rejects every omitted/undefined selected primary field, including a terminal row", () => {
    for (const oracle of oracles()) for (const field of Object.keys(oracle.terminal)) {
      const row: Row = { id: "row-1", ...oracle.terminal };
      delete row[field];
      expect(() => plan(primary(oracle.model), row), `${oracle.model}.${field} omitted`).toThrow();
      row[field] = undefined;
      expect(() => plan(primary(oracle.model), row), `${oracle.model}.${field} undefined`).toThrow();
    }
  });
  it("rejects Prisma omission sentinels, malformed scalars, nested undefined and non-JSON objects", () => {
    for (const inviteEmail of [skip, 12, {}, []]) {
      expect(() => plan(primary("GroupSeat"), { id: "row-1", inviteEmail })).toThrow();
    }
    for (const metadata of [{ hidden: undefined }, [skip], { hidden: NaN }, new Date(), new Map()]) {
      expect(() => plan(coverage("KarmaLedgerEntry"), { id: "row-1", clerkUserId: token, metadata })).toThrow();
    }
    expect(() => plan(primary("GroupSeat"), { id: "", inviteEmail: email })).toThrow();
  });
});
